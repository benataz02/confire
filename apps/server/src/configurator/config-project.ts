import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, getTableColumns, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  canEditRequest, canWrite, db, configMasterdata, configModel, configuration, request,
  type ConfigCandidate, type Configuration, type DocLine, type RequestStatus,
} from "@confire/db";
import {
  computeOutputs, DslError, LINES, ValZ, enumerate, missingInputs, propagate, syncTables,
  type Entries, type LineRow, type ModelDef, type Notice, type Propagation, type ResolvedLookups, type TableRows,
} from "@confire/config-engine";
import { engineBatches, engineRows, sameRows, seedExtras } from "@confire/db/draft-lines";
import { agentRequester, DirectTransport } from "@confire/b1";
import {
  bindEntryValues, queryPageSource, resolveLookups, toResolvedTable,
  type MasterdataRow, type RowCache,
} from "./lookups.ts";
import { ensureFresh, pageRows, rowCache } from "../masterdata/masterdata-sync.ts";
import { header } from "../sap/sap-cache.ts";
import { ensurePriceList, priceListOf, priceState, syncPriceList, type PriceState } from "./price-list.ts";
import { agentTarget, viaB1 } from "../sap/b1.ts";
import { assertRequestWritable, dbNow, lockRequest, type Actor, type DbOrTx, type Side } from "../lifecycle/lifecycle.ts";
import { touchesEngine, type InputPatch } from "./config-patch.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { stepText, t } from "../platform/i18n/index.ts";

// The configuration engine's server half: model, lookups, calculate, value-help paging. Moved out
// of the configs router (configurator/router.ts, spec §7.5) because that module imports orpc/base.ts and with it the
// internal auth.ts, which the portal process must not build. Both processes import this one.

/** Every masterdata row of a tenant, in the shape the resolvers take. `id` is in there because it
 *  is the key of its sap_cache entry, the entry's state because a view reports it, and `changedAt`
 *  and `updatedAt` because they are what makes a stored calculation stale. */
export async function masterdataRows(tenantId: string): Promise<MasterdataRow[]> {
  const h = header(tenantId, "masterdata", sql`${configMasterdata.id}::text`);
  return db
    .select({
      id: configMasterdata.id, name: configMasterdata.name, kind: configMasterdata.kind,
      columns: configMasterdata.columns, rows: configMasterdata.rows, query: configMasterdata.query,
      syncedAt: h.fetchedAt, syncError: h.error, rowCount: h.rows, changedAt: h.changedAt,
      updatedAt: configMasterdata.updatedAt,
    })
    .from(configMasterdata)
    .where(eq(configMasterdata.tenantId, tenantId));
}

export async function loadModel(tenantId: string, modelId: string) {
  const [m] = await db
    .select({
      id: configModel.id, name: configModel.name, definition: configModel.definition,
      updatedAt: configModel.updatedAt, portal: configModel.portal, portalPricing: configModel.portalPricing,
    })
    .from(configModel)
    .where(and(eq(configModel.id, modelId), eq(configModel.tenantId, tenantId)))
    .limit(1);
  if (!m) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
  return m;
}
export type LoadedModel = Awaited<ReturnType<typeof loadModel>>;

/** The model as one configuration prices it: its own margin over the model's. Both ways to a
 *  project's engine (liveEngine, liveProject) go through here, so the view, the recalculation and
 *  the quotation price alike. */
const withMargin = (model: LoadedModel, margin: number | null | undefined): LoadedModel =>
  margin == null ? model
  : { ...model, definition: { ...model.definition, pricing: { ...model.definition.pricing, margin } } };

// One entry per (tenant, model), versioned by the database: the model's updatedAt and every row it
// reads, synced or edited — the very timestamps isStale reads, so a process can never recalculate
// against rows older than the ones that made the calculation stale (staff and portal are two
// processes, and each has its own Map). A new version replaces the old entry: bounded by models.
//
// The TTL is not for correctness: it is how often a resolve re-runs ensureFresh. A miss is a
// handful of indexed SQL reads; the cache only stops every view — one per committed edit —
// re-projecting the same tables.
const CACHE_TTL_MS = 30_000;
// The *promise* is cached, not the value: concurrent cold callers then share one resolve.
const lookupCache = new Map<string, { version: string; at: number; lookups: Promise<ResolvedLookups> }>();

/** The model's canonical lookups, memoized.
 *
 *  Reads Postgres and nothing else, so unlike its predecessor it has no failure mode worth
 *  wrapping — a first sync's failure is parked on its entry, never thrown. A query table never
 *  synced is synced first; one whose first sync failed resolves empty and the form still renders.
 *
 *  Keyed by the model, versioned by the rows it reads, and nothing else. A configuration's entries
 *  stay out of the key deliberately: they are unbounded user input, and a key that grew with them would
 *  turn this Map into a leak and miss on every edit. `bindEntryValues` is the per-
 *  configuration half, and it is cheap enough not to need caching. */
function canonicalLookups(
  tenantId: string, model: LoadedModel, md: MasterdataRow[], prices: PriceState | null, cache?: RowCache,
): Promise<ResolvedLookups> {
  const key = `${tenantId}:${model.id}`;
  const named = md.filter((r) => syncTables(model.definition).has(r.name));
  // Per row, not a max: a company switch drops every entry (changedAt null), which a max could miss.
  const version = [
    model.updatedAt.getTime(), `prices:${prices?.changedAt?.getTime()}`,
    ...named.map((r) => `${r.id}:${r.changedAt?.getTime()}:${r.updatedAt?.getTime()}`),
  ].join();
  const hit = lookupCache.get(key);
  if (hit?.version === version && Date.now() - hit.at < CACHE_TTL_MS) return hit.lookups;
  // Fire the frequency-driven refresh for the tables and the price list this model reads; only a
  // table never synced is waited for (ensureFresh).
  ensurePriceList(tenantId, priceListOf(model.definition));
  const p = ensureFresh(tenantId, named).then(() => resolveLookups(model.definition, md, cache ?? rowCache(tenantId)));
  p.catch(() => lookupCache.delete(key));
  lookupCache.set(key, { version, at: Date.now(), lookups: p });
  return p;
}

/** Canonical lookups plus the rows a stored configuration depends on — the one call every read
 *  path makes. The binding is not optional: a persisted entry, or a stored grid cell, can name a
 *  row that is not on the canonical page. */
export async function cachedLookups(
  tenantId: string, model: LoadedModel,
  entries: Entries = {}, tableRows: TableRows = {}, cache?: RowCache, rows?: MasterdataRow[], prices?: PriceState | null,
): Promise<ResolvedLookups> {
  const md = rows ?? (await masterdataRows(tenantId));
  const rc = cache ?? rowCache(tenantId);
  const ps = prices === undefined ? await priceState(tenantId, priceListOf(model.definition)) : prices;
  const canonical = await canonicalLookups(tenantId, model, md, ps, rc);
  return bindEntryValues(model.definition, md, canonical, rc, entries, tableRows);
}

/** One page of a model's query table, for the value help. The caller names a table; the table is
 *  resolved from the tenant's masterdata by queryPageSource (`masterdata.queryPage` is the
 *  ad-hoc-query variant and stays admin-only, because it takes a query instead of naming one).
 *  The cursor is a plain row offset and nothing else. */
export const QueryPageZ = z.object({
  modelId: z.uuid(),
  table: z.string().min(1),
  search: z.string().optional(),
  searchCols: z.array(z.string()).optional(),
  cursor: z.number().int().min(0).optional(),
  /** exact key: the value help's existence probe and label lookup */
  match: z.object({ col: z.string(), value: z.union([z.string(), z.number()]) }).optional(),
  /** the field's own row filter (LookupRef.where): it only narrows, so the client may send it */
  where: z.object({ col: z.string(), values: z.array(ValZ).min(1) }).optional(),
});

/** One page of a query table the value help asked for. The caller has already proved the model
 *  belongs to this tenant (and, on the portal, that it is published and names the table). */
export async function queryTablePage(tenantId: string, input: z.infer<typeof QueryPageZ>) {
  const rows = await masterdataRows(tenantId);
  let src;
  try {
    src = queryPageSource(rows, input);
  } catch (e) {
    throw new ORPCError("BAD_REQUEST", { message: e instanceof Error ? e.message : String(e) });
  }
  await ensureFresh(tenantId, [src.row]);
  const page = await pageRows(tenantId, src.row.id, src.q);
  return {
    ...toResolvedTable(page.rows, src.row.query.columns),
    ...(page.nextSkip === undefined ? {} : { nextSkip: page.nextSkip }),
    ...(src.row.query.labels ? { labels: src.row.query.labels } : {}),
    ...(src.row.query.hidden ? { hidden: src.row.query.hidden } : {}),
  };
}

/** Live model + lookups for a stored calculation. There is no snapshot: stored candidates are
 *  always re-priced against what the model and the cache say now. `cacheOnly`: a read that must not
 *  reach SAP (a draft's view) is refused PRICE_LIST_NOT_READ instead of reading the list. */
export async function liveEngine(
  tenantId: string, project: { modelId: string; entries: Entries; tables?: TableRows; margin: number | null },
  o: { cacheOnly?: boolean } = {},
) {
  const model = withMargin(await loadModel(tenantId, project.modelId), project.margin);
  // A quotation is priced off this, so never off a price list not read yet (after a deploy or a
  // company switch): every material would cost 0, while the stored calculation the page shows,
  // priced before, says nothing is unpriced. Read it now; a failure refuses the quotation.
  const list = priceListOf(model.definition);
  let prices = await priceState(tenantId, list);
  if (list && !prices?.fetchedAt) {
    if (o.cacheOnly) throw new ORPCError("SERVICE_UNAVAILABLE", { message: t("PRICE_LIST_NOT_READ", list) });
    await viaB1(() => syncPriceList(tenantId, list));
    prices = await priceState(tenantId, list);
  }
  return { model, lookups: await cachedLookups(tenantId, model, project.entries, project.tables, undefined, undefined, prices) };
}

// ---- The calculation ------------------------------------------------------------------------

/** A configuration's copy of its quotation lines: what it is calculated on. */
export const linesOf = (tables: TableRows): LineRow[] => (tables[LINES] ?? []) as LineRow[];
/** The quantities the engine prices: the regular batch its lines set, then the stored extras. */
export const batchesOf = (p: Pick<Configuration, "tables" | "batches">): number[] => engineBatches(linesOf(p.tables), p.batches);

/** A configuration staff can see: this tenant's, of no request or of one staff see (never a customer's private
 *  request, nor its draft). */
export const configVisible = (tenantId: string, id: string) =>
  and(eq(configuration.id, id), eq(configuration.tenantId, tenantId), or(and(isNull(configuration.requestId), isNull(configuration.cardCode)),
    sql`exists (select 1 from ${request} where ${request.id} = ${configuration.requestId} and ${request.status} <> 'draft')`))!;

/** A draft is kept 7 days, then swept when another is made. shortcut: no job runner; a scheduled sweep if the table
 *  grows. */
const DRAFT_DAYS = 7;
const ITEM_NAME_TIMEOUT_MS = 4_000;

/** The item's SAP name for a new line, or none when SAP is slow or down: the line is still made. */
async function itemNameOf(tenantId: string, itemCode: string): Promise<string | undefined> {
  try {
    const a = await agentTarget(tenantId);
    const b1 = new DirectTransport(agentRequester({ ...a, timeoutMs: ITEM_NAME_TIMEOUT_MS }, "b1"), a.companyDb ?? null);
    const it = (await b1.readEntity("Items", itemCode, { select: ["ItemName"] })).data as { ItemName?: unknown };
    return typeof it.ItemName === "string" ? it.ItemName : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Configure on a document form (configure-lines spec §5.3), staff's and a customer's alike: a draft of `model` over
 * the form's `lines` (all on the model's quote item), its creator's until the form's Save links it — a customer's
 * carries its company. Without lines it makes one line (the quote item, quantity 1, SAP's name for it), answered as
 * `line` for the form to add tagged with `configId`. The extras start from the model's defaults.
 */
export async function createDraft(tenantId: string, actor: Actor, model: LoadedModel, lines?: DocLine[]) {
  const quoteItem = model.definition.pricing.quoteItemCode;
  const off = notConfigurable(model.definition, lines ?? []);
  if (off.length) throw new ORPCError("BAD_REQUEST", { message: t("CONFIGURE_NOT_CONFIGURABLE", off.join(", "), quoteItem) });
  const name = lines ? undefined : await itemNameOf(tenantId, quoteItem);
  const line = { ItemCode: quoteItem, Quantity: 1, ...(name ? { ItemDescription: name } : {}) };
  const rows = engineRows(lines ?? [line]);
  const [row] = await db.transaction(async (tx) => {
    await tx.delete(configuration).where(and(eq(configuration.tenantId, tenantId), isNull(configuration.b1DocEntry),
      isNull(configuration.requestId), lt(configuration.updatedAt, sql`now() - make_interval(days => ${DRAFT_DAYS})`)));
    return tx.insert(configuration).values({
      tenantId, modelId: model.id, name: model.name, createdBy: actor.userId,
      cardCode: actor.side === "external" ? actor.cardCode : null,
      tables: { [LINES]: rows }, batches: seedExtras(model.definition.batchDefaults, engineBatches(rows, [])[0]!),
    }).returning({ id: configuration.id });
  });
  return { configId: row!.id, line };
}

/** The positions (from 1) of the lines not on the model's quote item: a configuration's lines are its item's. */
export const notConfigurable = (model: ModelDef, lines: { ItemCode: string }[]): number[] => {
  const code = model.pricing.quoteItemCode.trim().toUpperCase();
  return lines.flatMap((l, i) => (l.ItemCode.trim().toUpperCase() === code ? [] : [i + 1]));
};

/** A new copy of a configuration's lines as a patch: nothing when it is the copy it has; with the extras reset
 *  to the model's when the line count crosses one (absolute quantities become multipliers, or back). */
export function linesPatch(model: ModelDef, row: Pick<Configuration, "tables">, rows: LineRow[]): { lines?: LineRow[]; batches?: number[] } {
  const cur = linesOf(row.tables);
  if (sameRows(cur, rows)) return {};
  const crossed = (cur.length === 1) !== (rows.length === 1);
  return { lines: rows, ...(crossed ? { batches: seedExtras(model.batchDefaults, engineBatches(rows, [])[0] ?? 1) } : {}) };
}

/** The General fields' message keys. `__`: they share the page's data-param namespace with
 *  parameter and table keys. */
const NAME_KEY = "__name";
const BATCHES_KEY = "__batches";

/** What a configuration still needs before it is calculated, in form order: General's name and batch
 *  quantities, then the model's required parameters and table cells. Empty is the whole gate — the
 *  calculation waits for it. */
function missingOf(
  model: ModelDef, lookups: ResolvedLookups, prop: Propagation,
  p: Pick<Configuration, "name" | "batches" | "tables">,
): Notice[] {
  return [
    ...(p.name.trim() ? [] : [{ key: NAME_KEY, code: "name_required", params: [], message: t("MISSING_NAME") }]),
    ...(batchesOf(p).length ? [] : [{ key: BATCHES_KEY, code: "batches_required", params: [], message: t("MISSING_BATCHES") }]),
    ...missingInputs(model, lookups, prop, p.tables).map(inLanguage),
  ];
}

/** What stops the calculation and the quote: everything missing but a required parameter the
 *  enumerator fills (an option parameter in `open`). The candidates show what each open choice would
 *  give, and the picked candidate's assignment is that parameter's value on the quotation. */
export const blocksCalculation = (missing: Notice[], prop: Propagation) =>
  missing.filter((n) => !(n.code === "param_required" && !!n.key && prop.open.includes(n.key)));

/** An engine notice reworded in the request's language off its code and params; one the server
 *  has no words for keeps the engine's English. */
function inLanguage(n: Notice): Notice {
  const [a = "", b = "", c = ""] = n.params;
  switch (n.code) {
    case "param_required": return { ...n, message: t("MISSING_PARAM", a) };
    case "cell_required": return { ...n, message: t(c.includes(",") ? "MISSING_CELLS" : "MISSING_CELL", a, b, c) };
    default: return n;
  }
}

/** A stored calculation is stale once the model changed after it, or its price list or any
 *  masterdata row the model reads changed in a refill or was edited after it — a price change must
 *  reach the candidates, not only the quotation, and a refill that read the same rows changes
 *  nothing. Absent counts as stale. */
function isStale(calculatedAt: Date | null, model: LoadedModel, md: MasterdataRow[], prices: PriceState | null): boolean {
  if (!calculatedAt) return true;
  if (calculatedAt < model.updatedAt) return true;
  if (prices?.changedAt && prices.changedAt > calculatedAt) return true;
  const named = syncTables(model.definition);
  return md.some((r) => named.has(r.name)
    && ((!!r.changedAt && r.changedAt > calculatedAt) || (!!r.updatedAt && r.updatedAt > calculatedAt)));
}

/** waiting: something is missing, or there are conflicts. failed: nothing valid completes the
 *  inputs (`noSolution`), or a formula broke — the inputs are saved, and the message says why. */
export type Calculation = { state: "waiting" | "current" | "failed"; message?: string; noSolution?: true };

/**
 * An engine edit keeps the stored candidates when it breaks a rule and nothing else is missing.
 * Nothing new can be priced, so the price panel stays on the last calculation and the rule is the
 * message. Anything missing, or an edit the engine can re-price, returns false — those drop the
 * candidates in the same write as the inputs.
 */
export async function keepsCandidates(
  tenantId: string,
  row: Pick<Configuration, "modelId" | "margin" | "name" | "batches" | "entries" | "tables">,
  patch: InputPatch,
  over: { name?: string } = {},
): Promise<boolean> {
  const entries: Entries = { ...row.entries, ...patch.set };
  for (const k of patch.unset ?? []) delete entries[k];
  const tables = { ...row.tables, ...patch.tables, ...(patch.lines ? { [LINES]: patch.lines } : {}) };
  const model = withMargin(await loadModel(tenantId, row.modelId), row.margin);
  const lookups = await cachedLookups(tenantId, model, entries, tables);
  try {
    const prop = propagate(model.definition, lookups, entries, tables);
    if (!prop.conflicts.length) return false;
    return blocksCalculation(missingOf(model.definition, lookups, prop, {
      name: over.name ?? row.name,
      batches: patch.batches ?? row.batches,
      tables,
    }), prop).length === 0;
  } catch (e) {
    if (e instanceof DslError) return false;
    throw e;
  }
}

/** The row as the calculation reads it, plus its version: `updated_at` as text, exact to the
 *  microsecond — a JS Date would round a database-set default to the millisecond and never match —
 *  and its request's status, whose turn it is to edit it (null: no request). */
const projectRow = (where: SQL) =>
  db.select({ ...getTableColumns(configuration), version: sql<string>`${configuration.updatedAt}::text`, requestStatus: request.status })
    .from(configuration).leftJoin(request, eq(request.id, configuration.requestId)).where(where).limit(1).then((r) => r[0]);
export type ProjectRow = NonNullable<Awaited<ReturnType<typeof projectRow>>>;

/**
 * Recalculate a project from the row it was read as. Never enumerates while anything it cannot
 * fill itself is missing (`blocksCalculation`) or a rule is broken. A failure is state, not an
 * error: the inputs are kept, and it is not stored — the next read of a complete project tries again, which picks up a fixed model or a refilled cache.
 *
 * The write is the calculation only (candidates, selection, calculatedAt), and only if the row is
 * still at the version it was read at, with the owner it was read with — its request still where it was read, or
 * neither request nor quotation: a patch that landed meanwhile wins, and a submit or a post freezes it as it was. `lost` says
 * the result was dropped; the newer writer's own call calculates. It never touches the configuration's
 * `updatedAt` (a refresh on read is not an edit, so an open form does not go stale), nor a sent request's (a staff
 * open never takes the customer's Withdraw away, "nothing since"). On a customer's private request it stamps the
 * request's, in the same transaction: the customer's figures moved, so a Submit from a page that showed the old
 * ones is refused (`expectUpdatedAt`) rather than freezing prices it never saw.
 */
export async function recalculate(
  tenantId: string, row: ProjectRow, model: LoadedModel, lookups: ResolvedLookups,
  gate: { missing: Notice[]; conflicts: unknown[] },
): Promise<Calculation & { lost: boolean }> {
  const write = (set: Partial<typeof configuration.$inferInsert>) => db.transaction(async (tx) => {
    const done = await tx.update(configuration).set(set)
      .where(and(eq(configuration.id, row.id), eq(configuration.tenantId, tenantId),
        sql`${configuration.updatedAt} = ${row.version}::timestamptz`,
        row.b1DocEntry !== null && row.b1Company !== null
          ? ownedBy({ requestId: null, posted: { company: row.b1Company, docEntry: row.b1DocEntry } })
          : row.requestId && row.requestStatus
          ? and(ownedBy({ requestId: row.requestId, status: row.requestStatus }),
            sql`exists (select 1 from ${request} where ${request.id} = ${configuration.requestId} and ${request.status} = ${row.requestStatus})`)
          : ownedBy({ requestId: null })))
      .returning({ id: configuration.id });
    // The customer's figures moved: its stale page may not submit them. A refresh on staff's turn is not an edit.
    if (done.length && row.requestId && row.requestStatus === "draft") await tx.update(request).set({ updatedAt: dbNow }).where(eq(request.id, row.requestId));
    return done.length === 0;
  });
  // A missing input or a failure drops the candidates: nothing replaces them. A broken rule does
  // not — the last calculation stays, and the rule is the message.
  const clear = () => (row.candidates.length ? write({ candidates: [], selection: null, calculatedAt: null }) : Promise.resolve(false));
  if (gate.missing.length) return { state: "waiting", lost: await clear() };
  if (gate.conflicts.length) return { state: "waiting", lost: false };
  const c = candidatesOf(model, lookups, row);
  if (c.state === "failed") return { ...c, lost: await clear() };
  // calculatedAt going non-null is the only claim that inputs and candidates match. The selection
  // goes too: it is indices into the list being replaced.
  return { state: "current", lost: await write({ candidates: c.candidates, selection: null, calculatedAt: new Date() }) };
}

/** The candidates of a complete project, in memory: what `recalculate` stores and a preview shows. */
function candidatesOf(model: LoadedModel, lookups: ResolvedLookups, row: ProjectRow):
  { state: "current"; candidates: ConfigCandidate[] } | { state: "failed"; message: string; noSolution?: true } {
  try {
    const en = enumerate(model.definition, lookups, row.entries, 200, row.tables);
    if (!en.candidates.length) return { state: "failed", message: t("CALC_NO_SOLUTION"), noSolution: true };
    const batches = batchesOf(row);
    return {
      state: "current",
      candidates: en.candidates.map((assignment) => ({
        assignment,
        perBatch: batches.map((batchQty) => ({
          batchQty, outputs: computeOutputs(model.definition, lookups, assignment, batchQty, row.tables),
        })),
      })),
    };
  } catch (e) {
    if (e instanceof DslError || e instanceof RangeError) return { state: "failed", message: e.message };
    throw e;
  }
}

/** An edit not stored yet (the configurator's Edit, spec 2026-12-08-document-lines-edit-design.md §6.6): its inputs and
 *  its pick, laid over the stored configuration by a preview. */
export type EditBuffer = InputPatch & { name?: string; margin?: number | null; pick?: number | null };

/** The row with `b` laid over it, as `writeConfig` would merge it (patchColumns). */
function overlaid(row: ProjectRow, b: EditBuffer): ProjectRow {
  const entries = { ...row.entries, ...b.set };
  for (const k of b.unset ?? []) delete entries[k];
  return {
    ...row, entries,
    tables: { ...row.tables, ...b.tables, ...(b.lines ? { [LINES]: b.lines } : {}) },
    ...(b.batches !== undefined ? { batches: b.batches } : {}),
    ...(b.name !== undefined ? { name: b.name } : {}),
    ...(b.margin !== undefined ? { margin: b.margin } : {}),
  };
}

/**
 * A project as every view reads it: the row, its model and lookups, the propagation and what is
 * missing, its lifecycle and whether `side` may write it (canEdit) — with its calculation brought up to date first when `side` may write it and it is absent
 * or stale. A locked project shows its stored calculation as it is. Both processes' views and
 * `calculateProject` come through here, so a view is always current without a client effect.
 */
export async function liveProject(tenantId: string, where: SQL, side: Side, cache?: RowCache, preview?: EditBuffer) {
  const read = async () => {
    const row = await projectRow(where);
    if (!row) throw new ORPCError("NOT_FOUND");
    return row;
  };
  const derive = async (row: ProjectRow) => {
    const lookups = await cachedLookups(tenantId, model, row.entries, row.tables, cache, md, prices);
    let prop: Propagation;
    try {
      prop = propagate(model.definition, lookups, row.entries, row.tables);
    } catch (e) {
      if (e instanceof DslError) throw new ORPCError("BAD_REQUEST", { message: e.message });
      throw e;
    }
    return { lookups, prop, missing: missingOf(model.definition, lookups, prop, row) };
  };
  const shown = (row: ProjectRow): Calculation => ({ state: row.candidates.length ? "current" : "waiting" });

  let row = await read();
  if (preview) row = overlaid(row, preview);
  const model = withMargin(await loadModel(tenantId, row.modelId), row.margin);
  const md = await masterdataRows(tenantId);
  const prices = await priceState(tenantId, priceListOf(model.definition));
  let d = await derive(row);
  // Candidates may outlive a broken rule. That is not a current calculation: nothing is quoted off it.
  let calculation: Calculation = d.prop.conflicts.length ? { state: "waiting" } : shown(row);
  const blocking = blocksCalculation(d.missing, d.prop);
  const gateOpen = !blocking.length && !d.prop.conflicts.length;
  // A posted quotation's: staff's, through its quotation's edit (writableConfig checks their Write on Quotations),
  // whatever its request's status. A request's: the customer's while a draft. A draft: its side's (a customer's
  // carries its company; writableConfig fences its creator).
  const writable = row.b1DocEntry !== null ? side === "internal"
    : row.requestStatus ? canEditRequest(row.requestStatus, side === "external" ? "client" : "staff")
    : (row.cardCode !== null) === (side === "external");
  // A posted quotation's is calculated again only once an edit emptied it: a price sync never moves what was quoted.
  const refresh = row.b1DocEntry === null ? isStale(row.calculatedAt, model, md, prices) : row.calculatedAt === null;
  if (preview) {
    // Calculated in memory, never stored: what the edit would make. A broken rule keeps the last calculation, as a
    // write would; untouched inputs keep the stored one.
    const engine = touchesEngine(preview) || preview.margin !== undefined || refresh;
    if (engine && blocking.length) row = { ...row, candidates: [], selection: null, calculatedAt: null };
    else if (engine && !d.prop.conflicts.length) {
      const c = candidatesOf(model, d.lookups, row);
      row = { ...row, candidates: c.state === "current" ? c.candidates : [], selection: null, calculatedAt: c.state === "current" ? new Date() : null };
      calculation = c.state === "current" ? { state: "current" } : { state: "failed", message: c.message, ...(c.noSolution ? { noSolution: true } : {}) };
    }
    if (blocking.length) calculation = { state: "waiting" };
    if (preview.pick !== undefined)
      row = { ...row, selection: preview.pick === null || !row.candidates[preview.pick] ? null : { candidateIdx: preview.pick } };
    return { row, model, md, prices, ...d, calculation, writable };
  }
  if (writable && refresh && (gateOpen || row.candidates.length)) {
    const r = await recalculate(tenantId, row, model, d.lookups, { missing: blocking, conflicts: d.prop.conflicts });
    row = await read();
    // Lost: the newer row is built once, as it is — no loop.
    if (r.lost) {
      d = await derive(row);
      calculation = d.prop.conflicts.length ? { state: "waiting" } : shown(row);
    }
    else calculation = { state: r.state, ...(r.message ? { message: r.message } : {}), ...(r.noSolution ? { noSolution: r.noSolution } : {}) };
  }
  return { row, model, md, prices, ...d, calculation, writable };
}
export type LiveProject = Awaited<ReturnType<typeof liveProject>>;

/** Bring one configuration's calculation up to date, as a staff read would. */
export async function calculateProject(tenantId: string, configId: string, cache?: RowCache): Promise<Calculation> {
  const live = await liveProject(tenantId, and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))!, "internal", cache);
  return live.calculation;
}

/** Where a configuration's writes may go: its request as `writableConfig` found it, the SAP quotation it was posted
 *  on (`posted`; the request it keeps is not the writer's), or neither (staff's). */
export type Writable = { requestId: null; posted?: { company: string; docEntry: number } } | { requestId: string; status: RequestStatus };
/** A configuration still owned as `w` says: posted on that SAP quotation, or on none and the same request or none. */
export const ownedBy = (w: Writable) => (w.requestId === null && w.posted
  ? and(eq(configuration.b1Company, w.posted.company), eq(configuration.b1DocEntry, w.posted.docEntry))
  : and(isNull(configuration.b1DocEntry),
    w.requestId === null ? isNull(configuration.requestId) : eq(configuration.requestId, w.requestId)))!;

/** A configuration as `actor` may write it. A draft (no request, no quotation) is its creator's: a customer's (its
 *  company's) only its own, staff's only staff's — the other side gets NOT_FOUND, as for a request it cannot see. A
 *  posted one (on a SAP quotation) is written by staff with Write on Quotations, from that quotation's edit
 *  (document-lines-edit spec §6.6), whatever its request's status; the request never writes it, and the portal never
 *  does (its request, quoted, is frozen: assertRequestWritable). */
export async function writableConfig(tenantId: string, configId: string, actor: Actor): Promise<Writable> {
  const [c] = await db.select({
    b1DocEntry: configuration.b1DocEntry, b1Company: configuration.b1Company, requestId: configuration.requestId,
    cardCode: configuration.cardCode, createdBy: configuration.createdBy,
  }).from(configuration).where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).limit(1);
  const customers = !!c && c.requestId === null && c.b1DocEntry === null && c.cardCode !== null;
  const mine = customers && c!.cardCode === actor.cardCode && c!.createdBy === actor.userId;
  if (!c || (actor.side === "external" ? c.requestId === null && !mine : customers)) throw new ORPCError("NOT_FOUND");
  // Before the request: a posted configuration is the quotation's, not its request's.
  if (c.b1DocEntry !== null && c.b1Company !== null && actor.side === "internal") {
    if (actor.userId && canWrite(await staffAccessOf(tenantId, actor.userId), "Quotations"))
      return { requestId: null, posted: { company: c.b1Company, docEntry: c.b1DocEntry } };
    throw new ORPCError("CONFLICT", { message: t("QUOTATION_LOCKED", stepText("quoted")) });
  }
  if (c.requestId === null) return { requestId: null };
  return { requestId: c.requestId, status: (await assertRequestWritable(tenantId, c.requestId, actor)).status };
}

/** Write a configuration while it is where `writableConfig` found it — still with no request, or its request still
 *  where it was, stamping the request's `updated_at` in the same transaction (submit's stale-page check and
 *  withdraw's "nothing since" read it). The
 *  configuration's own `updated_at` is the calculation's version (recalculate). `tx`: inside a caller's
 *  transaction. */
export async function writeConfig(
  tenantId: string, id: string, w: Writable, set: PgUpdateSetSource<typeof configuration>, tx?: DbOrTx,
  /** the configuration's `updatedAt` an edit started from: a write since is CONFLICT (the configurator's Save) */
  version?: string,
) {
  const run = async (q: DbOrTx) => {
    if (w.requestId !== null) await lockRequest(q as Parameters<typeof lockRequest>[0], tenantId, w.requestId, w.status);
    const done = await q.update(configuration).set({ ...set, updatedAt: new Date() })
      .where(and(eq(configuration.id, id), eq(configuration.tenantId, tenantId), ownedBy(w),
        // The view's `updatedAt` is a JS Date: exact to the millisecond.
        version ? sql`date_trunc('milliseconds', ${configuration.updatedAt}) = ${version}::timestamptz` : undefined))
      .returning({ id: configuration.id });
    // posted (linked), deleted, or (`version`) written meanwhile
    if (!done.length) throw new ORPCError("CONFLICT", { message: t(version ? "CONFIG_CHANGED_SINCE_EDIT" : "REQUEST_STALE") });
    if (w.requestId !== null) await q.update(request).set({ updatedAt: dbNow }).where(eq(request.id, w.requestId));
  };
  if (tx) await run(tx);
  else await db.transaction(run);
}
