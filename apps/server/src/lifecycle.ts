import { ORPCError } from "@orpc/server";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import {
  db, configuration, configurationEvent, configurationFile, member, pipeline, sapConnection,
  activeSteps, allowedMove, canEdit, fixedTarget, stepInfo,
  type Configuration, type ConfigEventKind, type ConfigState, type DocumentSentPayload, type FixedStepKey, type MoveRef,
  type PipelineStep, type ProjectCustomer, type ProjectEventPayload, type ProjectInputs, type QuotedPayload,
  type RevisionDiff, type SapStepPayload,
} from "@confire/db";
import type { Val } from "@confire/config-engine";
import { sameJson } from "./canon.ts";
import { staffOf } from "./notifications.ts";
import { notifyInBackground } from "./notify.ts";
import { assertFilable } from "./projects.ts";
import { seedPipelines } from "./pipelines.ts";
import { t, type TextKey } from "./i18n/index.ts";

// A configuration's lifecycle (spec 2026-11-23 §5.4, §5.6): the ONLY writer of configuration.step and of
// configuration_event, and of a configuration's files. Both processes import it — the portal's client
// moves and staff's — so the two sides cannot enforce different rules (the portal/members.ts pattern).
// The rules themselves are pure, in @confire/db/pipeline; this module locks, checks and writes.
//
// Every move locks the row, checks where it stands, and writes the new step and its events in one
// transaction. The side that loses a race reads the step the winner left and gets a message naming it,
// instead of a lost write. Once a write commits, notify.ts tells whoever is eligible, off the request path.

export type Side = "internal" | "external";
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;

/** Who acts. `cardCode` is the portal seat's company — the external fence, always read against a
 *  configuration already loaded by (id, tenantId), since a CardCode alone names a company at every tenant. */
export type Actor = { userId: string; side: Side; cardCode?: string };
const turnOf = (a: Actor): "client" | "staff" => (a.side === "external" ? "client" : "staff");

/** Staff never see a client's private draft (rule 5): the SQL half, for lists and reads. */
export const staffVisible = eq(configuration.clientPrivate, false);
/** Its candidates are picked, or there is only one (nothing to pick): what a quote from a list needs. */
export const pickedSql = sql<"yes" | "no">`case when jsonb_array_length(coalesce(${configuration.selection}, '[]'::jsonb)) > 0
  or jsonb_array_length(${configuration.candidates}) = 1 then 'yes' else 'no' end`;
/** A `moved` event into `quoted`: one per quotation a configuration has had (its payload names it). */
export const quotedEvent = sql`(${configurationEvent.kind} = 'moved' and ${configurationEvent.payload}->>'to' = 'quoted')`;
/** The input UPDATE's race guard: it writes only while the step is still the one assertWritable checked. */
export const stepIs = (step: string) => eq(configuration.step, step);

/** The tenant's pipelines (or the one `id`) as the rules read them: `all` their steps, the workspace's
 *  Beas flag, `steps` the active ones (activeSteps: the board's columns, the targets) and `at(step)` — the
 *  active ones with the step a configuration stands on kept, which is what every rule about that
 *  configuration reads. One read. Inside a transaction it holds the rows FOR SHARE, so pipelines.save
 *  (FOR UPDATE) cannot take a step away between a writer's check and its write; a plain read locks nothing. */
export async function loadPipelines(q: DbOrTx, tenantId: string, id?: string) {
  const read = q.select({ id: pipeline.id, name: pipeline.name, all: pipeline.steps, beas: sapConnection.beas })
    .from(pipeline).leftJoin(sapConnection, eq(sapConnection.tenantId, pipeline.tenantId))
    .where(and(eq(pipeline.tenantId, tenantId), id ? eq(pipeline.id, id) : undefined));
  const rows = await (q === db ? read : read.for("share", { of: pipeline }));
  return rows.map(({ id, name, all, beas: b }) => {
    const beas = b ?? false;
    return { id, name, all, beas, steps: activeSteps(all, { beas }), at: (step: string) => activeSteps(all, { beas, at: step }) };
  });
}
export type LoadedPipeline = Awaited<ReturnType<typeof loadPipelines>>[number];

export async function pipelineOf(q: DbOrTx, tenantId: string, pipelineId: string): Promise<LoadedPipeline> {
  const [p] = await loadPipelines(q, tenantId, pipelineId);
  if (!p) throw new ORPCError("NOT_FOUND");
  return p;
}

type StateRow = Pick<Configuration, "id" | "step" | "portalCardCode" | "clientPrivate" | "updatedAt" | "stepAt">;

/** The move that entered the current step: the latest `moved` event's `by` and `from`, and `since` —
 *  whether anything followed it: a later event (comment, file, assignment) or a write of the row
 *  (`updatedAt` past the move's `stepAt`, both written from one clock by the move itself). */
async function enteredOf(q: DbOrTx, row: StateRow): Promise<ConfigState["entered"]> {
  // `later` in SQL: a timestamptz read back into JS loses its microseconds, and the move itself would count.
  const [e] = await q.select({
    payload: configurationEvent.payload,
    later: sql<boolean>`exists (select 1 from ${configurationEvent} l where l.configuration_id = ${configurationEvent.configurationId}
      and l.at > ${configurationEvent.at})`,
  }).from(configurationEvent)
    .where(and(eq(configurationEvent.configurationId, row.id), eq(configurationEvent.kind, "moved")))
    .orderBy(desc(configurationEvent.at)).limit(1);
  const m = e?.payload as Partial<MoveRef> | null | undefined;
  if (!m?.by || !m.from) return null;
  return { by: m.by, from: m.from, since: e!.later || row.updatedAt.getTime() > row.stepAt.getTime() };
}

/** A configuration as the pure rules judge it. */
export async function stateOf(q: DbOrTx, row: StateRow): Promise<ConfigState> {
  return { step: row.step, portal: row.portalCardCode !== null, clientPrivate: row.clientPrivate, entered: await enteredOf(q, row) };
}

/** A step's word, as a message names it: the admin's label, else its translation, lower-cased. */
export const stepWord = (steps: PipelineStep[], key: string): string => {
  const s = steps.find((x) => x.key === key);
  return s?.label ?? t(`STEP_${key.toUpperCase()}` as TextKey).toLowerCase();
};

export const inputsOf = (p: Pick<Configuration, "entries" | "batches" | "tables">): ProjectInputs =>
  ({ entries: p.entries, batches: p.batches, tables: p.tables });

/** What staff changed since `base`, or null when nothing did (§7.4). Entry keys and table keys are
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

/** Append one event. Private to this module. */
async function append(q: DbOrTx, e: {
  tenantId: string; configId: string; kind: ConfigEventKind; actor: { userId: string | null; side: Side };
  visibility?: "external" | "internal"; note?: string | null; payload?: ProjectEventPayload | null;
}) {
  const [row] = await q.insert(configurationEvent).values({
    tenantId: e.tenantId, configurationId: e.configId, kind: e.kind,
    actorUserId: e.actor.userId, actorSide: e.actor.side,
    visibility: e.visibility ?? "external", note: e.note ?? null, payload: e.payload ?? null,
  }).returning({ id: configurationEvent.id });
  return row!.id;
}

/** A row the actor may see, or NOT_FOUND: a client sees only its company's; staff never a client's
 *  private draft. Not FORBIDDEN — a foreign id is indistinguishable from a missing one. */
function fenced<T extends { portalCardCode: string | null; clientPrivate: boolean }>(row: T | undefined, actor: Actor): T {
  if (!row) throw new ORPCError("NOT_FOUND");
  if (actor.side === "external" && (!actor.cardCode || row.portalCardCode !== actor.cardCode)) throw new ORPCError("NOT_FOUND");
  if (actor.side === "internal" && row.clientPrivate) throw new ORPCError("NOT_FOUND");
  return row;
}

async function fencedRow(q: DbOrTx, tenantId: string, configId: string, actor: Actor) {
  const [row] = await q.select({ portalCardCode: configuration.portalCardCode, clientPrivate: configuration.clientPrivate })
    .from(configuration).where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).limit(1);
  return fenced(row, actor);
}

/** The configuration's `created` event. */
export const recordCreated = (q: DbOrTx, tenantId: string, configId: string, actor: Actor, payload?: ProjectEventPayload) =>
  append(q, { tenantId, configId, kind: "created", actor, payload });

/** The inputs frozen last — a client's move to staff's turn, or entering `quoted` — the baseline a
 *  revision is diffed against (§7.4). */
async function lastFrozen(q: DbOrTx, configId: string): Promise<ProjectInputs | undefined> {
  const [base] = await q.select({ payload: configurationEvent.payload }).from(configurationEvent)
    .where(and(eq(configurationEvent.configurationId, configId), eq(configurationEvent.kind, "moved"),
      isNotNull(sql`${configurationEvent.payload}->'inputs'`)))
    .orderBy(desc(configurationEvent.at)).limit(1);
  return (base?.payload as { inputs?: ProjectInputs } | null)?.inputs;
}

/** One `revised` per round, written by the move that hands the configuration back toward the client —
 *  never per edit. It mails nobody on its own: the move's own mail lists it. Client's requests only. */
async function revise(tx: Tx, tenantId: string, row: Configuration, actor: { userId: string | null; side: Side }): Promise<string | null> {
  const base = await lastFrozen(tx, row.id);
  const diff = base ? revisionDiff(base, inputsOf(row)) : null;
  return diff ? append(tx, { tenantId, configId: row.id, kind: "revised", actor, payload: diff }) : null;
}

/**
 * Move a configuration to a custom step of its pipeline (rules 2 and 3), with its events, in one
 * transaction — then, after commit, the event's notifications.
 *
 * `expectCalculatedAt` pins a client's submit to the calculation the caller checked its gates against:
 * any input write nulls `calculatedAt`, and a recalculate moves it, so a match proves the inputs under
 * the lock are the ones that passed. `payload` adds to the `moved` event, built from the locked row.
 */
export async function move(tenantId: string, configId: string, to: string, actor: Actor, o: {
  note?: string | null; expectCalculatedAt?: Date; payload?: (row: Configuration) => Record<string, unknown>;
} = {}): Promise<{ from: string; to: string; eventId: string }> {
  const r = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(configuration)
      .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).for("update");
    const row = fenced(locked, actor);
    const p = await pipelineOf(tx, tenantId, row.pipelineId);
    const steps = p.at(row.step);
    const state = await stateOf(tx, row);
    if (!allowedMove(steps, state, turnOf(actor), to)) {
      // A second answer to a quote from a stale page (accepting is final).
      const answered = actor.side === "external" && state.entered?.by === "client" && state.entered.from === "quoted";
      throw new ORPCError("CONFLICT", { message: answered ? t("QUOTE_ALREADY_ANSWERED") : t("PROJECT_MOVED_ON", stepWord(p.all, row.step)) });
    }
    if (o.expectCalculatedAt && row.calculatedAt?.getTime() !== o.expectCalculatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("CONFIG_CHANGED_WHILE_CHECKING") });

    const portal = row.portalCardCode !== null;
    const cur = stepInfo(steps, row.step, portal)!;
    const next = stepInfo(steps, to, portal)!;
    // A client's move to staff's turn freezes the inputs the client handed over (§7.4).
    const freeze = portal && cur.turn === "client" && next.turn === "staff";
    // What staff changed is a revision only when staff hand it back — never on a client's own undo.
    const revisedId = portal && actor.side === "internal" && cur.turn === "staff" && next.turn === "client"
      ? await revise(tx, tenantId, row, actor) : null;
    // The client's own draft: a client put it back on its pipeline's first client step itself. Never one
    // with a SAP quotation: staff must keep seeing it, and the client must not delete it from under SAP.
    const clientPrivate = actor.side === "external" && row.b1DocEntry === null
      && steps.find((s) => !s.fixed && s.turn === "client")?.key === to;
    const now = new Date();
    await tx.update(configuration).set({
      step: to, stepAt: now, clientPrivate, updatedAt: now,
      // The first staff move takes a request nobody holds (today's accept); one reassigned stays put.
      // ponytail: requests only — an internal configuration has no assignee (Reassign refuses it).
      ...(actor.side === "internal" && portal ? { assigneeId: row.assigneeId ?? actor.userId } : {}),
    }).where(eq(configuration.id, row.id));
    const eventId = await append(tx, {
      tenantId, configId: row.id, kind: "moved", actor, note: o.note?.trim() || null,
      payload: { to, from: row.step, by: turnOf(actor), ...(freeze ? { inputs: inputsOf(row) } : {}), ...o.payload?.(row) } as ProjectEventPayload,
    });
    return { from: row.step, eventId, revisedId };
  });
  notifyInBackground(tenantId, r.eventId, r.revisedId);
  return { from: r.from, to, eventId: r.eventId };
}

/** What a quotation writes beside its step: the columns createQuote owns, never the step's own. */
type QuoteColumns = Partial<Pick<typeof configuration.$inferInsert,
  "b1DocEntry" | "b1Company" | "quotedAt" | "selection" | "quotedValue" | "quotedCost">>;

/**
 * A SAP or Beas document took a configuration to a fixed step (rule 1) — the quotation (createQuote),
 * an order, a work order, a delivery, an invoice, a reclamation off its own lines (advanceSapSteps).
 * From any custom step (an order on a reopened or Lost configuration still makes it Ordered: the document
 * exists), from a fixed step only forward — a jump is one move — and `reclamation` in and out as an
 * overlay: `{ dropTo }` leaves it for the furthest other step once no reclamation is open. A step the
 * pipeline lacks, or the workspace cannot reach, writes nothing (the timeline still shows the document).
 * `userId`: whoever made the document through Confire; null when a SAP read found it. Answers whether
 * it moved.
 */
export async function enterFixed(
  tenantId: string, configId: string, key: FixedStepKey | { dropTo: FixedStepKey },
  doc: SapStepPayload | QuotedPayload, userId: string | null, set: QuoteColumns = {},
): Promise<boolean> {
  const r = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(configuration)
      .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).for("update");
    if (!row) return null;
    const p = await pipelineOf(tx, tenantId, row.pipelineId);
    const to = fixedTarget(p.at(row.step), row.step, key);
    if (!to) return null;
    const portal = row.portalCardCode !== null;
    const actor = { userId, side: "internal" as const };
    // Entering `quoted` closes a round: the quote's own inputs are frozen in its payload, and what staff
    // changed since the client's last hand-over is the revision.
    const revisedId = to === "quoted" && portal ? await revise(tx, tenantId, row, actor) : null;
    const now = new Date();
    await tx.update(configuration).set({
      step: to, stepAt: now, clientPrivate: false, updatedAt: now,
      // A (re-)quote starts the journey past Quoted over: the next SAP read takes it on from the quotation
      // now linked, which may be a new one.
      // Dropping back keeps the later date, so the 12-month walk window still covers a closed reclamation.
      sapStepAt: to === "quoted" ? null
        : "docDate" in doc ? (typeof key === "object" && row.sapStepAt && row.sapStepAt > doc.docDate ? row.sapStepAt : doc.docDate)
        : row.sapStepAt,
      ...set,
    }).where(eq(configuration.id, row.id));
    const eventId = await append(tx, {
      tenantId, configId: row.id, kind: "moved", actor,
      // A quotation freezes the inputs its lines were built from (createQuote passes them), else the row's.
      payload: { to, from: row.step, by: to === "quoted" ? "staff" : "sap",
        ...(to === "quoted" ? { inputs: inputsOf(row) } : {}), ...doc } as ProjectEventPayload,
    });
    return { eventId, revisedId };
  });
  if (r) notifyInBackground(tenantId, r.eventId, r.revisedId);
  return r !== null;
}

/**
 * Rule 4, for every handler that writes a configuration's inputs — configs.update/calculate/select/remove
 * and their portal counterparts: its step is custom, editable, before the first fixed step, and the
 * actor's turn. Answers the step it checked, which the input UPDATE repeats in its WHERE (`stepIs`).
 */
export async function assertWritable(tenantId: string, configId: string, actor: Actor, q: DbOrTx = db):
  Promise<{ step: string; portal: boolean }> {
  const [row] = await q.select({
    id: configuration.id, step: configuration.step, pipelineId: configuration.pipelineId,
    portalCardCode: configuration.portalCardCode, clientPrivate: configuration.clientPrivate,
  }).from(configuration).where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).limit(1);
  const c = fenced(row, actor);
  const portal = c.portalCardCode !== null;
  const p = await pipelineOf(q, tenantId, c.pipelineId);
  const steps = p.at(c.step);
  const state: ConfigState = { step: c.step, portal, clientPrivate: c.clientPrivate, entered: null };
  if (canEdit(steps, state, turnOf(actor))) return { step: c.step, portal };
  // (an external actor never gets here on a non-portal row: `fenced` refused it)
  if (!portal) throw new ORPCError("CONFLICT", { message: t("CONFIG_QUOTED_LOCKED") });
  const cur = stepInfo(steps, c.step, portal);
  throw new ORPCError("CONFLICT", {
    message: actor.side === "external" ? t("PROJECT_LOCKED", stepWord(p.all, c.step))
      : cur && !cur.fixed && !cur.editable && cur.turn === "staff" ? t("REQUEST_ACCEPT_FIRST")
      : t("REQUEST_LOCKED", stepWord(p.all, c.step)),
  });
}

/** The default pipeline of an origin, or the one staff picked (a configuration pipeline of this tenant). */
async function pipelineFor(q: DbOrTx, tenantId: string, origin: "portal" | "internal", pipelineId?: string, reseeded = false):
  Promise<{ id: string; steps: PipelineStep[] }> {
  const [p] = await q.select({ id: pipeline.id, steps: pipeline.steps }).from(pipeline).where(and(
    eq(pipeline.tenantId, tenantId), eq(pipeline.kind, "config"),
    pipelineId ? eq(pipeline.id, pipelineId) : eq(pipeline.defaultFor, origin),
  )).limit(1).for("share");
  if (!p && !pipelineId && !reseeded) {
    await seedPipelines(tenantId, q);
    return pipelineFor(q, tenantId, origin, undefined, true);
  }
  if (!p) throw new ORPCError(pipelineId ? "NOT_FOUND" : "PRECONDITION_FAILED", { message: t("PIPELINE_NO_DEFAULT") });
  return p;
}

/**
 * A new configuration at its pipeline's first step, and its `created` event, in one transaction: the
 * portal's new request (the portal default, the client's private draft), staff's New configuration (a
 * pipeline and a project they may pick), the assistant and MCP (the internal default). `values` are the
 * rest of the row (a duplicate's inputs).
 */
export async function createConfiguration(tenantId: string, actor: Actor, input: {
  modelId: string; name: string; batches: number[]; customer?: ProjectCustomer | null;
  pipelineId?: string; projectId?: string | null;
  values?: Partial<Pick<typeof configuration.$inferInsert, "entries" | "margin" | "tables" | "sources">>;
}, via?: "assistant" | "mcp"): Promise<{ id: string }> {
  const external = actor.side === "external";
  if (external && (input.pipelineId || input.projectId)) throw new ORPCError("FORBIDDEN");
  return db.transaction(async (tx) => {
    const p = await pipelineFor(tx, tenantId, external ? "portal" : "internal", input.pipelineId);
    if (input.projectId) await assertFilable(tx, tenantId, input.projectId, [input.customer?.cardCode ?? null]);
    const [ins] = await tx.insert(configuration).values({
      tenantId, modelId: input.modelId, name: input.name, customer: input.customer ?? null, batches: input.batches,
      pipelineId: p.id, step: p.steps[0]!.key, clientPrivate: external,
      portalCardCode: external ? actor.cardCode! : null, projectId: input.projectId ?? null,
      createdBy: actor.userId, ...input.values,
    }).returning({ id: configuration.id });
    await recordCreated(tx, tenantId, ins!.id, actor, via ? { via } : undefined);
    return { id: ins!.id };
  });
}

/** A comment, both ways (§8). A client's is always external; staff choose. */
export async function addComment(tenantId: string, configId: string, actor: Actor, note: string, internalOnly: boolean) {
  await fencedRow(db, tenantId, configId, actor);
  const id = await append(db, {
    tenantId, configId, kind: "comment", actor, note,
    visibility: actor.side === "internal" && internalOnly ? "internal" : "external",
  });
  notifyInBackground(tenantId, id);
  return id;
}

/** A file on the timeline (D14), in any step a comment may be posted in — staff may keep it internal,
 *  as a note. The file and its event are one transaction; nothing deletes either. */
export async function addFile(
  tenantId: string, configId: string, actor: Actor,
  file: { name: string; mime: string; data: Buffer }, internalOnly: boolean,
): Promise<{ id: string; eventId: string }> {
  const visibility = actor.side === "internal" && internalOnly ? "internal" : "external";
  return withFile(tenantId, configId, actor, file, visibility, async (tx, fileId) => {
    await fencedRow(tx, tenantId, configId, actor);
    return append(tx, { tenantId, configId, kind: "file", actor, visibility, payload: { fileId, name: file.name, size: file.data.length } });
  });
}

/** A file and the event that carries it (`event`, given the file's id), in one transaction — then the
 *  event's notification. */
async function withFile(
  tenantId: string, configId: string, actor: Actor, file: { name: string; mime: string; data: Buffer },
  visibility: "internal" | "external", event: (tx: Tx, fileId: string) => Promise<string>,
): Promise<{ id: string; eventId: string }> {
  const id = crypto.randomUUID();
  const eventId = await db.transaction(async (tx) => {
    const eventId = await event(tx, id);
    await tx.insert(configurationFile).values({
      id, tenantId, configurationId: configId, eventId, name: file.name, mime: file.mime, size: file.data.length, data: file.data,
      uploadedBy: actor.userId, visibility,
    });
    return eventId;
  });
  notifyInBackground(tenantId, eventId);
  return { id, eventId };
}

/** A sales document sent from Confire (document-mail spec §5.5 step 3): the PDF as sent, as a file of the
 *  configuration's, and its `document_sent` event, in one transaction — then the event's notification.
 *  Written after the send, so it never claims a mail that did not leave. Any step. Staff only. */
export async function addDocumentSent(
  tenantId: string, configId: string, actor: Actor,
  file: { name: string; data: Buffer }, sent: Omit<DocumentSentPayload, "fileId">,
): Promise<string> {
  if (actor.side !== "internal") throw new ORPCError("FORBIDDEN");
  const r = await withFile(tenantId, configId, actor, { ...file, mime: "application/pdf" }, "external",
    (tx, fileId) => append(tx, { tenantId, configId, kind: "document_sent", actor, payload: { ...sent, fileId } }));
  return r.eventId;
}

/** A configuration's file as the actor may download it, or NOT_FOUND: the configuration fenced as for
 *  any read, and the portal sees `external` files only — the same fence as the timeline. */
export async function configurationFileFor(tenantId: string, fileId: string, actor: Actor) {
  const [f] = await db.select().from(configurationFile)
    .where(and(eq(configurationFile.id, fileId), eq(configurationFile.tenantId, tenantId))).limit(1);
  if (!f?.configurationId || (actor.side === "external" && f.visibility !== "external")) throw new ORPCError("NOT_FOUND");
  await fencedRow(db, tenantId, f.configurationId, actor);
  return f;
}

/** Hand a client's request to a colleague (spec 2026-10-22-notifications-design.md §6). `assigned` is an
 *  event like the rest, so this module stays its only writer: the row locked, the assignee and an internal
 *  `assigned` event in one transaction, the new assignee told after commit. Any step the actor may see — a
 *  private draft is not one. Assigning the current assignee writes nothing. */
export async function assign(tenantId: string, configId: string, actor: Actor, assigneeId: string) {
  if (actor.side !== "internal") throw new ORPCError("FORBIDDEN");
  const r = await db.transaction(async (tx) => {
    const [locked] = await tx.select({
      portalCardCode: configuration.portalCardCode, clientPrivate: configuration.clientPrivate, assigneeId: configuration.assigneeId,
    }).from(configuration)
      .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId)))
      .for("update");
    const row = fenced(locked, actor);
    if (row.portalCardCode === null) throw new ORPCError("BAD_REQUEST", { message: t("ASSIGN_ONLY_REQUESTS") });
    const [target] = await staffOf(tenantId, eq(member.userId, assigneeId));
    if (!target) throw new ORPCError("BAD_REQUEST", { message: t("ASSIGN_ONLY_STAFF") });
    if (row.assigneeId === assigneeId) return { eventId: null, name: target.name };
    await tx.update(configuration).set({ assigneeId, updatedAt: new Date() }).where(eq(configuration.id, configId));
    const eventId = await append(tx, {
      tenantId, configId, kind: "assigned", actor, visibility: "internal",
      payload: { assigneeId, assigneeName: target.name },
    });
    return { eventId, name: target.name };
  });
  if (r.eventId) notifyInBackground(tenantId, r.eventId);
  return { assigneeId, assigneeName: r.name };
}
