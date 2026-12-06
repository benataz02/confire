import { ORPCError } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { db, configModel, configuration, quotation } from "@confire/db";
import { EntriesZ, historyFields, historyKey, referencedTables, type Entries, type Val } from "@confire/config-engine";
import { configuratorProcedure } from "../orpc/base.ts";
import { queryRowOf } from "./lookups.ts";
import { ensureFresh, rowCache } from "../masterdata/masterdata-sync.ts";
import { scoreRows } from "./similarity.ts";
import {
  keepsCandidates, liveEngine, loadModel, masterdataRows, QueryPageZ, queryTablePage, writableBlock,
} from "./config-project.ts";
import { PatchZ, SourcesZ, defaultQuantities, patchColumns, patchProblems, touchesEngine, writtenOf } from "./config-patch.ts";
import { configView } from "./config-view.ts";
import { applySelection, validateSelectionPairs } from "./config-quote.ts";
import { dbNow, lockWritable, staffVisible, type Actor } from "../lifecycle/lifecycle.ts";
import { t } from "../platform/i18n/index.ts";
// A configured block's content, as staff work it (spec 2026-12-06-quotations-design.md §5.2): the engine's inputs,
// the calculation and the picks. The block itself — made, copied, removed — and its quotation are quotations/
// drafts.ts'; whose turn it is to edit is the quotation's (assertWritable). The engine lives in
// config-project.ts, shared with the portal process.
// Trust model: the server is the one source of every figure. The page sends what the user changed
// and draws the view it gets back (config-view.ts); the engine runs in the browser only in the model
// builder's preview of an unsaved model.
//
// A block, as a client (the page, or an MCP client) walks it: get → calculate until `missing` is empty →
// select. Alongside: queryPage to search a value help's options, similar for history, update to switch the
// model.

/** A block staff can see: this tenant's, and never in a client's private draft. Over configuration joined
 *  to its quotation. */
const visible = (tenantId: string, id: string) =>
  and(eq(configuration.id, id), eq(configuration.tenantId, tenantId), staffVisible)!;
const staff = (userId: string): Actor => ({ userId, side: "internal" });

// Similarity help: rank cached historic rows against the live (unsaved) entries. `values` are
// the row's mapped param values, coerced to each param's type — what the Copy button applies.
async function searchSimilarRows(tenantId: string, configId: string, entries: Entries, items?: Entries[]) {
  const [project] = await db
    .select({ modelId: configuration.modelId })
    .from(configuration)
    .innerJoin(quotation, eq(quotation.id, configuration.quotationId))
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
  await ensureFresh(tenantId, [source]);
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

/** What every edit answers. Deliberately no model: it is a large jsonb document an edit cannot change, so
 *  the client keeps the one `get` gave it and merges this over it. */
async function viewOf(tenantId: string, id: string) {
  const { live, view } = await configView(tenantId, visible(tenantId, id));
  return { ...view, live };
}

/** viewOf plus what only a page load or a model switch can change: the model, the option tables it names
 *  (value-help seeds, table-cell options; already resolved for this read), and whether the caller may edit
 *  it now (its quotation's turn). The quotation's step, moves and journey are the quotation's view. */
async function fullView(tenantId: string, id: string) {
  const { live, ...view } = await viewOf(tenantId, id);
  const m = live.model;
  const named = referencedTables(m.definition);
  const tables = Object.fromEntries(Object.entries(live.lookups.tables).filter(([k]) => named.has(k)));
  return { ...view, model: { id: m.id, name: m.name, definition: m.definition }, tables, canEdit: live.writable };
}

/** Write a block's content while its quotation is where `writableBlock` found it, stamping the quotation's
 *  `updated_at` in the same transaction (submit's stale-page check reads it). The block's own `updated_at` is
 *  the calculation's version (config-project.ts' recalculate). */
async function writeBlock(tenantId: string, id: string, w: Awaited<ReturnType<typeof writableBlock>>, set: PgUpdateSetSource<typeof configuration>) {
  await db.transaction(async (tx) => {
    await lockWritable(tx, tenantId, w.quotationId, w);
    await tx.update(configuration).set({ ...set, updatedAt: new Date() })
      .where(and(eq(configuration.id, id), eq(configuration.tenantId, tenantId)));
    await tx.update(quotation).set({ updatedAt: dbNow }).where(eq(quotation.id, w.quotationId));
  });
}

/** What a partial answer is: the view without `live` (server-side only). */
const partial = async (tenantId: string, id: string) => {
  const { live: _live, ...view } = await viewOf(tenantId, id);
  return view;
};

export const configsRouter = {
  // Members can list models (id + name only) to start a configuration; editing stays admin-only.
  models: configuratorProcedure
    .meta(openapi({ summary: "List the models", description: "Every model a configuration can be started from: id, name, and the author's description of what it configures." }))
    .handler(({ context }) =>
    db
      .select({ id: configModel.id, name: configModel.name, description: sql<string | null>`${configModel.definition}->>'description'` })
      .from(configModel)
      .where(eq(configModel.tenantId, context.tenantId))
      .orderBy(configModel.name),
  ),

  get: configuratorProcedure
    .meta(openapi({
      summary: "Read a configuration",
      description: "A configured block of a quotation as the process page shows it: its fields, the model, the form state of every parameter (value, options, visibility, requiredness, price badge), the option tables the model names (`tables`: the first rows of each, for drawing value helps and table cells), what is still `missing`, the candidates with their prices per batch quantity, the cost breakdown per batch quantity, and the messages (`issues`). A stale calculation is brought up to date first. Fill what `missing` lists with `configs.calculate`.",
    }))
    .input(z.object({ id: z.uuid().describe("The configuration's id") }))
    .handler(({ input, context }) => fullView(context.tenantId, input.id)),

  // The model switch, and nothing else: it wipes every input, so it stays a separate, deliberate
  // act. Every field the user fills is configs.calculate.
  update: configuratorProcedure
    .meta(openapi({
      summary: "Switch a configuration's model",
      description: "Point a configured block at another model. Every parameter value, batch quantity and table row starts over (a key only means something inside its own model); re-sending the current model changes nothing. Refused on a client's quotation, whose model was the client's pick. Answers what `configs.get` answers.",
    }))
    .input(z.object({ id: z.uuid().describe("The configuration's id"), modelId: z.uuid().describe("The model to switch to") }))
    .handler(async ({ input, context }) => {
      const w = await writableBlock(context.tenantId, input.id, staff(context.userId));
      if (w.fromPortal) throw new ORPCError("BAD_REQUEST", { message: t("REQUEST_MODEL_IS_CLIENTS") });
      const [cur] = await db
        .select({ modelId: configuration.modelId })
        .from(configuration)
        .where(and(eq(configuration.id, input.id), eq(configuration.tenantId, context.tenantId)))
        .limit(1);
      if (!cur) throw new ORPCError("NOT_FOUND");
      // loadModel also proves the model is this tenant's.
      if (cur.modelId !== input.modelId) {
        const model = await loadModel(context.tenantId, input.modelId);
        await writeBlock(context.tenantId, input.id, w, {
          modelId: model.id, entries: {}, batches: model.definition.batchDefaults, tables: {}, sources: {},
          // Candidates go with the inputs that produced them, or the page renders the old
          // model's assignments against the new definition.
          candidates: [], selection: null, calculatedAt: null,
        });
      }
      return fullView(context.tenantId, input.id);
    }),

  // Value help paging for a query-backed parameter (see queryTablePage).
  queryPage: configuratorProcedure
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
  similar: configuratorProcedure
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
  calculate: configuratorProcedure
    .meta(openapi({
      summary: "Fill in a configuration",
      description: "Write what changed — the block's name, parameter values (`set`), cleared parameters (`unset`), the batch quantities, whole tables — and answer the configuration as `configs.get` does, without the model. A field not named is left alone, so two clients editing different fields never overwrite each other. Refused with one message naming every problem: a key that is not a parameter, a read-only parameter, a value of the wrong type, a table or column the model does not declare, or a quotation that is not a draft or not the caller's to edit. Candidates are calculated once `missing` is empty; a calculation that cannot complete keeps the inputs and says why in `calculation`. Call with only the id to read the current state.",
    }))
    .input(z.object({
      id: z.uuid().describe("The configuration's id"),
      name: z.string().trim().min(1).optional().describe("Rename the block (its label on the quotation)"),
      ...PatchZ,
      // Not in PatchZ: the portal takes that, and a client never sets the supplier's margin.
      margin: z.number().min(0).lt(100).nullable().optional()
        .describe("This configuration's margin, in percent of the price (price = cost / (1 - margin/100)); null = the model's"),
      sources: SourcesZ.optional()
        .describe("Where each written value came from, by field key (a parameter, a table or `batches`): the exact text read off a file with its page, or the user's own words. Optional; the in-app assistant always sends it."),
    }))
    .handler(async ({ input, context }) => {
      const { id, name, sources, margin, ...patch } = input;
      const written = writtenOf(patch);
      for (const k of Object.keys(sources ?? {}))
        if (!(k in written)) throw new ORPCError("BAD_REQUEST", { message: t("SOURCES_NOT_WRITTEN", k) });
      const w = await writableBlock(context.tenantId, id, staff(context.userId));
      const engine = touchesEngine(patch) || margin !== undefined;
      // A broken rule, with nothing else missing, keeps the last calculation. The prices stay; the
      // rule is the message. Every other engine edit drops the candidates in this same write.
      let keep = false;
      if (engine) {
        const [row] = await db.select({
          modelId: configuration.modelId, name: configuration.name,
          batches: configuration.batches, entries: configuration.entries, tables: configuration.tables,
          margin: configuration.margin,
        }).from(configuration)
          .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
        const def = (await loadModel(context.tenantId, row!.modelId)).definition;
        const problems = patchProblems(def, patch, "internal");
        if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_ACCEPTED", problems.join("; ")) });
        defaultQuantities(def, patch);
        keep = await keepsCandidates(context.tenantId, row!, patch, { name });
      }
      if (engine || name !== undefined || sources !== undefined) {
        // Inputs and candidates move in ONE statement: a reader sees the old inputs with their
        // candidates or the new inputs with none, never a mismatched pair. A name feeds no figure,
        // so it keeps the candidates and the picks. A broken rule is the exception: the last
        // calculation stays.
        await writeBlock(context.tenantId, id, w, {
          ...patchColumns(patch, sources),
          ...(name !== undefined ? { name } : {}),
          ...(margin !== undefined ? { margin } : {}),
          ...(engine && !keep ? { candidates: [], selection: null, calculatedAt: null } : {}),
        });
      }
      return partial(context.tenantId, id);
    }),

  // Store the user's candidate/batch/override picks; totals are recomputed HERE against the live
  // model and lookups — client-sent numbers are never persisted. The FOR UPDATE below is the fence.
  select: configuratorProcedure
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
      const w = await writableBlock(context.tenantId, input.configId, staff(context.userId));
      // Lookups resolve outside the transaction: they can involve a round trip to the customer's
      // agent, and holding a row lock across that is how you get a pile of stuck writers.
      const [pre] = await db
        .select({ modelId: configuration.modelId, entries: configuration.entries, tables: configuration.tables, margin: configuration.margin })
        .from(configuration)
        .where(and(eq(configuration.id, input.configId), eq(configuration.tenantId, context.tenantId)))
        .limit(1);
      if (!pre) throw new ORPCError("NOT_FOUND");
      const { model, lookups } = await liveEngine(context.tenantId, pre);

      await db.transaction(async (tx) => {
        await lockWritable(tx, context.tenantId, w.quotationId, w);
        const [project] = await tx
          .select({ candidates: configuration.candidates, tables: configuration.tables })
          .from(configuration)
          .where(and(eq(configuration.id, input.configId), eq(configuration.tenantId, context.tenantId)))
          .for("update");
        if (!project) throw new ORPCError("NOT_FOUND");
        validateSelectionPairs(project.candidates, input.selection);
        // Pricing gate, result discarded: validateSelectionPairs proves the candidate/batch pairs
        // exist, but only computeOutputs proves they still price against today's cache — a price
        // line can vanish since the calculation. Let a DslError through here and it resurfaces when
        // the quotation is posted.
        applySelection(model.definition, lookups, project.candidates, input.selection, project.tables);
        await tx.update(configuration).set({ selection: input.selection })
          .where(and(eq(configuration.id, input.configId), eq(configuration.tenantId, context.tenantId)));
        await tx.update(quotation).set({ updatedAt: dbNow }).where(eq(quotation.id, w.quotationId));
      });
      return partial(context.tenantId, input.configId);
    }),
};
