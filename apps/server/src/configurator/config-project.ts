import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, getTableColumns, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { canEdit, db, configMasterdata, configModel, configuration, quotation, type ConfigCandidate, type Configuration } from "@confire/db";
import {
  computeOutputs, DslError, ValZ, enumerate, missingInputs, propagate, syncTables,
  type Entries, type ModelDef, type Notice, type Propagation, type ResolvedLookups, type TableRows,
} from "@confire/config-engine";
import {
  bindEntryValues, queryPageSource, resolveLookups, toResolvedTable,
  type MasterdataRow, type RowCache,
} from "./lookups.ts";
import { ensureFresh, pageRows, rowCache } from "../masterdata/masterdata-sync.ts";
import { header } from "../sap/sap-cache.ts";
import { ensurePriceList, priceListOf, priceState, syncPriceList, type PriceState } from "./price-list.ts";
import { viaB1 } from "../sap/b1.ts";
import { assertWritable, dbNow, lifecycleFor, lockWritable, stillWritable, type Actor, type Side } from "../lifecycle/lifecycle.ts";
import type { InputPatch } from "./config-patch.ts";
import { t } from "../platform/i18n/index.ts";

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

/** The General fields' message keys. `__`: they share the page's data-param namespace with
 *  parameter and table keys. */
const NAME_KEY = "__name";
const BATCHES_KEY = "__batches";

/** What a block still needs before it is calculated and quoted, in form order: General's name and batch
 *  quantities, then the model's required parameters and items grid. Empty is the whole gate — the
 *  calculation waits for it. The customer is the quotation's (its header), required only to post. */
function missingOf(
  model: ModelDef, lookups: ResolvedLookups, prop: Propagation,
  p: Pick<Configuration, "name" | "batches" | "tables">,
): Notice[] {
  return [
    ...(p.name.trim() ? [] : [{ key: NAME_KEY, code: "name_required", params: [], message: t("MISSING_NAME") }]),
    ...(p.batches.length ? [] : [{ key: BATCHES_KEY, code: "batches_required", params: [], message: t("MISSING_BATCHES") }]),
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
    case "table_empty": return { ...n, message: t("MISSING_ROWS", a) };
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
  const tables = patch.tables ? { ...row.tables, ...patch.tables } : row.tables;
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
 *  and its quotation's step and `clientPrivate`, whose turn it is to edit it. `where` may name the
 *  quotation's columns (`staffVisible`). */
const projectRow = (where: SQL) =>
  db.select({
    ...getTableColumns(configuration), version: sql<string>`${configuration.updatedAt}::text`,
    step: quotation.step, clientPrivate: quotation.clientPrivate,
  })
    .from(configuration).innerJoin(quotation, eq(quotation.id, configuration.quotationId)).where(where).limit(1).then((r) => r[0]);
export type ProjectRow = NonNullable<Awaited<ReturnType<typeof projectRow>>>;

/**
 * Recalculate a project from the row it was read as. Never enumerates while anything it cannot
 * fill itself is missing (`blocksCalculation`) or a rule is broken. A failure is state, not an
 * error: the inputs are kept, and it is not stored — the next read of a complete project tries again, which picks up a fixed model or a refilled cache.
 *
 * The write is the calculation only (candidates, selection, calculatedAt), and only if the row is
 * still at the version it was read at, and its quotation still where it was read (`stillWritable`): a
 * patch that landed meanwhile wins, and a submit or a quote freezes the block as it was. `lost` says the
 * result was dropped; the newer writer's own call calculates. On staff's turn it touches neither `updatedAt` — a
 * refresh on read is not an edit, so lists do not reorder under it, an open form does not go stale, and a staff
 * open never takes the customer's Withdraw away ("nothing since"). On the customer's turn (its private draft) it
 * stamps the quotation's, in the same transaction: the customer's figures moved, so a Submit from a page that
 * showed the old ones is refused (`expectUpdatedAt`) rather than freezing prices it never saw.
 */
export async function recalculate(
  tenantId: string, row: ProjectRow, model: LoadedModel, lookups: ResolvedLookups,
  gate: { missing: Notice[]; conflicts: unknown[] },
): Promise<Calculation & { lost: boolean }> {
  const write = (set: Partial<typeof configuration.$inferInsert>) => db.transaction(async (tx) => {
    const done = await tx.update(configuration).set(set)
      .where(and(eq(configuration.id, row.id), eq(configuration.tenantId, tenantId),
        sql`${configuration.updatedAt} = ${row.version}::timestamptz`,
        sql`exists (select 1 from ${quotation} where ${quotation.id} = ${configuration.quotationId} and ${stillWritable(row)})`))
      .returning({ id: configuration.id });
    if (done.length && row.clientPrivate) await tx.update(quotation).set({ updatedAt: dbNow }).where(eq(quotation.id, row.quotationId));
    return done.length === 0;
  });
  // A missing input or a failure drops the candidates: nothing replaces them. A broken rule does
  // not — the last calculation stays, and the rule is the message.
  const clear = () => (row.candidates.length ? write({ candidates: [], selection: null, calculatedAt: null }) : Promise.resolve(false));
  if (gate.missing.length) return { state: "waiting", lost: await clear() };
  if (gate.conflicts.length) return { state: "waiting", lost: false };
  let candidates: ConfigCandidate[];
  try {
    const en = enumerate(model.definition, lookups, row.entries, 200, row.tables);
    if (!en.candidates.length)
      return { state: "failed", message: t("CALC_NO_SOLUTION"), noSolution: true, lost: await clear() };
    candidates = en.candidates.map((assignment) => ({
      assignment,
      perBatch: row.batches.map((batchQty) => ({
        batchQty, outputs: computeOutputs(model.definition, lookups, assignment, batchQty, row.tables),
      })),
    }));
  } catch (e) {
    if (e instanceof DslError || e instanceof RangeError) return { state: "failed", message: e.message, lost: await clear() };
    throw e;
  }
  // calculatedAt going non-null is the only claim that inputs and candidates match. The selection
  // goes too: it is indices into the list being replaced.
  return { state: "current", lost: await write({ candidates, selection: null, calculatedAt: new Date() }) };
}

/**
 * A project as every view reads it: the row, its model and lookups, the propagation and what is
 * missing, its lifecycle and whether `side` may write it (canEdit) — with its calculation brought up to date first when `side` may write it and it is absent
 * or stale. A locked project shows its stored calculation as it is. Both processes' views and
 * `calculateProject` come through here, so a view is always current without a client effect.
 */
export async function liveProject(tenantId: string, where: SQL, side: Side, cache?: RowCache) {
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
  const model = withMargin(await loadModel(tenantId, row.modelId), row.margin);
  const md = await masterdataRows(tenantId);
  const prices = await priceState(tenantId, priceListOf(model.definition));
  let d = await derive(row);
  // Candidates may outlive a broken rule. That is not a current calculation: nothing is quoted off it.
  let calculation: Calculation = d.prop.conflicts.length ? { state: "waiting" } : shown(row);
  const blocking = blocksCalculation(d.missing, d.prop);
  const gateOpen = !blocking.length && !d.prop.conflicts.length;
  const lifecycle = await lifecycleFor(db, tenantId, row);
  const writable = canEdit(lifecycle, row, side === "external" ? "client" : "staff");
  if (writable && isStale(row.calculatedAt, model, md, prices) && (gateOpen || row.candidates.length)) {
    const r = await recalculate(tenantId, row, model, d.lookups, { missing: blocking, conflicts: d.prop.conflicts });
    row = await read();
    // Lost: the newer row is built once, as it is — no loop.
    if (r.lost) {
      d = await derive(row);
      calculation = d.prop.conflicts.length ? { state: "waiting" } : shown(row);
    }
    else calculation = { state: r.state, ...(r.message ? { message: r.message } : {}), ...(r.noSolution ? { noSolution: r.noSolution } : {}) };
  }
  return { row, model, md, prices, ...d, calculation, lifecycle, writable };
}
export type LiveProject = Awaited<ReturnType<typeof liveProject>>;

/** Bring one project's calculation up to date, as a staff read would. What `configs.duplicate`
 *  runs on its copy, and the tests' way in. */
export async function calculateProject(tenantId: string, configId: string, cache?: RowCache): Promise<Calculation> {
  const live = await liveProject(tenantId, and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))!, "internal", cache);
  return live.calculation;
}

/** A block as `actor` may write it: its quotation's id and what `assertWritable` found there — the UPDATE
 *  repeats it under `lockWritable`. A block of a quotation the actor cannot see is NOT_FOUND. */
export async function writableBlock(tenantId: string, configId: string, actor: Actor) {
  const [c] = await db.select({ quotationId: configuration.quotationId }).from(configuration)
    .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId))).limit(1);
  if (!c) throw new ORPCError("NOT_FOUND");
  return { quotationId: c.quotationId, ...(await assertWritable(tenantId, c.quotationId, actor)) };
}

/** Write a block's content while its quotation is where `writableBlock` found it, stamping the quotation's
 *  `updated_at` in the same transaction (submit's stale-page check reads it). The block's own `updated_at` is
 *  the calculation's version (recalculate). Staff's and the portal's block writes alike. */
export async function writeBlock(tenantId: string, id: string, w: Awaited<ReturnType<typeof writableBlock>>, set: PgUpdateSetSource<typeof configuration>) {
  await db.transaction(async (tx) => {
    await lockWritable(tx, tenantId, w.quotationId, w);
    await tx.update(configuration).set({ ...set, updatedAt: new Date() })
      .where(and(eq(configuration.id, id), eq(configuration.tenantId, tenantId)));
    await tx.update(quotation).set({ updatedAt: dbNow }).where(eq(quotation.id, w.quotationId));
  });
}
