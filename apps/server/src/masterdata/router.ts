import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import { canRead, db, configMasterdata, configModel } from "@confire/db";
import { ODataQueryZ, QuerySourceZ, ValZ, renameTable, syncTables } from "@confire/config-engine";
import { isYesNo, type B1Field } from "@confire/b1";
import { configuratorAdminProcedure } from "../orpc/base.ts";
import { fetchQueryTable, queryRowOf, withMatch, withSearch } from "../configurator/lookups.ts";
import { syncNow } from "./masterdata-sync.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { DEFAULT_PAGE, runnerFor, tenantConnector, viaB1 } from "../sap/b1.ts";
import { beasSchemas, entityList, entitySchema } from "../entities/entity-meta.ts";
import { scalarFields } from "../entities/entity-list.ts";
import { bad } from "../entities/entity-read.ts";
import { copyName } from "../platform/copy-name.ts";
import { masterdataRows } from "../configurator/config-project.ts";
import { forget, header } from "../sap/sap-cache.ts";
import { t } from "../platform/i18n/index.ts";
import { addModelVersion } from "../models/model-versions.ts";
import { assertSap } from "../access/sap-access.ts";

// Tenant masterdata: one entity, two kinds. "table" keeps its values here; "query" keeps a live
// B1/Beas read. Models reference either by name (a rename is carried into them: save) and never
// hold the definition, so the same query is defined once for the whole tenant.

const ColumnZ = z.object({
  key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "must be a valid identifier"),
  label: z.string(),
  type: z.enum(["string", "number", "boolean"]),
});

const MasterdataQueryZ = QuerySourceZ.extend({
  /** dialog headers; missing/blank → show the key. Engine ignores. */
  labels: z.record(z.string(), z.string()).optional(),
  /** keys omitted from the value-help dialog. Still fetched, still derived. */
  hidden: z.array(z.string()).optional(),
  /** minutes before a read triggers a background re-sync; absent = manual only */
  syncMinutes: z.number().int().positive().optional(),
});

// No `"`: a LOOKUP() names its table in a string literal, which has no escapes, so a rename to one
// could not be written into the models that LOOKUP it.
const base = { id: z.uuid().optional(), name: z.string().min(1).refine((n) => !n.includes('"'), 'A name cannot contain "') };
const TargetZ = QuerySourceZ.shape.target;

/** What a filter compares a field with, as typed: B1 sends an enum as its member name and a
 *  BoYesNoEnum as 'tYES'/'tNO'; a real boolean (every Beas one) is bare true/false — Beas refuses
 *  anything else ("in boolean fields only true or false allowed"). */
const valuesOf = (f: B1Field): string[] | undefined =>
  isYesNo(f) ? ["'tYES'", "'tNO'"]
  : f.kind === "boolean" ? ["true", "false"]
  : f.options?.map((o) => `'${o.label}'`);
type MasterdataQuery = z.infer<typeof MasterdataQueryZ>;

/** The rows a query's test read asks for: a shape check, not a data browse. */
const PREVIEW_TOP = 5;

/** A query as it is stored: the columns SAP answered to a five-row test read, never what was typed,
 *  its labels and hidden pruned to them. A query SAP refuses fails here, before anything is stored. */
async function answered(tenantId: string, q: MasterdataQuery): Promise<MasterdataQuery> {
  const r = await fetchQueryTable(runnerFor(await tenantConnector(tenantId)), q.target, q.query, q.columns, { top: PREVIEW_TOP });
  const keys = new Set(r.columns);
  const labels = Object.fromEntries(Object.entries(q.labels ?? {}).filter(([k, v]) => keys.has(k) && v.trim() !== ""));
  const hidden = (q.hidden ?? []).filter((k) => keys.has(k));
  const { labels: _l, hidden: _h, ...rest } = q;
  return { ...rest, columns: r.columns, ...(Object.keys(labels).length ? { labels } : {}), ...(hidden.length ? { hidden } : {}) };
}

export const SaveZ = z.discriminatedUnion("kind", [
  z.object({
    ...base, kind: z.literal("table"), rows: z.array(z.array(ValZ)),
    // A lookup reads a column by key, so a second one of the same key could never be read.
    columns: z.array(ColumnZ).min(1).refine((cs) => new Set(cs.map((c) => c.key)).size === cs.length, "Column keys must be unique"),
  }),
  z.object({ ...base, kind: z.literal("query"), query: MasterdataQueryZ }),
]);

// The list's four derived columns. They are presentation strings the page used to build while it
// held every row; sorting and filtering them server-side is what forces them into SQL.
// ponytail: CASE expressions over jsonb for a table that holds tens of rows — if masterdata ever
// grows real reporting needs, these become generated columns.
const KIND = sql<string>`case when ${configMasterdata.kind} = 'query' then 'Query' else 'Table' end`;
const SOURCE = sql<string>`case when ${configMasterdata.kind} = 'query'
  then (case when ${configMasterdata.query}->>'target' = 'beas' then 'Beas' else 'B1' end)
       || ' · ' || coalesce(nullif(${configMasterdata.query}->'query'->>'entitySet', ''), 'no entity set')
  else 'Maintained here' end`;
const COLUMN_COUNT = sql<number>`case when ${configMasterdata.kind} = 'query'
  then coalesce(jsonb_array_length(${configMasterdata.query}->'columns'), 0)
  else jsonb_array_length(${configMasterdata.columns}) end`;
/** A query row's cache state: its sap_cache entry, read in SQL so the list can sort and filter by it. */
const cacheOf = (tenantId: string) => header(tenantId, "masterdata", sql`${configMasterdata.id}::text`);
const rowCount = (tenantId: string) => sql<string>`case when ${configMasterdata.kind} = 'query'
  then coalesce(${cacheOf(tenantId).rows}, 0)::text else jsonb_array_length(${configMasterdata.rows})::text end`;

const masterdataFields = (tenantId: string): SqlFields => ({
  name: { col: configMasterdata.name, kind: "string" },
  kind: { col: KIND, kind: "string" },
  source: { col: SOURCE, kind: "string" },
  columnCount: { col: COLUMN_COUNT, kind: "number" },
  rowCount: { col: rowCount(tenantId), kind: "string" },
  syncedAt: { col: cacheOf(tenantId).fetchedAt, kind: "date" },
  updatedAt: { col: configMasterdata.updatedAt, kind: "date" },
});

/** Every column of a row plus its cache state, under the names the pages read. */
const withCache = (tenantId: string) => {
  const c = cacheOf(tenantId);
  return {
    id: configMasterdata.id, tenantId: configMasterdata.tenantId, name: configMasterdata.name, kind: configMasterdata.kind,
    columns: configMasterdata.columns, rows: configMasterdata.rows, query: configMasterdata.query,
    updatedAt: configMasterdata.updatedAt, syncedAt: c.fetchedAt, syncError: c.error, rowCount: sql<number>`coalesce(${c.rows}, 0)`.mapWith(Number),
  };
};

/** One row by id, tenant-fenced. */
async function one(tenantId: string, id: string) {
  const [row] = await db
    .select({ name: configMasterdata.name })
    .from(configMasterdata)
    .where(and(eq(configMasterdata.id, id), eq(configMasterdata.tenantId, tenantId)));
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

export const masterdataRouter = {
  /** One page of the masterdata list for a saved view. Deliberately not `list` with paging bolted
   *  on: `list` returns whole rows including the `rows` jsonb, which MasterdataEditor and
   *  useDraftModel need and a list page must never drag down the wire. */
  rows: configuratorAdminProcedure.input(ListPageZ).handler(async ({ input, context }) => {
    const { where, orderBy } = compileQuery(masterdataFields(context.tenantId), input.query);
    const c = cacheOf(context.tenantId);
    const raw = await db
      .select({
        id: configMasterdata.id, name: configMasterdata.name, kind: KIND, source: SOURCE,
        columnCount: COLUMN_COUNT, rowCount: rowCount(context.tenantId), syncedAt: c.fetchedAt,
        syncError: c.error, updatedAt: configMasterdata.updatedAt,
        _total: TOTAL,
      })
      .from(configMasterdata)
      .where(and(eq(configMasterdata.tenantId, context.tenantId), where))
      // `id` last so the order is total — OFFSET paging over a non-unique sort duplicates and skips
      // rows between pages.
      .orderBy(...orderBy, configMasterdata.name, configMasterdata.id)
      .limit(input.top)
      .offset(input.skip ?? 0);
    return listPage(raw, input.top, input.skip);
  }),

  list: configuratorAdminProcedure.handler(({ context }) =>
    db.select(withCache(context.tenantId)).from(configMasterdata).where(eq(configMasterdata.tenantId, context.tenantId)).orderBy(configMasterdata.name),
  ),

  /** The one writer of a masterdata: the editor's Save, the chat's card and MCP's masterdata_propose
   *  all store through here (spec 2026-12-02-model-guide-design.md §5). Answers the stored query too. */
  save: configuratorAdminProcedure.input(SaveZ).handler(async ({ input, context }) => {
    // A query masterdata is a standing read of its set (sync reads it for everyone after), so the
    // admin saving it must be allowed to read that set. `sync` stays exempt: it re-runs a saved one.
    if (input.kind === "query") await assertSap(context, "read", input.query.query.entitySet);
    const query = input.kind === "query" ? await answered(context.tenantId, input.query) : undefined;
    // The kind's own fields are written and the other kind's are reset. A save also forgets the
    // cache entry: its rows answer the query as it was, so an edited entity set or filter must
    // re-sync before anything reads them rather than serve the old answer.
    const fields = input.kind === "table"
      ? { kind: "table" as const, columns: input.columns, rows: input.rows, query: null }
      : { kind: "query" as const, columns: [], rows: [], query: query! };
    if (input.kind === "table") {
      for (const r of input.rows) {
        if (r.length !== input.columns.length)
          throw new ORPCError("BAD_REQUEST", { message: t("MASTERDATA_ROW_CELLS", r.length, input.columns.length) });
      }
    }
    const values = { name: input.name, ...fields, updatedAt: new Date() };
    try {
      if (input.id) {
        const id = input.id;
        await db.transaction(async (tx) => {
          const fence = and(eq(configMasterdata.id, id), eq(configMasterdata.tenantId, context.tenantId));
          const [old] = await tx.select({ name: configMasterdata.name }).from(configMasterdata).where(fence).for("update");
          if (!old) throw new ORPCError("NOT_FOUND");
          await tx.update(configMasterdata).set(values).where(fence);
          await forget(context.tenantId, { kind: "masterdata", keys: [id] }, tx);
          if (old.name === input.name) return;
          // Models name their masterdata, as LOOKUP() does (an id there would be unreadable), so a
          // rename is carried into every model naming the old one, or each would fail on its next
          // calculate. The same scan over the tenant's models as the delete guard below.
          const models = await tx.select({ id: configModel.id, definition: configModel.definition })
            .from(configModel).where(eq(configModel.tenantId, context.tenantId)).for("update");
          for (const m of models) {
            if (!syncTables(m.definition).has(old.name)) continue;
            const [renamed] = await tx.update(configModel)
              .set({ definition: renameTable(m.definition, old.name, input.name), updatedAt: new Date() })
              .where(eq(configModel.id, m.id))
              .returning();
            // A model write like any other: it is a version, by whoever renamed the table.
            await addModelVersion(tx, {
              tenantId: context.tenantId, modelId: m.id, kind: "rename", detail: { from: old.name, to: input.name },
              definition: renamed!.definition, portal: renamed!.portal, portalPricing: renamed!.portalPricing,
              savedBy: context.userId,
            });
          }
        });
        return { id, ...(query ? { query } : {}) };
      }
      const [ins] = await db
        .insert(configMasterdata)
        .values({ tenantId: context.tenantId, ...values })
        .returning({ id: configMasterdata.id });
      return { id: ins!.id, ...(query ? { query } : {}) };
    } catch (e) {
      // Drizzle wraps the driver's error (DrizzleQueryError): Postgres' code is on its cause.
      if ((e as { cause?: { code?: string } }).cause?.code === "23505")
        throw new ORPCError("BAD_REQUEST", { message: t("MASTERDATA_NAME_TAKEN", input.name) });
      throw e;
    }
  }),

  // Copy under the first free name. Server-side because the list page holds only the display
  // projection (no columns/rows/query), so a client-side copy would have to refetch the row first.
  duplicate: configuratorAdminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    const [row] = await db
      .select()
      .from(configMasterdata)
      .where(and(eq(configMasterdata.id, input.id), eq(configMasterdata.tenantId, context.tenantId)));
    if (!row) throw new ORPCError("NOT_FOUND");
    const taken = await db
      .select({ name: configMasterdata.name })
      .from(configMasterdata)
      .where(eq(configMasterdata.tenantId, context.tenantId));
    const [ins] = await db
      .insert(configMasterdata)
      .values({
        tenantId: context.tenantId,
        name: copyName(row.name, taken.map((t) => t.name)),
        kind: row.kind, columns: row.columns, rows: row.rows, query: row.query,
      })
      .returning({ id: configMasterdata.id });
    return { id: ins!.id };
  }),

  // Refuses while a model still names the table: the alternative is a dangling reference that only
  // shows up at resolve time as "Unknown lookup table '<name>'", on a configuration, to whoever
  // opened it. ponytail: names live inside jsonb, so this is a scan over the tenant's models —
  // tens of documents. A reference table maintained on model save only if that stops being true.
  // One delete path for the object page (one id) and the list report (many). All-or-nothing: one
  // referenced table refuses the whole batch, so nothing is half-deleted and the message can name
  // every offender at once — a per-id loop would stop at the first and leave the rest guessing.
  remove: configuratorAdminProcedure.input(z.object({ ids: z.array(z.uuid()).min(1) })).handler(async ({ input, context }) => {
    const rows = await db
      .select({ name: configMasterdata.name })
      .from(configMasterdata)
      .where(and(inArray(configMasterdata.id, input.ids), eq(configMasterdata.tenantId, context.tenantId)));
    if (rows.length !== input.ids.length) throw new ORPCError("NOT_FOUND");
    const models = await db
      .select({ name: configModel.name, definition: configModel.definition })
      .from(configModel)
      .where(eq(configModel.tenantId, context.tenantId));
    // table name -> the models still naming it. Still one scan over the tenant's models whatever
    // the batch size (see the ponytail note above). `syncTables`, not `referencedTables`: the
    // history and item/price queries are cache sources rather than live lookups, but they are
    // still names a model holds, and deleting one would leave it pointing at nothing.
    const used = new Map<string, string[]>();
    for (const m of models) {
      const refs = syncTables(m.definition);
      for (const r of rows) if (refs.has(r.name)) used.set(r.name, [...(used.get(r.name) ?? []), m.name]);
    }
    if (used.size)
      throw new ORPCError("CONFLICT", {
        message: t("MASTERDATA_IN_USE", [...used]
          .map(([name, ms]) => t(ms.length === 1 ? "MASTERDATA_USED_BY_MODEL" : "MASTERDATA_USED_BY_MODELS", name, ms.join(", ")))
          .join("; ")),
      });
    await db.transaction(async (tx) => {
      await forget(context.tenantId, { kind: "masterdata", keys: input.ids }, tx);
      await tx.delete(configMasterdata)
        .where(and(inArray(configMasterdata.id, input.ids), eq(configMasterdata.tenantId, context.tenantId)));
    });
    return { ok: true };
  }),

  /** Refill a query masterdata's cache now, reporting failure. The frequency-driven refresh is
   *  `ensureFresh` on the read path; this is the button for "I changed something in SAP". */
  sync: configuratorAdminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    const md = queryRowOf(await masterdataRows(context.tenantId), (await one(context.tenantId, input.id)).name);
    if (!md) throw new ORPCError("BAD_REQUEST", { message: t("MASTERDATA_SYNC_QUERY_ONLY") });
    return syncNow(context.tenantId, md);
  }),

  // The editor's suggestions: a source's entity sets, and one set's scalar fields (a collection
  // cannot be selected — B1 rejects `$select=ItemPrices`). Both come off the metadata caches, so
  // only a cold one costs an agent call.
  entities: configuratorAdminProcedure.input(z.object({ target: TargetZ })).handler(async ({ input, context }) => {
    const c = await tenantConnector(context.tenantId);
    const list = await viaB1(() =>
      input.target === "beas" ? beasSchemas(context.tenantId, c.beas) : entityList(context.tenantId, c.b1));
    // A set the user may not read is not offered (B1's and Beas' alike: access names them by name).
    const access = await context.sapAccess();
    return list.filter((e) => canRead(access, e.name)).map((e) => ({ name: e.name, label: e.label }));
  }),

  fields: configuratorAdminProcedure
    .input(z.object({ target: TargetZ, entitySet: ODataQueryZ.shape.entitySet }))
    .handler(async ({ input, context }) => {
      await assertSap(context, "read", input.entitySet);
      const c = await tenantConnector(context.tenantId);
      const schema = await viaB1(async () => input.target === "beas"
        ? (await beasSchemas(context.tenantId, c.beas)).find((s) => s.name === input.entitySet)
        : entitySchema(context.tenantId, c.b1, input.entitySet)).catch(bad);
      if (!schema) throw new ORPCError("NOT_FOUND", { message: t("ENTITY_SET_UNKNOWN", input.entitySet) });
      return scalarFields(schema).map((f) => ({ name: f.name, kind: f.kind, label: f.label, values: valuesOf(f) }));
    }),

  // One page of an ad-hoc query: the editor's "Test fetch" (columns come from the response, never
  // hand-typed) and the builder's value help both live here. Admin-only, because unlike
  // configs.queryPage it takes the query itself instead of naming a saved masterdata row — the
  // editor is editing a draft that is not stored yet.
  queryPage: configuratorAdminProcedure
    .input(z.object({
      target: z.enum(["b1", "beas"]),
      query: ODataQueryZ,
      columns: z.array(z.string()).optional(),
      search: z.string().optional(),
      searchCols: z.array(z.string()).optional(),
      cursor: z.number().int().min(0).optional(),
      /** Shrinks the read below a page; the editor's preview asks for five rows. */
      top: z.number().int().min(1).max(DEFAULT_PAGE).optional(),
      /** one exact key: a value help's existence probe (the builder's Beas pickers) */
      match: z.object({ col: z.string(), value: z.union([z.string(), z.number()]) }).optional(),
    }))
    .handler(async ({ input, context }) => {
      await assertSap(context, "read", input.query.entitySet);
      return fetchQueryTable(
        runnerFor(await tenantConnector(context.tenantId)),
        input.target,
        withSearch(input.match ? withMatch(input.query, input.match) : input.query, input.searchCols ?? [], input.search ?? "", input.target),
        input.columns,
        { skip: input.cursor, top: input.top },
      );
    }),
};
