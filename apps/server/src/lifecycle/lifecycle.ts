import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  db, configuration, quotation, quotationEvent, quotationFile, sapConnection,
  allowedMove, canEdit, canSubmit, canWithdraw, fixedTarget, lifecycleOf,
  type Configuration, type DocumentSentPayload, type FixedStepKey, type FrozenInputs, type Lifecycle, type MoveRef,
  type PortalPrice, type ProjectInputs, type Quotation, type QuotationDraft, type QuotationEventKind,
  type QuotationEventPayload, type QuotationState, type QuotedPayload, type RevisionDiff, type SapStepPayload,
} from "@confire/db";
import type { Val } from "@confire/config-engine";
import { sameJson } from "../platform/canon.ts";
import { notifyInBackground } from "../notifications/notify.ts";
import { stepText, t } from "../platform/i18n/index.ts";

// A quotation's lifecycle (spec 2026-12-06-quotations-design.md §5.4): the ONLY writer of quotation.step and
// client_private, of quotation_event, and of a quotation's files. Both processes import it — the portal's
// customer moves and staff's — so the two sides cannot enforce different rules (the portal/members.ts pattern).
// The rules themselves are pure, in @confire/db/lifecycle; this module locks, checks and writes.
//
// Every move locks the row, checks where it stands, and writes the new step and its events in one
// transaction. The side that loses a race reads the step the winner left and gets a message naming it,
// instead of a lost write. Once a write commits, notify.ts tells whoever is eligible, off the request path.
//
// Every other writer of a quotation or its blocks (quotations/, the configurator, the portal):
// - checks `assertWritable` first and repeats its answer in the UPDATE's WHERE with `stillWritable` — the step
//   AND `client_private`, since `submit` / `withdraw` flip who may edit without moving the step;
// - bumps `quotation.updated_at` (`clock_timestamp()`, the events' clock) in the same transaction: `submit`'s
//   stale-page check and `withdraw`'s "nothing since" read it. One exception: a recalculation on read
//   (config-project.ts `recalculate`) on staff's turn is not an edit and stamps nothing; on the customer's it does.

export type Side = "internal" | "external";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;

/** Who acts. `cardCode` is the portal seat's company — the external fence, always read against a
 *  quotation already loaded by (id, tenantId), since a CardCode alone names a company at every tenant. */
export type Actor = { userId: string; side: Side; cardCode?: string };
const turnOf = (a: Actor): "client" | "staff" => (a.side === "external" ? "client" : "staff");

/** Staff never see a customer's unsent draft: the SQL half, for lists and reads. */
export const staffVisible = eq(quotation.clientPrivate, false);
/** A `moved` event into `quoted`: one per posting or update of the quotation (its payload names it). */
export const quotedEvent = sql`(${quotationEvent.kind} = 'moved' and ${quotationEvent.payload}->>'to' = 'quoted')`;
/** An UPDATE's race guard: it writes only while the quotation is still where assertWritable found it — its
 *  step and whose draft it is (canEdit reads both). Pass assertWritable's answer. */
export const stillWritable = (w: { step: string; clientPrivate: boolean }) =>
  and(eq(quotation.step, w.step), eq(quotation.clientPrivate, w.clientPrivate))!;
/** The database's clock, the one events' `at` defaults to: a row stamp and an event compare without skew. Every
 *  writer of a quotation or its blocks stamps `updated_at` with it. */
export const dbNow = sql<Date>`clock_timestamp()`;

/** Whether the workspace's agent has Beas (agentStatus stores it on every status read): its steps are
 *  targets and columns only then. */
export async function beasOf(q: DbOrTx, tenantId: string): Promise<boolean> {
  const [c] = await q.select({ beas: sapConnection.beas }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return c?.beas ?? false;
}

/** The lifecycle as every rule about a quotation reads it: the active steps, and the step it stands on
 *  kept even when Beas has gone away. */
export async function lifecycleFor(q: DbOrTx, tenantId: string, row: { step: string }): Promise<Lifecycle> {
  return lifecycleOf({ beas: await beasOf(q, tenantId), at: row.step });
}

export type QuotationRow = Pick<Quotation, "id" | "step" | "clientPrivate" | "fromPortal" | "b1DocEntry">;

/** A quotation as the pure rules judge it: the move that entered its step, and its last submit — `since`:
 *  a later event, or a write of the row after it (`submit` stamps the row before its event). */
export async function stateOf(q: DbOrTx, row: QuotationRow): Promise<QuotationState> {
  // In SQL: a timestamptz read back into JS loses its microseconds.
  const latest = (kind: QuotationEventKind) => q.select({
    payload: quotationEvent.payload,
    since: sql<boolean>`exists (select 1 from ${quotationEvent} l where l.quotation_id = ${quotationEvent.quotationId}
      and l.at > ${quotationEvent.at}) or ${quotation.updatedAt} > ${quotationEvent.at}`,
  }).from(quotationEvent).innerJoin(quotation, eq(quotation.id, quotationEvent.quotationId))
    .where(and(eq(quotationEvent.quotationId, row.id), eq(quotationEvent.kind, kind)))
    .orderBy(desc(quotationEvent.at)).limit(1);
  const [[moved], [sent]] = await Promise.all([latest("moved"), latest("submitted")]);
  const m = moved?.payload as Partial<MoveRef> | null | undefined;
  return {
    step: row.step, clientPrivate: row.clientPrivate, fromPortal: row.fromPortal, posted: row.b1DocEntry !== null,
    entered: m?.by && m.from ? { by: m.by, from: m.from } : null,
    submitted: sent ? { since: sent.since } : null,
  };
}

export const inputsOf = (p: Pick<Configuration, "entries" | "batches" | "tables">): ProjectInputs =>
  ({ entries: p.entries, batches: p.batches, tables: p.tables });

/** Every block's inputs, by configuration id. */
async function blockInputs(q: DbOrTx, quotationId: string): Promise<Record<string, ProjectInputs>> {
  const rows = await q.select({ id: configuration.id, entries: configuration.entries, batches: configuration.batches, tables: configuration.tables })
    .from(configuration).where(eq(configuration.quotationId, quotationId));
  return Object.fromEntries(rows.map((r) => [r.id, inputsOf(r)]));
}

/** What changed in one block since `base`, or null when nothing did (§7.4). Entry keys and table keys are
 *  stored; labels are resolved from the model when the timeline is read. */
export function revisionDiff(base: ProjectInputs, cur: ProjectInputs): RevisionDiff | null {
  const entries: RevisionDiff["entries"] = {};
  for (const k of new Set([...Object.keys(base.entries), ...Object.keys(cur.entries)])) {
    const a = base.entries[k] as Val | undefined;
    const b = cur.entries[k] as Val | undefined;
    if (!sameJson(a, b)) entries[k] = [a, b];
  }
  const tables: RevisionDiff["tables"] = {};
  for (const k of new Set([...Object.keys(base.tables), ...Object.keys(cur.tables)])) {
    const a = base.tables[k] ?? [];
    const b = cur.tables[k] ?? [];
    if (!sameJson(a, b)) tables[k] = [a.length, b.length];
  }
  const batchesChanged = !sameJson(base.batches, cur.batches);
  if (!Object.keys(entries).length && !Object.keys(tables).length && !batchesChanged) return null;
  return { entries, tables, ...(batchesChanged ? { batches: [base.batches, cur.batches] } : {}) };
}

/** The staff-side list fields (§5.1). */
export type ListFields = {
  cardCode: string | null; cardName: string | null; salesPersonCode: number | null;
  docNum: number | null; docTotal: string | null; currency: string | null;
};
/** The list fields off a draft header or a SAP quotation row (SAP's field names). SAP's -1 is "no sales
 *  employee". */
export function listFieldsOf(h: Record<string, unknown>): ListFields {
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const sp = num(h.SalesPersonCode);
  const total = num(h.DocTotal);
  return {
    cardCode: str(h.CardCode), cardName: str(h.CardName), salesPersonCode: sp !== null && sp >= 0 ? sp : null,
    docNum: num(h.DocNum), docTotal: total === null ? null : String(total), currency: str(h.DocCurrency),
  };
}

/** Append one event. Private to this module. */
async function append(q: DbOrTx, e: {
  tenantId: string; quotationId: string; kind: QuotationEventKind; actor: { userId: string | null; side: Side };
  configurationId?: string; visibility?: "external" | "internal"; note?: string | null; payload?: QuotationEventPayload | null;
}) {
  const [row] = await q.insert(quotationEvent).values({
    tenantId: e.tenantId, quotationId: e.quotationId, configurationId: e.configurationId ?? null, kind: e.kind,
    actorUserId: e.actor.userId, actorSide: e.actor.side,
    visibility: e.visibility ?? "external", note: e.note ?? null, payload: e.payload ?? null,
  }).returning({ id: quotationEvent.id });
  return row!.id;
}

type FenceRow = Pick<Quotation, "fromPortal" | "clientPrivate" | "draft" | "b1DocEntry">;

/** What is written on an unposted staff draft stays staff's after posting (§5.7: a staff draft is never visible in
 *  the portal, its history neither): decided here, at write time, from the quotation as it stands — never guessed on
 *  read. Its first customer-visible event is the `quoted` move that posts it. */
const staffDraft = (row: Pick<Quotation, "fromPortal" | "b1DocEntry">) => !row.fromPortal && row.b1DocEntry === null;
const visibilityOf = (row: Pick<Quotation, "fromPortal" | "b1DocEntry">, actor: Actor, internalOnly = false): "internal" | "external" =>
  actor.side === "internal" && (internalOnly || staffDraft(row)) ? "internal" : "external";
const fenceCols = { fromPortal: quotation.fromPortal, clientPrivate: quotation.clientPrivate, draft: quotation.draft, b1DocEntry: quotation.b1DocEntry };

/**
 * A row the actor may see, or NOT_FOUND (a foreign id is indistinguishable from a missing one). Staff: any but
 * a customer's unsent draft. A customer (§5.7): an unposted portal draft by its `draft.header.CardCode`,
 * locked to the creating company; a posted quotation only when `proven` — the CardCode the caller read live
 * off the SAP quotation — is the seat's. The list fields are never the fence.
 */
export function fenced<T extends FenceRow>(row: T | undefined, actor: Actor, proven?: string): T {
  if (!row) throw new ORPCError("NOT_FOUND");
  const hidden = actor.side === "internal" ? row.clientPrivate
    : !actor.cardCode || (row.b1DocEntry !== null ? proven !== actor.cardCode
      : !row.fromPortal || row.draft?.header.CardCode !== actor.cardCode);
  if (hidden) throw new ORPCError("NOT_FOUND");
  return row;
}

async function fencedRow(q: DbOrTx, tenantId: string, quotationId: string, actor: Actor, proven?: string) {
  const [row] = await q.select(fenceCols).from(quotation)
    .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId))).limit(1);
  return fenced(row, actor, proven);
}

const lockRow = async (tx: Tx, tenantId: string, quotationId: string) => (await tx.select().from(quotation)
  .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId))).for("update"))[0];

/**
 * A new draft and its `created` event, in one transaction: the portal's New quotation (the customer's
 * private draft), staff's, the assistant's and MCP's. `cardCode` / `salesPersonCode` go into the header and
 * the list fields are read off it, so the two never disagree. A customer's draft is from the portal and its
 * CardCode is the seat's company, never an input (§5.7: it is the fence): another one is refused. A staff
 * draft is never the portal's. `q`: the caller's transaction.
 */
export async function createQuotation(tenantId: string, actor: Actor, values: {
  draft: QuotationDraft; cardCode?: string | null; salesPersonCode?: number | null;
}, via?: "assistant" | "mcp", q?: Tx): Promise<{ id: string }> {
  const header = { ...values.draft.header };
  if (values.cardCode !== undefined) header.CardCode = values.cardCode ?? undefined;
  if (values.salesPersonCode !== undefined) header.SalesPersonCode = values.salesPersonCode ?? undefined;
  const fromPortal = actor.side === "external";
  if (fromPortal) {
    if (!actor.cardCode || (header.CardCode !== undefined && header.CardCode !== actor.cardCode)) throw new ORPCError("FORBIDDEN");
    header.CardCode = actor.cardCode;
  }
  const run = async (tx: Tx) => {
    const [ins] = await tx.insert(quotation).values({
      tenantId, fromPortal, draft: { ...values.draft, header }, step: "draft",
      clientPrivate: fromPortal, createdBy: actor.userId, ...listFieldsOf(header),
    }).returning({ id: quotation.id });
    await append(tx, {
      tenantId, quotationId: ins!.id, kind: "created", actor, payload: via ? { via } : null,
      visibility: visibilityOf({ fromPortal, b1DocEntry: null }, actor),
    });
    return { id: ins!.id };
  };
  return q ? run(q) : db.transaction(run);
}

/**
 * Confire's side of a quotation made in the SAP client, from the first Confire write that needs one (§5.1):
 * at `quoted` — the walk takes it on from there — with its `created` event, written only by the call that
 * inserted it. Two at once agree on one row (the unique index on tenant, company, DocEntry). `userId`:
 * whoever's write needed it; null for a background read. `quoted`: Confire posted it, so its new side also gets
 * the `quoted` move; `also`: written in the same transaction, on the new or found side.
 */
export async function adoptPosted(
  tenantId: string, company: string, docEntry: number, list: ListFields, userId: string | null,
  o: { quoted?: Omit<QuotedPayload, "company" | "docEntry">; also?: (tx: Tx, id: string) => Promise<void> } = {},
): Promise<string> {
  let notify: string | null = null;
  const id = await db.transaction(async (tx) => {
    // No conflict target: the index is on an expression (coalesce) with a WHERE, which drizzle cannot name.
    const [ins] = await tx.insert(quotation).values({
      tenantId, step: "quoted", b1DocEntry: docEntry, b1Company: company, createdBy: userId, quotedAt: o.quoted ? new Date() : null, ...list,
    }).onConflictDoNothing().returning({ id: quotation.id });
    let id = ins?.id;
    if (ins) {
      const actor = { userId, side: "internal" as const };
      // Confire's own post: made by staff, its history staff's until the `quoted` move (a SAP-made one's as it was).
      await append(tx, { tenantId, quotationId: ins.id, kind: "created", actor, ...(o.quoted ? { visibility: "internal" as const } : {}) });
      // Posted from Confire's create form (quotations/post.ts): its `quoted` move, as posting a draft writes it.
      if (o.quoted) notify = await append(tx, {
        tenantId, quotationId: ins.id, kind: "moved", actor,
        payload: { to: "quoted", from: "draft", by: "staff", ...o.quoted, docEntry, company } as QuotationEventPayload,
      });
    } else {
      const [had] = await tx.select({ id: quotation.id }).from(quotation).where(and(
        eq(quotation.tenantId, tenantId), eq(quotation.b1Company, company), eq(quotation.b1DocEntry, docEntry),
      )).limit(1);
      if (!had) throw new Error(`adoptPosted: no quotation side for ${company}/${docEntry} after a conflict`);
      id = had.id;
    }
    await o.also?.(tx, id!);
    return id!;
  });
  if (notify) notifyInBackground(tenantId, notify);
  return id;
}

/** Confire's sides of these SAP quotations in `companyDb` (a DocEntry means nothing in another), by DocEntry: what
 *  a page of SAP's Quotations joins (§5.8). A read; nothing is created. */
export async function sidesOf(tenantId: string, companyDb: string | null, docEntries: number[]): Promise<Map<number, { id: string; step: string }>> {
  if (!companyDb || !docEntries.length) return new Map();
  const rows = await db.select({ id: quotation.id, step: quotation.step, docEntry: quotation.b1DocEntry }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), eq(quotation.b1Company, companyDb), inArray(quotation.b1DocEntry, docEntries),
  ));
  return new Map(rows.map((r) => [r.docEntry!, { id: r.id, step: r.step }]));
}

/** The inputs frozen last — the customer's submit, or entering `quoted` — the baseline a revision is diffed
 *  against (§7.4), by configuration id. */
async function lastFrozen(q: DbOrTx, quotationId: string): Promise<Record<string, ProjectInputs>> {
  const [base] = await q.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, quotationId), or(eq(quotationEvent.kind, "submitted"), quotedEvent)))
    .orderBy(desc(quotationEvent.at)).limit(1);
  return (base?.payload as FrozenInputs | null | undefined)?.inputs ?? {};
}

/** One `revised` per changed block per round, written by the posting that hands the quotation to the
 *  customer — never per edit. It mails nobody on its own: the quote's own mail lists it. A block new since
 *  the baseline has nothing to diff against. */
async function revise(tx: Tx, tenantId: string, quotationId: string, cur: Record<string, ProjectInputs>, actor: { userId: string | null; side: Side }) {
  const base = await lastFrozen(tx, quotationId);
  for (const [configurationId, inputs] of Object.entries(cur)) {
    const diff = base[configurationId] ? revisionDiff(base[configurationId], inputs) : null;
    if (diff) await append(tx, { tenantId, quotationId, configurationId, kind: "revised", actor, payload: diff });
  }
}

/**
 * A portal customer's answer (movesFor): accepted or declined, given in the portal or recorded by staff, with its
 * event, in one transaction — then, after commit, the event's notifications. A private draft is left only by
 * `submit`, so a moved quotation is staff's to see. No move hands a quotation to the customer (`quoted` is fixed),
 * so none freezes or revises anything. `payload` adds to the `moved` event, built from the locked row. `proven`:
 * see `fenced`.
 */
export async function move(tenantId: string, quotationId: string, to: string, actor: Actor, o: {
  note?: string | null; payload?: (row: Quotation) => Record<string, unknown>; proven?: string;
} = {}): Promise<{ from: string; to: string; eventId: string }> {
  const r = await db.transaction(async (tx) => {
    const row = fenced(await lockRow(tx, tenantId, quotationId), actor, o.proven);
    const state = await stateOf(tx, row);
    if (!allowedMove(await lifecycleFor(tx, tenantId, row), state, turnOf(actor), to)) {
      // A second answer to a quote from a stale page (accepting is final).
      const answered = actor.side === "external" && state.entered?.by === "client" && state.entered.from === "quoted";
      throw new ORPCError("CONFLICT", { message: answered ? t("QUOTE_ALREADY_ANSWERED") : t("QUOTATION_MOVED_ON", stepText(row.step)) });
    }
    await tx.update(quotation).set({ step: to, stepAt: dbNow, clientPrivate: false, updatedAt: dbNow }).where(eq(quotation.id, row.id));
    const eventId = await append(tx, {
      tenantId, quotationId: row.id, kind: "moved", actor, note: o.note?.trim() || null, visibility: visibilityOf(row, actor),
      payload: { to, from: row.step, by: turnOf(actor), ...o.payload?.(row) } as QuotationEventPayload,
    });
    return { from: row.step, eventId };
  });
  notifyInBackground(tenantId, r.eventId);
  return { from: r.from, to, eventId: r.eventId };
}

/**
 * The customer sends its private draft (§5.4): `client_private` cleared and a `submitted` event freezing every
 * block's inputs — and `prices`, the figures it saw — in one transaction. `expectUpdatedAt` pins the submit
 * to the quotation the caller validated (every write bumps it), so a change in between is refused.
 */
export async function submit(tenantId: string, quotationId: string, actor: Actor, o: {
  expectUpdatedAt: Date; prices?: Record<string, PortalPrice[]>; header?: FrozenInputs["header"];
}): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fenced(await lockRow(tx, tenantId, quotationId), actor);
    if (!canSubmit(await stateOf(tx, row), turnOf(actor)))
      throw new ORPCError("CONFLICT", { message: t("QUOTATION_MOVED_ON", stepText(row.step)) });
    if (row.updatedAt.getTime() !== o.expectUpdatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("QUOTATION_CHANGED_WHILE_CHECKING") });
    // Stamped before the event: the submit itself is not "since".
    await tx.update(quotation).set({ clientPrivate: false, updatedAt: dbNow }).where(eq(quotation.id, row.id));
    return append(tx, {
      tenantId, quotationId: row.id, kind: "submitted", actor,
      payload: { inputs: await blockInputs(tx, row.id), ...(o.prices ? { prices: o.prices } : {}), ...(o.header ? { header: o.header } : {}) },
    });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/** The customer takes its sent draft back while nothing has happened since the submit (canWithdraw): private
 *  again, gone from staff. */
export async function withdraw(tenantId: string, quotationId: string, actor: Actor): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fenced(await lockRow(tx, tenantId, quotationId), actor);
    if (!canWithdraw(await stateOf(tx, row), turnOf(actor)))
      throw new ORPCError("CONFLICT", { message: t("QUOTATION_MOVED_ON", stepText(row.step)) });
    await tx.update(quotation).set({ clientPrivate: true, updatedAt: dbNow }).where(eq(quotation.id, row.id));
    return append(tx, { tenantId, quotationId: row.id, kind: "withdrawn", actor });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/** Entering `quoted`: `inputs` default to the blocks' under the lock; the poster passes the inputs its lines
 *  were built from. */
type QuotedDoc = Omit<QuotedPayload, "inputs"> & Partial<Pick<QuotedPayload, "inputs">>;

/**
 * A SAP or Beas document took a quotation to a fixed step (rule 1) — its posting or update (`quoted`), an
 * order, a work order, a delivery, an invoice, a reclamation (the walk). From any custom step (an order on a
 * accepted or declined quotation still makes it Ordered: the document exists), from a fixed step only
 * forward — a jump is one move — and `reclamation` in and out as an overlay: `{ dropTo }` leaves it for the
 * furthest other step once no reclamation is open. A step the workspace cannot reach writes nothing (the
 * timeline still shows the document). Entering `quoted` freezes every block's inputs and revises each block
 * against the last frozen ones. `set`: what the quotations module writes beside the step (the SAP link, the
 * draft cleared, the list fields off SAP's response). `also`: the quotations module's own writes that go with
 * the move (its blocks' frozen figures), in the same transaction, given the row as locked before it — run only
 * when it moves. `userId`: whoever made the document through Confire; null when a SAP read found it. Answers
 * whether it moved.
 */
export async function enterFixed(
  tenantId: string, quotationId: string, key: FixedStepKey | { dropTo: FixedStepKey },
  doc: SapStepPayload | QuotedDoc, userId: string | null,
  set: Partial<Pick<Quotation, "b1DocEntry" | "b1Company" | "quotedAt" | "draft"> & ListFields> = {},
  also?: (tx: Tx, before: Quotation) => Promise<void>,
): Promise<boolean> {
  const eventId = await db.transaction(async (tx) => {
    const row = await lockRow(tx, tenantId, quotationId);
    if (!row) return null;
    const to = fixedTarget(await lifecycleFor(tx, tenantId, row), row.step, key);
    if (!to) return null;
    const actor = { userId, side: "internal" as const };
    const quoted = to === "quoted"
      ? { ...doc, inputs: (doc as QuotedDoc).inputs ?? await blockInputs(tx, row.id) } as QuotedPayload : null;
    if (quoted) await revise(tx, tenantId, row.id, quoted.inputs, actor);
    await tx.update(quotation).set({
      step: to, stepAt: dbNow, clientPrivate: false, updatedAt: dbNow,
      // Posting starts the SAP walk: the next SAP read takes it on from the quotation now linked.
      // Dropping back keeps the later date, so the 12-month walk window still covers a closed reclamation.
      sapStepAt: quoted ? null
        : "docDate" in doc ? (typeof key === "object" && row.sapStepAt && row.sapStepAt > doc.docDate ? row.sapStepAt : doc.docDate)
        : row.sapStepAt,
      ...set,
    }).where(eq(quotation.id, row.id));
    await also?.(tx, row);
    return append(tx, {
      tenantId, quotationId: row.id, kind: "moved", actor,
      payload: { to, from: row.step, by: quoted ? "staff" : "sap", ...(quoted ?? doc) } as QuotationEventPayload,
    });
  });
  if (eventId) notifyInBackground(tenantId, eventId);
  return eventId !== null;
}

/**
 * Rule 4, for every handler that writes a quotation or its blocks — staff's and the portal's: it is a draft, not
 * in SAP (a posted quotation is SAP's, edited on its document page), and the actor's turn (the customer's while
 * private, staff's otherwise). Answers what it checked — the step and `clientPrivate` — which the UPDATE repeats
 * in its WHERE (`stillWritable`).
 */
export async function assertWritable(tenantId: string, quotationId: string, actor: Actor, q: DbOrTx = db):
  Promise<{ step: string; clientPrivate: boolean; fromPortal: boolean }> {
  const [row] = await q.select({ ...fenceCols, step: quotation.step }).from(quotation)
    .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId))).limit(1);
  const c = fenced(row, actor);
  if (c.b1DocEntry === null && canEdit(await lifecycleFor(q, tenantId, c), c, turnOf(actor)))
    return { step: c.step, clientPrivate: c.clientPrivate, fromPortal: c.fromPortal };
  throw new ORPCError("CONFLICT", { message: t("QUOTATION_LOCKED", stepText(c.step)) });
}

/** The quotation row, locked inside the writer's transaction, while it is still where `assertWritable` found it
 *  (`w`); else CONFLICT: a move, submit or withdraw landed in between. The writer then writes and stamps
 *  `updated_at` (`dbNow`) before it commits. */
export async function lockWritable(tx: Tx, tenantId: string, quotationId: string, w: { step: string; clientPrivate: boolean }): Promise<Quotation> {
  const [row] = await tx.select().from(quotation)
    .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId), stillWritable(w))).for("update");
  if (!row) throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
  return row;
}

/** A comment, both ways (§8). A customer's is always external; staff choose, except on an unposted staff draft
 *  (`visibilityOf`). `proven`: see `fenced`. */
export async function addComment(tenantId: string, quotationId: string, actor: Actor, note: string, internalOnly: boolean, proven?: string) {
  const row = await fencedRow(db, tenantId, quotationId, actor, proven);
  const id = await append(db, { tenantId, quotationId, kind: "comment", actor, note, visibility: visibilityOf(row, actor, internalOnly) });
  notifyInBackground(tenantId, id);
  return id;
}

/** A file on the timeline (D14), in any step a comment may be posted in — staff may keep it internal,
 *  as a note, and on an unposted staff draft it is (`visibilityOf`). The file and its event are one transaction;
 *  nothing deletes either. */
export async function addFile(
  tenantId: string, quotationId: string, actor: Actor,
  file: { name: string; mime: string; data: Buffer }, internalOnly: boolean, proven?: string,
): Promise<{ id: string; eventId: string }> {
  return withFile(tenantId, quotationId, actor, file, async (tx, fileId) => {
    const visibility = visibilityOf(await fencedRow(tx, tenantId, quotationId, actor, proven), actor, internalOnly);
    const eventId = await append(tx, { tenantId, quotationId, kind: "file", actor, visibility, payload: { fileId, name: file.name, size: file.data.length } });
    return { eventId, visibility };
  });
}

/** A file and the event that carries it (`event`, given the file's id; it says the visibility both share), in one
 *  transaction — then the event's notification. */
async function withFile(
  tenantId: string, quotationId: string, actor: Actor, file: { name: string; mime: string; data: Buffer },
  event: (tx: Tx, fileId: string) => Promise<{ eventId: string; visibility: "internal" | "external" }>,
): Promise<{ id: string; eventId: string }> {
  const id = crypto.randomUUID();
  const eventId = await db.transaction(async (tx) => {
    const { eventId, visibility } = await event(tx, id);
    await tx.insert(quotationFile).values({
      id, tenantId, quotationId, eventId, name: file.name, mime: file.mime, size: file.data.length, data: file.data,
      uploadedBy: actor.userId, visibility,
    });
    return eventId;
  });
  notifyInBackground(tenantId, eventId);
  return { id, eventId };
}

/** A sales document sent from Confire (document-mail spec §5.5 step 3): the PDF as sent, as a file of the
 *  quotation's, and its `document_sent` event, in one transaction — then the event's notification.
 *  Written after the send, so it never claims a mail that did not leave. Any step. Staff only. */
export async function addDocumentSent(
  tenantId: string, quotationId: string, actor: Actor,
  file: { name: string; data: Buffer }, sent: Omit<DocumentSentPayload, "fileId">,
): Promise<string> {
  if (actor.side !== "internal") throw new ORPCError("FORBIDDEN");
  const r = await withFile(tenantId, quotationId, actor, { ...file, mime: "application/pdf" }, async (tx, fileId) =>
    ({ eventId: await append(tx, { tenantId, quotationId, kind: "document_sent", actor, payload: { ...sent, fileId } }), visibility: "external" }));
  return r.eventId;
}

/** A quotation's file as the actor may download it, or NOT_FOUND: the quotation fenced as for any read, and
 *  the portal sees `external` files only — the same fence as the timeline. The branding logo (no quotation)
 *  is not served here. `proven`: see `fenced`. */
export async function quotationFileFor(tenantId: string, fileId: string, actor: Actor, proven?: string) {
  const [f] = await db.select().from(quotationFile)
    .where(and(eq(quotationFile.id, fileId), eq(quotationFile.tenantId, tenantId))).limit(1);
  if (!f?.quotationId || (actor.side === "external" && f.visibility !== "external")) throw new ORPCError("NOT_FOUND");
  await fencedRow(db, tenantId, f.quotationId, actor, proven);
  return f;
}
