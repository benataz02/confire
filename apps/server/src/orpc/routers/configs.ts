import { ORPCError } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, configModel, configuration, configurationEvent, portalCompany, project, user, canEdit, canQuote, journeyOf, movesFor } from "@confire/db";
import { EntriesZ, historyFields, historyKey, referencedTables, syncTables, type Entries, type Val } from "@confire/config-engine";
import { userProcedure } from "../base.ts";
import { tenantCompany, tenantConnector } from "../../b1.ts";
import { ensureUdfs } from "../../agent-pairing.ts";
import { queryRowOf } from "../../lookups.ts";
import { ensureFresh, rowCache, syncNow } from "../../masterdata-sync.ts";
import { priceListOf, syncPriceList } from "../../price-list.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../../list-sql.ts";
import { scoreRows } from "../../similarity.ts";
import { copyName } from "../../copy-name.ts";
import {
  calculateProject, keepsCandidates, liveEngine, loadModel, masterdataRows, QueryPageZ, queryTablePage,
} from "../../config-project.ts";
import { PatchZ, SourcesZ, defaultQuantities, patchColumns, patchProblems, touchesEngine, writtenOf } from "../../config-patch.ts";
import { configView } from "../../config-view.ts";
import { applySelection, createQuote, quoteDraft, validateSelectionPairs } from "../../config-quote.ts";
import { assertWritable, createConfiguration, move, pickedSql, pipelineOf, stateOf, staffVisible, stepIs, type Actor } from "../../lifecycle.ts";
import { stepFields, stepsAt, stepViewOf, tenantPipelines } from "../../pipeline-sql.ts";
import { t } from "../../i18n/index.ts";
import { advanceSapSteps, projectProgress } from "../../config-timeline.ts";
// The configuration process API: any member drives a configuration along its pipeline, and staff work a
// client's request here once it is submitted (spec §10; pipelines spec 2026-11-23 §5.4). The engine itself lives in
// config-project.ts, shared with the portal process.
// Trust model: the server is the one source of every figure. The page sends what the user changed
// and draws the view it gets back (config-view.ts); the engine runs in the browser only in the model
// builder's preview of an unsaved model.
//
// The process, as a client (the page, or an MCP client) walks it: create → get → calculate until
// `missing` is empty → select → quoteDraft → createQuote. Alongside: queryPage to search a value
// help's options, similar for history, update to switch the model.

/** A configuration staff can see: this tenant's, and never a client's private draft. */
const visible = (tenantId: string, id: string) =>
  and(eq(configuration.id, id), eq(configuration.tenantId, tenantId), staffVisible);
const staff = (userId: string): Actor => ({ userId, side: "internal" });

// Similarity help: rank cached historic rows against the live (unsaved) entries. `values` are
// the row's mapped param values, coerced to each param's type — what the Copy button applies.
export async function searchSimilarRows(tenantId: string, configId: string, entries: Entries, items?: Entries[]) {
  const [project] = await db
    .select({ modelId: configuration.modelId })
    .from(configuration)
    .where(visible(tenantId, configId))
    .limit(1);
  if (!project) throw new ORPCError("NOT_FOUND");
  const model = await loadModel(tenantId, project.modelId);
  const h = model.definition.history;
  if (!h?.mappings.length || !h.table) return { results: [] };
  // The history query is an ordinary masterdata query now, cached by the same sync as every other
  // one — there is no config_history table and no second sync path behind this any more.
  const md = await masterdataRows(tenantId);
  const source = queryRowOf(md, h.table);
  if (!source) return { results: [] };
  ensureFresh(tenantId, [source]);
  // ponytail: the whole history table per call; cache it keyed by source.changedAt if it profiles slow.
  const rows = (await rowCache(tenantId)("masterdata", source.id)) as Record<string, Val>[];
  const fields = historyFields(model.definition);
  const coerce = (key: string, v: Val): Val =>
    v === null ? null
    : fields.get(key)?.type === "number" ? (Number.isFinite(Number(v)) ? Number(v) : null)
    : fields.get(key)?.type === "boolean" ? (typeof v === "boolean" ? v : String(v).toLowerCase() === "true")
    : String(v);
  return {
    // One probe per items-grid row, each the parameters plus that row's cells.
    results: scoreRows(h, items?.length ? items.map((r) => ({ ...entries, ...r })) : [entries], rows).map((s) => ({
      score: s.score,
      item: items?.length ? s.probe : null,
      matches: s.matches,
      display: Object.fromEntries(h.display.map((c) => [c, s.row[c] ?? null])),
      values: Object.fromEntries(h.mappings.map((m) => [historyKey(m), coerce(historyKey(m), s.row[m.column] ?? null)])),
    })),
  };
}

const SelectionZ = z.object({
  candidateIdx: z.number().int().min(0).describe("Index into the view's candidates.rows"),
  batchQty: z.number().int().min(1).describe("One of the configuration's batch quantities"),
});

/** `customer` is jsonb; the list reads the name out of it so a saved view can sort and filter on
 *  Customer like any other column. It used to be flattened in the browser, which only worked while
 *  the page held every row. */
const CUSTOMER_NAME = sql<string>`${configuration.customer}->>'cardName'`;
const CARD_CODE = sql<string>`${configuration.customer}->>'cardCode'`;
/** The current quotation's DocEntry, only in the company it lives in (`quotationIn`): elsewhere it means nothing. */
const quoteEntry = (company: string | null) =>
  sql<number | null>`case when ${configuration.b1Company} = ${company} then ${configuration.b1DocEntry} end`;
/** The configuration's last SAP document in the connected company, as the `moved` event that read it: a
 *  fixed step's past `quoted` (each keeps its document, with its company), else the current quotation's
 *  latest entering of `quoted` that read a DocNum — those payloads carry no entity, so the default in
 *  front is theirs. A Beas document (Workorder, Reclamation) is no SAP page to open, so it is skipped. */
const lastDoc = (company: string | null) => sql`(
  select '{"entity":"Quotations"}'::jsonb || e.payload from ${configurationEvent} e
  where e.configuration_id = ${configuration.id} and e.kind = 'moved' and e.payload->>'docNum' is not null
    and case when e.payload ? 'entity'
      then e.payload->>'entity' in ('Orders', 'DeliveryNotes', 'Invoices') and e.payload->>'company' = ${company}
      else e.payload->>'to' = 'quoted' and (e.payload->>'docEntry')::int = ${quoteEntry(company)} end
  order by e.at desc limit 1)`;
const docNum = (company: string | null) => sql<number | null>`(${lastDoc(company)}->>'docNum')::int`;
const docEntry = (company: string | null) => sql<number | null>`(${lastDoc(company)}->>'docEntry')::int`;
const docEntity = (company: string | null) => sql<string | null>`${lastDoc(company)}->>'entity'`;

/** Whether the candidates are picked: picks stored, or a lone candidate — nothing to choose, the quote
 *  takes it at every batch (config-quote.ts' effectiveSelection). */
/** The quoted value, for the list's Value column. */
const VALUE = sql<number | null>`${configuration.quotedValue}::float8`;

const PICKED = pickedSql;

/** Filterable/sortable columns of the configurations list. `mine` is per caller, and the step's
 *  pseudo-fields per tenant (its pipelines), so the fields are too. */
const configFields = (userId: string, company: string | null, steps: ReturnType<typeof stepFields>): SqlFields => ({
  name: { col: configuration.name, kind: "string" },
  modelName: { col: configModel.name, kind: "string" },
  cardCode: { col: CARD_CODE, kind: "string" },
  customerName: { col: CUSTOMER_NAME, kind: "string" },
  projectName: { col: project.name, kind: "string" },
  docNum: { col: docNum(company), kind: "number" },
  ...steps,
  picked: { col: PICKED, kind: "enum" },
  mine: { col: sql<string>`case when ${configuration.createdBy} = ${userId} then 'yes' else 'no' end`, kind: "enum" },
  updatedAt: { col: configuration.updatedAt, kind: "date" },
});

/** The company and assignee of a client's request; null for an internal configuration. */
async function requestOf(tenantId: string, p: { portalCardCode: string | null; assigneeId: string | null }) {
  if (p.portalCardCode === null) return null;
  const [company] = await db.select({ cardCode: portalCompany.cardCode, cardName: portalCompany.cardName })
    .from(portalCompany)
    .where(and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, p.portalCardCode))).limit(1);
  const [assignee] = p.assigneeId
    ? await db.select({ name: user.name }).from(user).where(eq(user.id, p.assigneeId)).limit(1)
    : [];
  return { cardCode: company?.cardCode ?? "", cardName: company?.cardName ?? "", assigneeName: assignee?.name ?? null };
}

/** What every edit answers: the view, plus the SAP company the agent serves now — the page links
 *  the quotation only when it is the project's b1Company (a DocEntry means nothing in another).
 *  Deliberately no model: it is a large jsonb document an edit cannot change, so the client keeps
 *  the one `get` gave it and merges this over it. */
async function viewOf(tenantId: string, id: string) {
  const { live, view } = await configView(tenantId, visible(tenantId, id)!);
  return { ...view, sapCompany: await tenantCompany(tenantId), live };
}

/** viewOf plus what only a page load, a model switch or a move can change: the model, the option tables
 *  it names (value-help seeds, table-cell options; already resolved for this read), its pipeline with the
 *  caller's moves and rights (the pure rules, so the page offers only what the server takes), where it
 *  stands on the progress bar (journeyOf), its project, and for a client's request the company and the
 *  assignee's name. */
async function fullView(tenantId: string, id: string) {
  const { live, ...view } = await viewOf(tenantId, id);
  const m = live.model;
  const named = referencedTables(m.definition);
  const tables = Object.fromEntries(Object.entries(live.lookups.tables).filter(([k]) => named.has(k)));
  const row = live.row;
  const p = await pipelineOf(db, tenantId, row.pipelineId);
  const steps = p.at(row.step);
  const state = await stateOf(db, row);
  const [folder] = row.projectId
    ? await db.select({ id: project.id, name: project.name }).from(project).where(eq(project.id, row.projectId)).limit(1) : [];
  return {
    ...view, model: { id: m.id, name: m.name, definition: m.definition }, tables,
    pipeline: { id: p.id, name: p.name, steps: steps },
    stepView: stepViewOf([p], { ...row, portal: state.portal }),
    moves: movesFor(steps, state, "staff"),
    canEdit: canEdit(steps, state, "staff"), canQuote: canQuote(steps, state),
    journey: journeyOf(steps, state),
    folder: folder ?? null,
    request: await requestOf(tenantId, row),
  };
}

/** What a partial answer is: the view without `live` (server-side only). */
const partial = async (tenantId: string, id: string) => {
  const { live: _live, ...view } = await viewOf(tenantId, id);
  return view;
};

/** The quote writes Confire's UDFs (U_CF_Key, U_CF_Config): make them here too, not only on the agent's
 *  status poll — a company nobody opened Settings for since an UDF was added would refuse the post.
 *  Once per company per process (memoised); a failure is ensureUdfs' own log, and the quote's own
 *  pre-check then names what is missing. */
const withUdfs = async (tenantId: string) => {
  await ensureUdfs(tenantId, await tenantConnector(tenantId)).catch(() => {});
};

/** The configurations one quotation carries. ponytail: 20, the list's selection; raise with the page. */
const ProjectIdsZ = z.array(z.uuid()).min(1).max(20).describe("The configurations to quote, one customer's; one for a single configuration");

export const Customer = z.object({ cardCode: z.string().min(1), cardName: z.string() });

/** A new configuration of a model at its pipeline's first step (lifecycle.ts createConfiguration). Staff
 *  may pick the pipeline (the internal default otherwise) and a project to file it in; the assistant's
 *  start passes `via` so the timeline says who made it. */
export async function createProject(
  tenantId: string, userId: string,
  input: { modelId: string; name: string; customer?: z.infer<typeof Customer> | null; pipelineId?: string; projectId?: string | null },
  via?: "assistant" | "mcp",
) {
  const model = await loadModel(tenantId, input.modelId);
  return createConfiguration(tenantId, staff(userId), { ...input, modelId: model.id, batches: model.definition.batchDefaults }, via);
}

export const configsRouter = {
  // Members can list models (id + name only) to start a configuration; editing stays admin-only.
  models: userProcedure
    .meta(openapi({ summary: "List the models", description: "Every model a configuration can be started from: id, name, and the author's description of what it configures." }))
    .handler(({ context }) =>
    db
      .select({ id: configModel.id, name: configModel.name, description: sql<string | null>`${configModel.definition}->>'description'` })
      .from(configModel)
      .where(eq(configModel.tenantId, context.tenantId))
      .orderBy(configModel.name),
  ),

  /** One page of the configurations list for a saved view. Same wire shape as entities.rows, so
   *  ListReport pages a Postgres list exactly the way it pages a B1 entity set. `customerName` is
   *  flattened out of the `customer` jsonb here rather than in the browser: it has to be sortable
   *  and filterable server-side now that the page only ever holds one page. */
  rows: userProcedure
    .meta(openapi({
      summary: "List the configurations",
      description: "One page of the workspace's own configurations (clients' requests are `requests.rows`). Fields: name, modelName, cardCode, customerName, projectName (its folder), docNum (the last SAP document's DocNum: the latest order, delivery or invoice off its lines, else the current quotation; docEntity and docEntry open it), pipeline (its id), step (the step's key: draft, quoted, ordered… or a custom step's), outcome (open, won, lost), turn (staff, client), stalled (yes when in its step longer than the step allows), inStep (days in the step), first (yes on its pipeline's first step), ours (yes when it is staff's move on a custom step), value (the quoted value), picked (yes when its candidates are picked, or there is only one), mine (yes when the caller started it), updatedAt. Filter with `query.filter` (eq, in, contains…), search with `query.search`; newest first. Answers `rows`, `total` and `nextSkip`.",
    }))
    .input(ListPageZ).handler(async ({ input, context }) => {
    const company = await tenantCompany(context.tenantId);
    const pipelines = await tenantPipelines(context.tenantId);
    const steps = stepFields(pipelines);
    const fields = configFields(context.userId, company, steps);
    const { where, orderBy } = compileQuery({ ...fields, value: { col: VALUE, kind: "number" } }, input.query);
    const raw = await db
      .select({
        id: configuration.id, name: configuration.name, pipelineId: configuration.pipelineId, step: configuration.step,
        stepAt: configuration.stepAt, inStep: steps.inStep.col, projectId: configuration.projectId, projectName: project.name,
        cardCode: CARD_CODE, customerName: CUSTOMER_NAME, modelName: configModel.name, updatedAt: configuration.updatedAt, picked: PICKED,
        value: VALUE, docEntity: docEntity(company), docEntry: docEntry(company), docNum: docNum(company),
        _total: TOTAL,
      })
      .from(configuration)
      .innerJoin(configModel, eq(configModel.id, configuration.modelId))
      .leftJoin(project, eq(project.id, configuration.projectId))
      .where(and(eq(configuration.tenantId, context.tenantId), isNull(configuration.portalCardCode), where))
      // Newest first is the list's identity, not a default sort the user can lose; a saved view's
      // orderby goes in front of it. `id` last: OFFSET paging over a non-unique sort silently
      // duplicates and skips rows between pages, so the order has to be total.
      .orderBy(...orderBy, desc(configuration.updatedAt), configuration.id)
      .limit(input.top)
      .offset(input.skip ?? 0);
    const page = listPage(raw, input.top, input.skip);
    return { ...page, rows: page.rows.map((r) => ({
      ...r, portal: false, stepView: stepViewOf(pipelines, { ...r, portal: false }),
      // Copy to → Quotation's rule, before the click (the server checks again).
      quotable: canQuote(stepsAt(pipelines, r.pipelineId, r.step), { step: r.step, portal: false, clientPrivate: false, entered: null }),
    })) };
  }),

  get: userProcedure
    .meta(openapi({
      summary: "Read a configuration",
      description: "The configuration as the process page shows it: its fields, the model, the form state of every parameter (value, options, visibility, requiredness, price badge), the option tables the model names (`tables`: the first rows of each, for drawing value helps and table cells), what is still `missing`, the candidates with their prices per batch quantity, the cost breakdown per batch quantity, and the messages (`issues`). A stale calculation is brought up to date first. Fill what `missing` lists with `configs.calculate`.",
    }))
    .input(z.object({ id: z.uuid().describe("The configuration's id") }))
    .handler(({ input, context }) => fullView(context.tenantId, input.id)),

  create: userProcedure
    .meta(openapi({
      summary: "Start a configuration",
      description: "Create a configuration of a model (see `configs.models`), named, optionally for a customer. Answers its id; read it with `configs.get`.",
    }))
    // The new page collects these before insert. Name is required so a cancelled /configs/new
    // never leaves an unnamed row; customer can wait for the process page (needs a live B1).
    .input(z.object({
      modelId: z.uuid().describe("The model to configure"),
      name: z.string().trim().min(1).describe("The configuration's name"),
      customer: Customer.nullable().optional().describe("The SAP business partner the quotation will go to"),
      pipelineId: z.uuid().optional().describe("The pipeline it moves on (`pipelines.list`); absent = the workspace's default for its own configurations"),
      projectId: z.uuid().nullable().optional().describe("The project (folder) to file it in"),
    }))
    .handler(({ input, context }) => createProject(context.tenantId, context.userId, input, context.mcpUserId ? "mcp" : undefined)),

  // Copy the inputs, then recalculate so the copy opens against what the cache says now. Deliberately
  // no assertWritable: duplicating a *quoted* configuration is the point — the source stays
  // locked and the copy is a fresh draft. Everything not named below takes its column default,
  // which is what clears candidates/calculatedAt/quoted*/b1DocEntry. b1DocEntry especially:
  // it is the quote idempotency record, so a copy inheriting it would refuse to post.
  // A client's request duplicates into an internal configuration: the copy is the staff's own.
  duplicate: userProcedure
    .meta(openapi({ summary: "Duplicate a configuration", description: "Copy a configuration's inputs into a new draft, quoted ones included, and calculate it. Answers the copy's id." }))
    .input(z.object({ id: z.uuid().describe("The configuration to copy") })).handler(async ({ input, context }) => {
    const [row] = await db
      .select()
      .from(configuration)
      .where(visible(context.tenantId, input.id));
    if (!row) throw new ORPCError("NOT_FOUND");
    const taken = await db
      .select({ name: configuration.name })
      .from(configuration)
      .where(eq(configuration.tenantId, context.tenantId));
    // The internal default's first step, unfiled: a copy is a fresh start, a request's copy staff's own.
    const { id } = await createConfiguration(context.tenantId, staff(context.userId), {
      modelId: row.modelId,
      // A configuration may predate required names, so a copy of a not-yet-named one would be called
      // " (copy)" without the fallback.
      name: copyName(row.name.trim() || "Configuration", taken.map((t) => t.name)),
      customer: row.customer, batches: row.batches,
      values: { entries: row.entries, margin: row.margin, tables: row.tables, sources: row.sources },
    });
    // A calculation that cannot complete is state now, not an error: the copy stays, as a draft
    // whose page says why.
    await calculateProject(context.tenantId, id);
    return { id };
  }),

  // The model switch, and nothing else: it wipes every input, so it stays a separate, deliberate
  // act. Every field the user fills is configs.calculate.
  update: userProcedure
    .meta(openapi({
      summary: "Switch a configuration's model",
      description: "Point a configuration at another model. Every parameter value, batch quantity and table row starts over (a key only means something inside its own model); re-sending the current model changes nothing. Refused on a client's request, whose model was the client's pick. Answers what `configs.get` answers.",
    }))
    .input(z.object({ id: z.uuid().describe("The configuration's id"), modelId: z.uuid().describe("The model to switch to") }))
    .handler(async ({ input, context }) => {
      const p = await assertWritable(context.tenantId, input.id, staff(context.userId));
      if (p.portal) throw new ORPCError("BAD_REQUEST", { message: t("REQUEST_MODEL_IS_CLIENTS") });
      const [cur] = await db
        .select({ modelId: configuration.modelId })
        .from(configuration)
        .where(and(eq(configuration.id, input.id), eq(configuration.tenantId, context.tenantId)))
        .limit(1);
      if (!cur) throw new ORPCError("NOT_FOUND");
      // loadModel also proves the model is this tenant's.
      if (cur.modelId !== input.modelId) {
        const model = await loadModel(context.tenantId, input.modelId);
        const updated = await db
          .update(configuration)
          .set({
            modelId: model.id, entries: {}, batches: model.definition.batchDefaults, tables: {}, sources: {},
            // Candidates go with the inputs that produced them, or the page renders the old
            // model's assignments against the new definition.
            candidates: [], selection: null, calculatedAt: null, updatedAt: new Date(),
          })
          .where(and(eq(configuration.id, input.id), eq(configuration.tenantId, context.tenantId), stepIs(p.step)))
          .returning({ id: configuration.id });
        if (!updated.length) throw new ORPCError("CONFLICT", { message: t("CONFIG_CHANGED_RELOAD") });
      }
      return fullView(context.tenantId, input.id);
    }),

  /** Move a configuration — or a client's request — to a custom step of its pipeline (rule 2): accept,
   *  send back, decline, reopen a quoted one (the next quote then updates its SAP quotation in place),
   *  mark it lost or won. `configs.get` answers which moves are allowed. */
  move: userProcedure
    .meta(openapi({
      summary: "Move a configuration to another step",
      description: "Move a configuration or a client's request to another custom step of its pipeline: forward or back, from any custom step or from `quoted` (which reopens it: its next quote updates the open SAP quotation). Steps tied to SAP documents are never moved by hand. `configs.get` lists the allowed `moves`. A note is shown to the client on its request.",
    }))
    .input(z.object({ id: z.uuid(), to: z.string().min(1).describe("The step's key"), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const r = await move(context.tenantId, input.id, input.to, staff(context.userId), { note: input.note });
      return { step: r.to };
    }),

  /** How far SAP has taken this configuration (advanceSapSteps, for one): the page refetches `get` when
   *  its step moved. */
  progress: userProcedure.input(z.object({ id: z.uuid() })).handler(({ input, context }) =>
    projectProgress(context.tenantId, input.id, staff(context.userId))),

  /** The same for the board's cards, in one walk: any configuration staff see, internal or a request.
   *  ponytail: 500, the board's cap. */
  progressMany: userProcedure.input(z.object({ ids: z.array(z.uuid()).min(1).max(500) })).handler(async ({ input, context }) =>
    // A read only finds SAP's documents: the viewer is never their actor (nor so left out of their notices).
    ({ changed: await advanceSapSteps(context.tenantId, and(inArray(configuration.id, input.ids), staffVisible)) > 0 })),

  // One delete path: the object page passes its single id in the same array the list report's
  // bulk action passes. One statement either way, so a partial delete is not a state that exists.
  // Past an editable step is the same lock as update/calculate/select (the SAP document stays the system of
  // record). Checked up front so a mixed list selection is all-or-nothing, like models.remove —
  // not assertWritable per id, which would NOT_FOUND a stale row the current delete ignores.
  // A client's request is declined, never deleted by staff: it is the client's record too.
  remove: userProcedure
    .meta(openapi({ summary: "Delete configurations", description: "Delete drafts. Refused for a quoted configuration and for a client's request (decline it instead), all or nothing." }))
    .input(z.object({ ids: z.array(z.uuid()).min(1).describe("The configurations to delete") })).handler(async ({ input, context }) => {
    const rows = await db
      .select({
        step: configuration.step, pipelineId: configuration.pipelineId, portal: configuration.portalCardCode,
        b1DocEntry: configuration.b1DocEntry,
      })
      .from(configuration)
      .where(and(inArray(configuration.id, input.ids), eq(configuration.tenantId, context.tenantId)));
    const pipelines = await tenantPipelines(context.tenantId);
    // A reopened configuration still has its quotation in SAP: deleting it would orphan that document.
    const locked = rows.find((r) => r.portal !== null || r.b1DocEntry !== null
      || !canEdit(stepsAt(pipelines, r.pipelineId, r.step), { step: r.step, portal: false, clientPrivate: false, entered: null }, "staff"));
    if (locked)
      throw new ORPCError("CONFLICT", { message: t(locked.portal ? "REQUEST_DELETE_DECLINE" : "CONFIG_QUOTED_LOCKED") });
    await db.delete(configuration).where(and(inArray(configuration.id, input.ids), eq(configuration.tenantId, context.tenantId), isNull(configuration.portalCardCode)));
    return { ok: true };
  }),

  /** Refill the cache for every query table this configuration's model reads, and its price list.
   *  The toolbar button; unlike the background refresh it reports failure, because a user asked. */
  sync: userProcedure
    .meta(openapi({ summary: "Refresh a configuration's data from SAP", description: "Refill the cache of every SAP query table this configuration's model reads, and its price list, one after another. Answers how many tables and rows; read the configuration again for the new prices." }))
    .input(z.object({ id: z.uuid().describe("The configuration's id") }))
    .handler(async ({ input, context }) => {
      const [project] = await db
        .select({ modelId: configuration.modelId })
        .from(configuration)
        .where(visible(context.tenantId, input.id))
        .limit(1);
      if (!project) throw new ORPCError("NOT_FOUND");
      const model = await loadModel(context.tenantId, project.modelId);
      const named = syncTables(model.definition);
      const due = (await masterdataRows(context.tenantId)).filter((r) => r.kind === "query" && !!r.query && named.has(r.name));
      // Sequential on purpose: each one walks every page of a B1 read, and firing them together
      // would point N concurrent multi-page walks at one customer's Service Layer.
      let count = 0;
      for (const md of due) count += (await syncNow(context.tenantId, md as never)).count;
      const list = priceListOf(model.definition);
      if (list) count += (await syncPriceList(context.tenantId, list)).rows;
      return { tables: due.length + (list ? 1 : 0), count };
    }),

  // Value help paging for a query-backed parameter (see queryTablePage).
  queryPage: userProcedure
    .meta(openapi({
      summary: "Search a field's options",
      description: "One page of a query table a model names, for a field whose options come from SAP: search it (`search` over `searchCols`), page it (`cursor` is the next row offset, `nextSkip` in the answer), or look one key up exactly (`match`).",
    }))
    .input(QueryPageZ).handler(async ({ input, context }) => {
    await loadModel(context.tenantId, input.modelId); // the model must exist and be this tenant's
    return queryTablePage(context.tenantId, input);
  }),

  // Similarity help: rank cached historic rows against the live (unsaved) entries. `values` are
  // the row's mapped param values, coerced to each param's type — what the Copy button applies.
  similar: userProcedure
    .meta(openapi({
      summary: "Find similar past documents",
      description: "Rank the model's history rows against the given parameter values, best first. An items-grid column is keyed `<table>.<column>`; `items` holds one entry per grid row, in order, and a past row matches the parameters together with whichever grid row it fits best — its index is the result's `item`. Each result's `values` uses the same keys: a parameter's can be written back with `configs.calculate`'s `set`, a column's into grid row `item`.",
    }))
    .input(z.object({
      id: z.uuid().describe("The configuration's id"),
      entries: EntriesZ.describe("The parameter values to match, by key"),
      // Capped: every history row is scored against every grid row.
      items: z.array(EntriesZ).max(500).optional().describe("The items grid's rows, in order, each by `<table>.<column>`"),
    }))
    .handler(({ input, context }) => searchSimilarRows(context.tenantId, input.id, input.entries, input.items)),

  // One edit is one call: write what changed and answer the view it produced. The page sends a
  // commit at once (a field's change, a pick, a row), one call in flight; there is no timer.
  calculate: userProcedure
    .meta(openapi({
      summary: "Fill in a configuration",
      description: "Write what changed — the name, the customer, parameter values (`set`), cleared parameters (`unset`), the batch quantities, whole tables — and answer the configuration as `configs.get` does, without the model. A field not named is left alone, so two clients editing different fields never overwrite each other. Refused with one message naming every problem: a key that is not a parameter, a read-only parameter, a value of the wrong type, a table or column the model does not declare, or a configuration that is quoted or not in review. Candidates are calculated once `missing` is empty; a calculation that cannot complete keeps the inputs and says why in `calculation`. Call with only the id to read the current state.",
    }))
    .input(z.object({
      id: z.uuid().describe("The configuration's id"),
      name: z.string().trim().min(1).optional().describe("Rename the configuration"),
      // ponytail: shape only, no SAP existence check — the UI picks CardCode through a
      // BusinessPartners value help, so a bad code has to be hand-crafted against the API.
      // Read the BP here if a hand-crafted code starts showing up on quotations.
      customer: Customer.nullable().optional().describe("The SAP business partner the quotation goes to (CardCode and CardName); null clears it"),
      ...PatchZ,
      // Not in PatchZ: the portal takes that, and a client never sets the supplier's margin.
      margin: z.number().min(0).lt(100).nullable().optional()
        .describe("This configuration's margin, in percent of the price (price = cost / (1 - margin/100)); null = the model's"),
      sources: SourcesZ.optional()
        .describe("Where each written value came from, by field key (a parameter, a table, `batches` or `customer`): the exact text read off a file with its page, or the user's own words. Optional; the in-app assistant always sends it."),
    }))
    .handler(async ({ input, context }) => {
      const { id, name, customer, sources, margin, ...patch } = input;
      const other = customer !== undefined ? { customer } : {};
      const written = writtenOf(patch, other);
      for (const k of Object.keys(sources ?? {}))
        if (!(k in written)) throw new ORPCError("BAD_REQUEST", { message: t("SOURCES_NOT_WRITTEN", k) });
      const p = await assertWritable(context.tenantId, id, staff(context.userId));
      // The customer is the company (spec §7).
      if (p.portal && customer !== undefined)
        throw new ORPCError("BAD_REQUEST", { message: t("REQUEST_CUSTOMER_IS_CLIENTS") });
      // A folder with a customer holds only that customer's configurations (projects.ts' rule).
      // ponytail: checked before the write, not under the folder's lock — a customer set on the folder in
      //           the same instant can slip by; a lock if that is ever seen.
      if (customer?.cardCode) {
        const [f] = await db.select({ cardCode: project.cardCode }).from(configuration)
          .innerJoin(project, eq(project.id, configuration.projectId))
          .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
        if (f?.cardCode && f.cardCode !== customer.cardCode) throw new ORPCError("BAD_REQUEST", { message: t("PROJECT_OTHER_CUSTOMER") });
      }
      const engine = touchesEngine(patch) || margin !== undefined;
      // A broken rule, with nothing else missing, keeps the last calculation. The prices stay; the
      // rule is the message. Every other engine edit drops the candidates in this same write.
      let keep = false;
      if (engine) {
        const [row] = await db.select({
          modelId: configuration.modelId, name: configuration.name, customer: configuration.customer,
          batches: configuration.batches, entries: configuration.entries, tables: configuration.tables,
          margin: configuration.margin,
        }).from(configuration)
          .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
        const def = (await loadModel(context.tenantId, row!.modelId)).definition;
        const problems = patchProblems(def, patch, "internal");
        if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_ACCEPTED", problems.join("; ")) });
        defaultQuantities(def, patch);
        if (customer !== null) keep = await keepsCandidates(context.tenantId, row!, patch, { name, customer });
      }
      if (engine || name !== undefined || customer !== undefined || sources !== undefined) {
        // Inputs and candidates move in ONE statement: a reader sees the old inputs with their
        // candidates or the new inputs with none, never a mismatched pair. Name and customer feed no
        // figure, so they keep the candidates and the picks — except clearing the customer, which
        // leaves something mandatory missing, and candidates never outlive the gate. A broken rule
        // is the exception: the last calculation stays.
        const written = await db
          .update(configuration)
          .set({
            ...patchColumns(patch, sources, other),
            ...(name !== undefined ? { name } : {}),
            ...(customer !== undefined ? { customer } : {}),
            ...(margin !== undefined ? { margin } : {}),
            ...((engine || customer === null) && !keep ? { candidates: [], selection: null, calculatedAt: null } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId), stepIs(p.step)))
          .returning({ id: configuration.id });
        if (!written.length) throw new ORPCError("CONFLICT", { message: t("CONFIG_CHANGED_RELOAD") });
      }
      return partial(context.tenantId, id);
    }),

  // Store the user's candidate/batch/override picks; totals are recomputed HERE against the live
  // model and lookups — client-sent numbers are never persisted. The FOR UPDATE below is the fence.
  select: userProcedure
    .meta(openapi({
      summary: "Pick what to quote",
      description: "Store which candidates to quote at which batch quantities — each pick is one quotation line (or one per items-grid row). Indices refer to `candidates.rows` of the current calculation. Answers what `configs.calculate` answers.",
    }))
    .input(z.object({
      configId: z.uuid().describe("The configuration's id"),
      // Empty is a save too (unpicking the last cell); buildQuoteSeed is what refuses to quote it.
      selection: z.array(SelectionZ).describe("The picks, as candidate index and batch quantity"),
    }))
    .handler(async ({ input, context }) => {
      // Lookups resolve outside the transaction: they can involve a round trip to the customer's
      // agent, and holding a row lock across that is how you get a pile of stuck writers.
      const [pre] = await db
        .select({ modelId: configuration.modelId, entries: configuration.entries, tables: configuration.tables, margin: configuration.margin })
        .from(configuration)
        .where(visible(context.tenantId, input.configId))
        .limit(1);
      if (!pre) throw new ORPCError("NOT_FOUND");
      const { model, lookups } = await liveEngine(context.tenantId, pre);

      await db.transaction(async (tx) => {
        const [project] = await tx
          .select({ candidates: configuration.candidates, tables: configuration.tables })
          .from(configuration)
          .where(and(eq(configuration.id, input.configId), eq(configuration.tenantId, context.tenantId)))
          .for("update");
        if (!project) throw new ORPCError("NOT_FOUND");
        await assertWritable(context.tenantId, input.configId, staff(context.userId), tx);
        validateSelectionPairs(project.candidates, input.selection);
        // Pricing gate, result discarded: validateSelectionPairs proves the candidate/batch pairs
        // exist, but only computeOutputs proves they still price against today's cache — a price
        // line can vanish since the calculation. Let a DslError through here and it resurfaces at
        // quoteDraft, against a locked project.
        applySelection(model.definition, lookups, project.candidates, input.selection, project.tables);
        await tx
          .update(configuration)
          .set({ selection: input.selection })
          .where(and(eq(configuration.id, input.configId), eq(configuration.tenantId, context.tenantId)));
      });
      return partial(context.tenantId, input.configId);
    }),

  // What will be posted to B1, recomputed from the persisted project. The commandId comes back
  // with it and is echoed by createQuote, so the client can never widen the selection between
  // preview and post.
  quoteDraft: userProcedure
    .meta(openapi({
      summary: "Preview the quotation",
      description: "The SAP Sales Quotation the configurations' current picks would post — header and lines, recomputed on the server — with its totals and the `commandId` that `configs.createQuote` must echo. Several configurations of one customer may be merged into one quotation; each line names its configuration (U_CF_Config).",
    }))
    .input(z.object({ configIds: ProjectIdsZ }))
    .handler(async ({ input, context }) => {
      await withUdfs(context.tenantId);
      return quoteDraft(context.tenantId, input.configIds);
    }),

  createQuote: userProcedure
    .meta(openapi({
      summary: "Post the quotation to SAP",
      description: "Create the SAP Sales Quotation for the configurations' current picks — several configurations of one customer may be merged into one quotation, each line naming its configuration (U_CF_Config) — or update the open one of a reopened configuration (its own lines only). Idempotent: a retry with the same `commandId` finds the document already posted. Refused (CONFLICT, `data.reason` STATE_CHANGED) when the picks moved since `configs.quoteDraft`.",
    }))
    .input(z.object({
      configIds: ProjectIdsZ,
      commandId: z.string().length(64).describe("The commandId configs.quoteDraft answered"),
      // Header fields only, and only the ones QUOTE_HEADER names — filtered in the handler so a
      // rejection can name them. Every number on the document is recomputed server-side.
      header: z.record(z.string(), z.unknown()).optional().describe("Quotation header fields to set (dates, currency, contact…)"),
      notify: z.boolean().optional().describe("Email the quotation to the customer's SAP contact from the workspace's mailbox (Settings → Email); absent = no"),
    }))
    .handler(async ({ input, context }) => {
      await withUdfs(context.tenantId);
      return createQuote(context.tenantId, context.userId, input);
    }),
};
