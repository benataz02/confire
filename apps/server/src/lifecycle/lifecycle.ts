import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  db, configuration, quotation, quotationEvent, quotationFile, request, sapConnection,
  allowedMove, answersFor, canDecline, canEditRequest, canSubmit, canWithdraw, fixedTarget, lifecycleOf,
  type Configuration, type DocumentSentPayload, type FixedStepKey, type FrozenInputs, type Lifecycle, type MoveRef,
  type PortalPrice, type ProjectInputs, type Quotation, type QuotationEventKind, type QuotationHeader,
  type QuotationEventPayload, type QuotationState, type QuotedPayload, type RequestLine, type RequestRow, type RequestState,
  type RevisionDiff, type SapStepPayload,
} from "@confire/db";
import type { Val } from "@confire/config-engine";
import { sameJson } from "../platform/canon.ts";
import { notifyInBackground } from "../notifications/notify.ts";
import { stepText, t } from "../platform/i18n/index.ts";

// A request's lifecycle (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md §4.2–4.3):
// the ONLY writer of request.status and its SAP pointer, of quotation_event, and of timeline files. Both processes import it — the portal's customer moves and staff's — so the two sides cannot
// enforce different rules (the portal/members.ts pattern). The rules themselves are pure, in @confire/db/lifecycle;
// this module locks, checks and writes.
//
// Every move locks the row, checks where it stands, and writes the new step or status and its events in one
// transaction. The side that loses a race reads what the winner left and gets a message, instead of a lost write.
// Once a write commits, notify.ts tells whoever is eligible, off the request path.
//
// Every other writer of a request or its configurations (requests/, the configurator, the portal):
// - checks `assertRequestWritable` first and writes under `lockRequest` (the request still a draft);
// - bumps `request.updated_at` (`clock_timestamp()`, the events' clock) in the same transaction: `submit`'s
//   stale-page check and `withdraw`'s "nothing since" read it.

export type Side = "internal" | "external";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;

/** Who acts. `cardCode` is the portal seat's company — the external fence, always read against a
 *  quotation or request already loaded by (id, tenantId), since a CardCode alone names a company at every tenant. */
export type Actor = { userId: string; side: Side; cardCode?: string };
const turnOf = (a: Actor): "client" | "staff" => (a.side === "external" ? "client" : "staff");

/** What an event or a file is on: a quotation, or a request until posting moves it to its quotation. */
export type On = { quotationId: string } | { requestId: string };
const onCols = (on: On) =>
  ({ quotationId: "quotationId" in on ? on.quotationId : null, requestId: "requestId" in on ? on.requestId : null });
/** The events of `on`. */
export const eventsOf = (on: On) =>
  ("quotationId" in on ? eq(quotationEvent.quotationId, on.quotationId) : eq(quotationEvent.requestId, on.requestId));

/** Staff never see a customer's unsent request: the SQL half, for lists and reads. */
export const staffVisible = sql`${request.status} <> 'draft'`;
/** A `moved` event into `quoted`: one per posting or update of the quotation (its payload names it). */
export const quotedEvent = sql`(${quotationEvent.kind} = 'moved' and ${quotationEvent.payload}->>'to' = 'quoted')`;
/** The database's clock, the one events' `at` defaults to: a row stamp and an event compare without skew. Every
 *  writer of a request or its configurations stamps `updated_at` with it. */
export const dbNow = sql<Date>`clock_timestamp()`;

/** Whether the workspace's agent has Beas (agentStatus stores it on every status read): its steps are
 *  targets and columns only then. */
export async function beasOf(q: DbOrTx, tenantId: string): Promise<boolean> {
  const [c] = await q.select({ beas: sapConnection.beas }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return c?.beas ?? false;
}

/** The lifecycle as every rule about a request reads it: the active steps, and the status it stands on
 *  kept even when Beas has gone away. */
export async function lifecycleFor(q: DbOrTx, tenantId: string, row: { step: string } | { status: string }): Promise<Lifecycle> {
  return lifecycleOf({ beas: await beasOf(q, tenantId), at: "status" in row ? row.status : row.step });
}

export type QuotationRow = Pick<Quotation, "id" | "step" | "fromPortal">;

/** A quotation as the pure rules judge it: the move that entered its step. */
export async function stateOf(q: DbOrTx, row: QuotationRow): Promise<QuotationState> {
  const [moved] = await q.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, row.id), eq(quotationEvent.kind, "moved")))
    .orderBy(desc(quotationEvent.at)).limit(1);
  const m = moved?.payload as Partial<MoveRef> | null | undefined;
  return { step: row.step, fromPortal: row.fromPortal, entered: m?.by && m.from ? { by: m.by, from: m.from } : null };
}

/** A request as the pure rules judge it: its status, its last submit — `since`: a later event, or a write of
 *  the row after it (`submit` stamps the row before its event) — and whether an answer took it off `quoted`. */
export async function requestStateOf(q: DbOrTx, row: Pick<RequestRow, "id" | "status">): Promise<RequestState> {
  // In SQL: a timestamptz read back into JS loses its microseconds.
  const [sent] = await q.select({
    since: sql<boolean>`exists (select 1 from ${quotationEvent} l where l.request_id = ${quotationEvent.requestId}
      and l.at > ${quotationEvent.at}) or ${request.updatedAt} > ${quotationEvent.at}`,
  }).from(quotationEvent).innerJoin(request, eq(request.id, quotationEvent.requestId))
    .where(and(eq(quotationEvent.requestId, row.id), eq(quotationEvent.kind, "submitted")))
    .orderBy(desc(quotationEvent.at)).limit(1);
  const [moved] = await q.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.requestId, row.id), eq(quotationEvent.kind, "moved")))
    .orderBy(desc(quotationEvent.at)).limit(1);
  const m = moved?.payload as Partial<MoveRef> | null | undefined;
  const answered = m?.from === "quoted" && m.to === row.status && m.by !== "sap";
  return { status: row.status, submitted: sent ? { since: sent.since } : null, answered };
}

export const inputsOf = (p: Pick<Configuration, "entries" | "batches" | "tables">): ProjectInputs =>
  ({ entries: p.entries, batches: p.batches, tables: p.tables });

/** Every block's inputs, by configuration id. */
async function blockInputs(q: DbOrTx, on: On): Promise<Record<string, ProjectInputs>> {
  const rows = await q.select({ id: configuration.id, entries: configuration.entries, batches: configuration.batches, tables: configuration.tables })
    .from(configuration).where("quotationId" in on ? eq(configuration.quotationId, on.quotationId) : eq(configuration.requestId, on.requestId));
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
/** The list fields off a request's header or a SAP quotation row (SAP's field names). SAP's -1 is "no sales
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
  tenantId: string; on: On; kind: QuotationEventKind; actor: { userId: string | null; side: Side };
  configurationId?: string; visibility?: "external" | "internal"; note?: string | null; payload?: QuotationEventPayload | null;
}) {
  const [row] = await q.insert(quotationEvent).values({
    tenantId: e.tenantId, ...onCols(e.on), configurationId: e.configurationId ?? null, kind: e.kind,
    actorUserId: e.actor.userId, actorSide: e.actor.side,
    visibility: e.visibility ?? "external", note: e.note ?? null, payload: e.payload ?? null,
  }).returning({ id: quotationEvent.id });
  return row!.id;
}

/** Staff choose internal; a customer's is always external. */
const visibilityOf = (actor: Actor, internalOnly = false): "internal" | "external" =>
  actor.side === "internal" && internalOnly ? "internal" : "external";

/**
 * A quotation the actor may see, or NOT_FOUND (a foreign id is indistinguishable from a missing one). Staff: any. A
 * customer (§5.7): only when `proven` — the CardCode the caller read live off the SAP quotation — is the seat's.
 * The list fields are never the fence.
 */
export function fenced<T>(row: T | undefined, actor: Actor, proven?: string): T {
  if (!row || (actor.side === "external" && (!actor.cardCode || proven !== actor.cardCode))) throw new ORPCError("NOT_FOUND");
  return row;
}

/** A request the actor may see, or NOT_FOUND: staff any but a customer's draft; a customer its company's,
 *  by the CardCode its creation locked. */
export function fencedRequest<T extends Pick<RequestRow, "cardCode" | "status">>(row: T | undefined, actor: Actor): T {
  if (!row || (actor.side === "internal" ? row.status === "draft" : !actor.cardCode || row.cardCode !== actor.cardCode))
    throw new ORPCError("NOT_FOUND");
  return row;
}

const requestRow = async (q: DbOrTx, tenantId: string, id: string) =>
  (await q.select().from(request).where(and(eq(request.id, id), eq(request.tenantId, tenantId))).limit(1))[0];

/** `on` fenced for the actor: a request by its CardCode, a quotation by `proven`. */
async function fencedOn(q: DbOrTx, tenantId: string, on: On, actor: Actor, proven?: string) {
  if ("requestId" in on) return void fencedRequest(await requestRow(q, tenantId, on.requestId), actor);
  const [row] = await q.select({ id: quotation.id }).from(quotation)
    .where(and(eq(quotation.id, on.quotationId), eq(quotation.tenantId, tenantId))).limit(1);
  fenced(row, actor, proven);
}

const lockRow = async (tx: Tx, tenantId: string, quotationId: string) => (await tx.select().from(quotation)
  .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId))).for("update"))[0];
const lockReq = async (tx: Tx, tenantId: string, id: string) => (await tx.select().from(request)
  .where(and(eq(request.id, id), eq(request.tenantId, tenantId))).for("update"))[0];

// --- the request -----------------------------------------------------------------------------------------

/**
 * A customer's new draft request and its `created` event, in one transaction. Its CardCode is the seat's company,
 * never an input (it is the fence); the list fields are read off the header, so the two never disagree. `lines` are
 * requests.ts' to check; `also`, in the same transaction, links what they name (its configurations).
 */
export async function createRequest(tenantId: string, actor: Actor, header: QuotationHeader, lines: RequestLine[] = [],
  also?: (tx: Tx, id: string) => Promise<void>): Promise<{ id: string }> {
  if (actor.side !== "external" || !actor.cardCode) throw new ORPCError("FORBIDDEN");
  const h = { ...header, CardCode: actor.cardCode };
  const list = listFieldsOf(h);
  return db.transaction(async (tx) => {
    const [ins] = await tx.insert(request).values({
      tenantId, cardCode: actor.cardCode!, cardName: list.cardName, salesPersonCode: list.salesPersonCode,
      header: h, lines, createdBy: actor.userId,
    }).returning({ id: request.id });
    await append(tx, { tenantId, on: { requestId: ins!.id }, kind: "created", actor });
    await also?.(tx, ins!.id);
    return { id: ins!.id };
  });
}

/**
 * The customer sends its draft (§5.4): `submitted`, and a `submitted` event freezing every block's inputs
 * — and `prices`, the figures it saw — in one transaction. `expectUpdatedAt` pins the submit to the request the
 * caller validated (every write bumps it), so a change in between is refused.
 */
export async function submit(tenantId: string, requestId: string, actor: Actor, o: {
  expectUpdatedAt: Date; prices?: Record<string, PortalPrice[]>; header?: FrozenInputs["header"];
}): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fencedRequest(await lockReq(tx, tenantId, requestId), actor);
    if (!canSubmit(row.status, turnOf(actor))) throw new ORPCError("CONFLICT", { message: t("REQUEST_MOVED_ON") });
    if (row.updatedAt.getTime() !== o.expectUpdatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("QUOTATION_CHANGED_WHILE_CHECKING") });
    // Stamped before the event: the submit itself is not "since".
    await tx.update(request).set({ status: "submitted", statusAt: dbNow, updatedAt: dbNow }).where(eq(request.id, row.id));
    const on = { requestId: row.id };
    return append(tx, {
      tenantId, on, kind: "submitted", actor,
      payload: { inputs: await blockInputs(tx, on), ...(o.prices ? { prices: o.prices } : {}), ...(o.header ? { header: o.header } : {}) },
    });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/** The customer takes its sent request back while nothing has happened since the submit (canWithdraw): a draft
 *  again, gone from staff. */
export async function withdraw(tenantId: string, requestId: string, actor: Actor): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fencedRequest(await lockReq(tx, tenantId, requestId), actor);
    if (!canWithdraw(await requestStateOf(tx, row), turnOf(actor))) throw new ORPCError("CONFLICT", { message: t("REQUEST_MOVED_ON") });
    await tx.update(request).set({ status: "draft", statusAt: dbNow, updatedAt: dbNow }).where(eq(request.id, row.id));
    return append(tx, { tenantId, on: { requestId: row.id }, kind: "withdrawn", actor });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/** Staff will not quote what the customer sent: `declined`, with its `moved` event (the customer hears of it). */
export async function decline(tenantId: string, requestId: string, actor: Actor, note?: string | null): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fencedRequest(await lockReq(tx, tenantId, requestId), actor);
    if (!canDecline(row.status, turnOf(actor))) throw new ORPCError("CONFLICT", { message: t("REQUEST_MOVED_ON") });
    await tx.update(request).set({ status: "declined", statusAt: dbNow, updatedAt: dbNow }).where(eq(request.id, row.id));
    return append(tx, {
      tenantId, on: { requestId: row.id }, kind: "moved", actor, note: note?.trim() || null,
      payload: { to: "declined", from: row.status, by: "staff" } as QuotationEventPayload,
    });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/** Rule 4, for every handler that writes a request or its configurations: the customer's while a draft, staff's
 *  configurations once sent (canEditRequest). Answers the row as read; the writer then locks it with `lockRequest`. */
export async function assertRequestWritable(tenantId: string, requestId: string, actor: Actor, q: DbOrTx = db): Promise<RequestRow> {
  const row = fencedRequest(await requestRow(q, tenantId, requestId), actor);
  if (!canEditRequest(row.status, turnOf(actor))) throw new ORPCError("CONFLICT", { message: t("REQUEST_LOCKED") });
  return row;
}

/** The request row, locked inside the writer's transaction, while it is still where `assertRequestWritable` found
 *  it (`status`); else CONFLICT: a submit, withdraw, decline or post landed in between. The writer then writes and
 *  stamps `updated_at` (`dbNow`) before it commits. */
export async function lockRequest(tx: Tx, tenantId: string, requestId: string, status: RequestRow["status"] = "draft"): Promise<RequestRow> {
  const [row] = await tx.select().from(request)
    .where(and(eq(request.id, requestId), eq(request.tenantId, tenantId), eq(request.status, status))).for("update");
  if (!row) throw new ORPCError("CONFLICT", { message: t("REQUEST_STALE") });
  return row;
}

// --- the quotation ---------------------------------------------------------------------------------------

/**
 * Confire's side of a SAP quotation (§5.1): posted from Confire's create form (quotations/post.ts), or made in the
 * SAP client, from the first Confire write that needs one — at `quoted` (the walk takes it on from there), with its
 * `created` event, written only by the call that inserted it. Two at once agree on one row (the unique index on
 * tenant, company, DocEntry). `userId`: whoever's write needed it; null for a background read. `quoted`: Confire
 * posted it, so its new side also gets the `quoted` move; `requestId`: the customer's request it posts, still
 * sent — its events, files and configurations become the quotation's and the request goes, in this transaction,
 * before the quote revises its blocks against what the customer sent. `also`: written in the same transaction, on
 * the new or found side.
 */
export async function adoptPosted(
  tenantId: string, company: string, docEntry: number, list: ListFields, userId: string | null,
  o: { quoted?: Omit<QuotedPayload, "company" | "docEntry">; requestId?: string; also?: (tx: Tx, id: string) => Promise<void> } = {},
): Promise<string> {
  let notify: string | null = null;
  const id = await db.transaction(async (tx) => {
    const req = o.requestId ? await lockReq(tx, tenantId, o.requestId) : undefined;
    if (o.requestId && req?.status !== "submitted") throw new ORPCError("CONFLICT", { message: t("REQUEST_POSTED") });
    // No conflict target: the index is on an expression (coalesce) with a WHERE, which drizzle cannot name.
    const [ins] = await tx.insert(quotation).values({
      tenantId, step: "quoted", fromPortal: !!req, b1DocEntry: docEntry, b1Company: company, createdBy: req ? req.createdBy : userId,
      quotedAt: o.quoted ? new Date() : null, ...list,
    }).onConflictDoNothing().returning({ id: quotation.id });
    let id = ins?.id;
    if (!ins) {
      const [had] = await tx.select({ id: quotation.id }).from(quotation).where(and(
        eq(quotation.tenantId, tenantId), eq(quotation.b1Company, company), eq(quotation.b1DocEntry, docEntry),
      )).limit(1);
      if (!had) throw new Error(`adoptPosted: no quotation side for ${company}/${docEntry} after a conflict`);
      id = had.id;
    }
    if (req) {
      const moved = { quotationId: id!, requestId: null };
      await tx.update(quotationEvent).set(moved).where(eq(quotationEvent.requestId, req.id));
      await tx.update(quotationFile).set(moved).where(eq(quotationFile.requestId, req.id));
      await tx.update(configuration).set(moved).where(eq(configuration.requestId, req.id));
      await tx.delete(request).where(eq(request.id, req.id));
    }
    if (ins) {
      const actor = { userId, side: "internal" as const };
      const on = { quotationId: ins.id };
      if (req && o.quoted) await revise(tx, tenantId, { quotationId: ins.id }, o.quoted.inputs, actor);
      // Confire's own post: made by staff, its history staff's until the `quoted` move (a SAP-made one's as it was).
      if (!req) await append(tx, { tenantId, on, kind: "created", actor, ...(o.quoted ? { visibility: "internal" as const } : {}) });
      if (o.quoted) notify = await append(tx, {
        tenantId, on, kind: "moved", actor,
        payload: { to: "quoted", from: req ? "request" : "draft", by: "staff", ...o.quoted, docEntry, company } as QuotationEventPayload,
      });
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
async function lastFrozen(q: DbOrTx, on: On): Promise<Record<string, ProjectInputs>> {
  const [base] = await q.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eventsOf(on), or(eq(quotationEvent.kind, "submitted"), quotedEvent)))
    .orderBy(desc(quotationEvent.at)).limit(1);
  return (base?.payload as FrozenInputs | null | undefined)?.inputs ?? {};
}

/** One `revised` per changed block per round, written by the posting that hands the quotation to the
 *  customer — never per edit. It mails nobody on its own: the quote's own mail lists it. A block new since
 *  the baseline has nothing to diff against. */
async function revise(tx: Tx, tenantId: string, on: On, cur: Record<string, ProjectInputs>, actor: { userId: string | null; side: Side }) {
  const base = await lastFrozen(tx, on);
  for (const [configurationId, inputs] of Object.entries(cur)) {
    const diff = base[configurationId] ? revisionDiff(base[configurationId], inputs) : null;
    if (diff) await append(tx, { tenantId, on, configurationId, kind: "revised", actor, payload: diff });
  }
}

/**
 * A portal customer's answer (movesFor): accepted or declined, given in the portal or recorded by staff, with its
 * event, in one transaction — then, after commit, the event's notifications. No move hands a quotation to the
 * customer (`quoted` is fixed), so none freezes or revises anything. `payload` adds to the `moved` event, built from
 * the locked row. `proven`: see `fenced`.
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
    await tx.update(quotation).set({ step: to, stepAt: dbNow, updatedAt: dbNow }).where(eq(quotation.id, row.id));
    const eventId = await append(tx, {
      tenantId, on: { quotationId: row.id }, kind: "moved", actor, note: o.note?.trim() || null,
      payload: { to, from: row.step, by: turnOf(actor), ...o.payload?.(row) } as QuotationEventPayload,
    });
    return { from: row.step, eventId };
  });
  notifyInBackground(tenantId, r.eventId);
  return { from: r.from, to, eventId: r.eventId };
}

// --- after posting: the request keeps the lifecycle ----------------------------------------------------

/** What posting recorded: the SAP quotation, the engine's figures and every block's inputs it was built from, and the
 *  SalesPersonCode Confire sent. */
export type Posted = {
  company: string; docEntry: number; docNum: number | null; value: number; inputs: Record<string, ProjectInputs>;
  salesPersonCode: number | null;
};

/**
 * Staff posted a submitted request (quotations/post.ts), in the post's transaction: `quoted`, the SAP pointer, the
 * posted SalesPersonCode (SAP's -1 is none), each block revised against what the customer sent, and the `moved`
 * event. Nothing is deleted: the request keeps its story. Answers the event id; the caller notifies after commit
 * (`notifyInBackground`). A request no longer `submitted` is CONFLICT.
 */
export async function markPosted(tx: Tx, tenantId: string, requestId: string, posted: Posted, userId: string): Promise<string> {
  const row = await lockReq(tx, tenantId, requestId);
  if (row?.status !== "submitted") throw new ORPCError("CONFLICT", { message: t("REQUEST_POSTED") });
  const on = { requestId: row.id };
  const actor = { userId, side: "internal" as const };
  await revise(tx, tenantId, on, posted.inputs, actor);
  const sp = posted.salesPersonCode;
  await tx.update(request).set({
    status: "quoted", statusAt: dbNow, updatedAt: dbNow, quotedAt: dbNow,
    b1DocEntry: posted.docEntry, b1Company: posted.company, salesPersonCode: sp !== null && sp >= 0 ? sp : null,
  }).where(eq(request.id, row.id));
  const { salesPersonCode: _sp, ...doc } = posted;
  return append(tx, {
    tenantId, on, kind: "moved", actor,
    payload: { to: "quoted", from: row.status, by: "staff", ...doc } as QuotationEventPayload,
  });
}

/**
 * The customer's answer to its quoted request (answersFor), given in the portal or recorded by staff, with its
 * `moved` event, in one transaction — then its notifications. Accepting is final: a second answer from a stale page
 * is CONFLICT `QUOTE_ALREADY_ANSWERED`.
 */
export async function answer(
  tenantId: string, requestId: string, to: "accepted" | "declined", actor: Actor, note?: string | null,
): Promise<{ eventId: string }> {
  const eventId = await db.transaction(async (tx) => {
    const row = fencedRequest(await lockReq(tx, tenantId, requestId), actor);
    const state = await requestStateOf(tx, row);
    if (!answersFor(state).includes(to))
      throw new ORPCError("CONFLICT", { message: state.answered ? t("QUOTE_ALREADY_ANSWERED") : t("QUOTATION_MOVED_ON", stepText(row.status)) });
    await tx.update(request).set({ status: to, statusAt: dbNow, updatedAt: dbNow }).where(eq(request.id, row.id));
    return append(tx, {
      tenantId, on: { requestId: row.id }, kind: "moved", actor, note: note?.trim() || null,
      payload: { to, from: row.status, by: turnOf(actor) } as QuotationEventPayload,
    });
  });
  notifyInBackground(tenantId, eventId);
  return { eventId };
}

/**
 * A SAP or Beas document took a posted request to a fixed status (rule 1): an order, a work order, a delivery, an
 * invoice, a reclamation (the walk). From `quoted`, `accepted` or `declined`, from a fixed status only forward — a
 * jump is one move — and `reclamation` in and out as an overlay: `{ dropTo }` leaves it for the furthest other
 * status once no reclamation is open. A status the workspace cannot reach writes nothing (the page still shows the
 * document). `userId`: whoever made the document through Confire; null when a read found it. Answers whether it
 * moved.
 */
export async function enterFixed(
  tenantId: string, requestId: string, key: FixedStepKey | { dropTo: FixedStepKey }, doc: SapStepPayload, userId: string | null,
): Promise<boolean> {
  const eventId = await db.transaction(async (tx) => {
    const row = await lockReq(tx, tenantId, requestId);
    if (!row) return null;
    const to = fixedTarget(await lifecycleFor(tx, tenantId, row), row.status, key);
    if (!to) return null;
    await tx.update(request).set({
      status: to, statusAt: dbNow, updatedAt: dbNow,
      // Dropping back keeps the later date, so the 12-month walk window still covers a closed reclamation.
      sapStatusAt: typeof key === "object" && row.sapStatusAt && row.sapStatusAt > doc.docDate ? row.sapStatusAt : doc.docDate,
    }).where(eq(request.id, row.id));
    return append(tx, {
      tenantId, on: { requestId: row.id }, kind: "moved", actor: { userId, side: "internal" },
      payload: { to, from: row.status, by: "sap", ...doc } as QuotationEventPayload,
    });
  });
  if (eventId) notifyInBackground(tenantId, eventId);
  return eventId !== null;
}

/** A comment, both ways (§8), on a request or a quotation. A customer's is always external; staff choose.
 *  `proven`: see `fenced`. */
export async function addComment(tenantId: string, on: On, actor: Actor, note: string, internalOnly: boolean, proven?: string) {
  await fencedOn(db, tenantId, on, actor, proven);
  const id = await append(db, { tenantId, on, kind: "comment", actor, note, visibility: visibilityOf(actor, internalOnly) });
  notifyInBackground(tenantId, id);
  return id;
}

/** A file on the timeline (D14), in any step a comment may be posted in — staff may keep it internal, as a note.
 *  The file and its event are one transaction; nothing deletes either. */
export async function addFile(
  tenantId: string, on: On, actor: Actor,
  file: { name: string; mime: string; data: Buffer }, internalOnly: boolean, proven?: string,
): Promise<{ id: string; eventId: string }> {
  return withFile(tenantId, on, actor, file, async (tx, fileId) => {
    await fencedOn(tx, tenantId, on, actor, proven);
    const visibility = visibilityOf(actor, internalOnly);
    const eventId = await append(tx, { tenantId, on, kind: "file", actor, visibility, payload: { fileId, name: file.name, size: file.data.length } });
    return { eventId, visibility };
  });
}

/** A file and the event that carries it (`event`, given the file's id; it says the visibility both share), in one
 *  transaction — then the event's notification. */
async function withFile(
  tenantId: string, on: On, actor: Actor, file: { name: string; mime: string; data: Buffer },
  event: (tx: Tx, fileId: string) => Promise<{ eventId: string; visibility: "internal" | "external" }>,
): Promise<{ id: string; eventId: string }> {
  const id = crypto.randomUUID();
  const eventId = await db.transaction(async (tx) => {
    const { eventId, visibility } = await event(tx, id);
    await tx.insert(quotationFile).values({
      id, tenantId, ...onCols(on), eventId, name: file.name, mime: file.mime, size: file.data.length, data: file.data,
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
  const on = { quotationId };
  const r = await withFile(tenantId, on, actor, { ...file, mime: "application/pdf" }, async (tx, fileId) =>
    ({ eventId: await append(tx, { tenantId, on, kind: "document_sent", actor, payload: { ...sent, fileId } }), visibility: "external" }));
  return r.eventId;
}

/** A file as the actor may download it, or NOT_FOUND: its request or quotation fenced as for any read, and the
 *  portal sees `external` files only — the same fence as the timeline. The branding logo (neither) is not served
 *  here. `proven`: see `fenced`. */
export async function quotationFileFor(tenantId: string, fileId: string, actor: Actor, proven?: string) {
  const [f] = await db.select().from(quotationFile)
    .where(and(eq(quotationFile.id, fileId), eq(quotationFile.tenantId, tenantId))).limit(1);
  const on: On | null = f?.requestId ? { requestId: f.requestId } : f?.quotationId ? { quotationId: f.quotationId } : null;
  if (!f || !on || (actor.side === "external" && f.visibility !== "external")) throw new ORPCError("NOT_FOUND");
  await fencedOn(db, tenantId, on, actor, proven);
  return f;
}
