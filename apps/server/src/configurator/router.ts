import { ORPCError } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { canWrite, db, configModel, configuration, DocLineZ, request } from "@confire/db";
import { staffAccessOf } from "../access/sap-access.ts";
import { engineBatches, engineRows, seedExtras } from "@confire/db/draft-lines";
import { agentRequester, DirectTransport } from "@confire/b1";
import { EntriesZ, historyFields, historyKey, LINES, referencedTables, type Entries, type Val } from "@confire/config-engine";
import { configuratorProcedure, requireSap } from "../orpc/base.ts";
import { queryRowOf } from "./lookups.ts";
import { ensureFresh, rowCache } from "../masterdata/masterdata-sync.ts";
import { scoreRows } from "./similarity.ts";
import {
  configVisible, keepsCandidates, linesOf, linesPatch, loadModel, masterdataRows, notConfigurable, QueryPageZ, queryTablePage,
  calculateProject, ownedBy, writableConfig, writeConfig, type EditBuffer,
} from "./config-project.ts";
import { PatchZ, SourcesZ, patchColumns, patchProblems, touchesEngine, writtenOf, type InputPatch } from "./config-patch.ts";
import { configView } from "./config-view.ts";
import { dbNow, lockRequest, type Actor } from "../lifecycle/lifecycle.ts";
import { agentTarget } from "../sap/b1.ts";
import { t } from "../platform/i18n/index.ts";
// A configuration, as staff work it (spec 2026-12-07-configure-lines-design.md §5.4): one model's run over some
// quotation lines on its quote item. Made from the create form before its quotation exists (`create`), its lines
// kept in step by whoever holds them (`calculate`'s `lines`), linked to its quotation at posting
// (quotations/post.ts). A request's is the customer's while private (writableConfig); a quotation's nobody's. The
// engine lives in config-project.ts, shared with the portal process.
// Trust model: the server is the one source of every figure. The page sends what the user changed
// and draws the view it gets back (config-view.ts); the engine runs in the browser only in the model
// builder's preview of an unsaved model.
//
// A configuration, as a client (the page, or an MCP client) walks it: create → calculate until `missing` is
// empty → select one design. Alongside: queryPage to search a value help's options, similar for history.

const visible = configVisible;
const staff = (userId: string): Actor => ({ userId, side: "internal" });
/** A configuration prices quotation lines: Read on SAP's Quotations, as every quotations procedure
 *  (sap-access.ts: Confire is the only fence), its writes included; posting checks Write (quotations/post.ts). */
const blockProcedure = configuratorProcedure.use(requireSap("read").adaptInput(() => "Quotations"));

/** An unposted configuration is kept 7 days, then swept when another is made.
 *  shortcut: no job runner; a scheduled sweep if the table grows. */
const UNPOSTED_DAYS = 7;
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

// Similarity help: rank cached historic rows against the live (unsaved) entries. `values` are
// the row's mapped param values, coerced to each param's type — what the Copy button applies.
async function searchSimilarRows(tenantId: string, configId: string, entries: Entries, lines?: Entries[]) {
  const [project] = await db
    .select({ modelId: configuration.modelId, tables: configuration.tables })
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
  await ensureFresh(tenantId, [source]);
  // ponytail: the whole history table per call; cache it keyed by source.changedAt if it profiles slow.
  const rows = (await rowCache(tenantId)("masterdata", source.id)) as Record<string, Val>[];
  const fields = historyFields(model.definition);
  const coerce = (key: string, v: Val): Val =>
    v === null ? null
    : fields.get(key)?.type === "number" ? (Number.isFinite(Number(v)) ? Number(v) : null)
    : fields.get(key)?.type === "boolean" ? (typeof v === "boolean" ? v : String(v).toLowerCase() === "true")
    : String(v);
  // One probe per line, each the parameters plus that line's fields as `lines.<Field>`.
  const probes = (lines ?? linesOf(project.tables)).map((l) =>
    ({ ...entries, ...Object.fromEntries(Object.entries(l).map(([k, v]) => [historyKey({ table: LINES, param: k }), v])) }));
  return {
    results: scoreRows(h, probes.length ? probes : [entries], rows).map((s) => ({
      score: s.score,
      line: probes.length ? s.probe : null,
      matches: s.matches,
      display: Object.fromEntries(h.display.map((c) => [c, s.row[c] ?? null])),
      values: Object.fromEntries(h.mappings.map((m) => [historyKey(m), coerce(historyKey(m), s.row[m.column] ?? null)])),
    })),
  };
}

const LinesZ = z.array(DocLineZ).min(1).max(500);

/** What every edit answers. Deliberately no model: it is a large jsonb document an edit cannot change, so
 *  the client keeps the one `get` gave it and merges this over it. */
async function viewOf(tenantId: string, id: string, preview?: EditBuffer) {
  const { live, view } = await configView(tenantId, visible(tenantId, id), undefined, preview);
  return { ...view, live };
}

/** viewOf plus what only a page load or a model switch can change: the model, the option tables it names
 *  (value-help seeds, table-cell options; already resolved for this read), and whether the caller may edit
 *  it now (its quotation's turn). The quotation's step, moves and journey are the quotation's view. */
async function fullView(tenantId: string, id: string, userId: string) {
  const { live, ...view } = await viewOf(tenantId, id);
  const m = live.model;
  const named = referencedTables(m.definition);
  const tables = Object.fromEntries(Object.entries(live.lookups.tables).filter(([k]) => named.has(k)));
  // A posted quotation's: staff with Write on Quotations, as writableConfig says.
  const canEdit = live.writable && (live.row.quotationId === null || canWrite(await staffAccessOf(tenantId, userId), "Quotations"));
  return { ...view, model: { id: m.id, name: m.name, definition: m.definition }, tables, canEdit };
}

/** What a partial answer is: the view without `live` (server-side only). */
const partial = async (tenantId: string, id: string, preview?: EditBuffer) => {
  const { live: _live, ...view } = await viewOf(tenantId, id, preview);
  return view;
};

const EditZ = z.object({
  id: z.uuid().describe("The configuration's id"),
  name: z.string().trim().min(1).optional().describe("Rename the configuration"),
  ...PatchZ,
  lines: z.array(DocLineZ).min(1).max(500).optional().describe("The configuration's regular quotation lines, in order, with SAP DocumentLine fields"),
  // Not in PatchZ: the portal takes that, and a client never sets the supplier's margin.
  margin: z.number().min(0).lt(100).nullable().optional()
    .describe("This configuration's margin, in percent of the price (price = cost / (1 - margin/100)); null = the model's"),
});
type EditInput = z.infer<typeof EditZ> & { sources?: z.infer<typeof SourcesZ> };

/** One edit written: what `calculate` writes, and the configurator's Save (`version`: the `updatedAt` its edit
 *  started from, a write since is CONFLICT). Inputs and candidates move in one statement. */
async function writeEdit(tenantId: string, userId: string, input: EditInput, version?: string) {
  const { id, name, sources, margin, lines, ...rest } = input;
  const written = writtenOf(rest);
  for (const k of Object.keys(sources ?? {}))
    if (!(k in written)) throw new ORPCError("BAD_REQUEST", { message: t("SOURCES_NOT_WRITTEN", k) });
  const w = await writableConfig(tenantId, id, staff(userId));
  const [row] = await db.select({
    modelId: configuration.modelId, name: configuration.name,
    batches: configuration.batches, entries: configuration.entries, tables: configuration.tables,
    margin: configuration.margin,
  }).from(configuration)
    .where(and(eq(configuration.id, id), eq(configuration.tenantId, tenantId))).limit(1);
  const def = (await loadModel(tenantId, row!.modelId)).definition;
  let patch: InputPatch = rest;
  if (lines) {
    const off = notConfigurable(def, lines);
    if (off.length) throw new ORPCError("BAD_REQUEST", { message: t("CONFIGURE_NOT_CONFIGURABLE", off.join(", "), def.pricing.quoteItemCode) });
    patch = { ...linesPatch(def, row!, engineRows(lines)), ...rest };
  }
  const engine = touchesEngine(patch) || margin !== undefined;
  // A broken rule, with nothing else missing, keeps the last calculation. The prices stay; the
  // rule is the message. Every other engine edit drops the candidates in this same write.
  let keep = false;
  if (engine) {
    const problems = patchProblems(def, patch, "internal");
    if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_ACCEPTED", problems.join("; ")) });
    keep = await keepsCandidates(tenantId, row!, patch, { name });
  }
  if (engine || name !== undefined || sources !== undefined) {
    // Inputs and candidates move in ONE statement: a reader sees the old inputs with their
    // candidates or the new inputs with none, never a mismatched pair. A name feeds no figure,
    // so it keeps the candidates and the picks. A broken rule is the exception: the last
    // calculation stays.
    await writeConfig(tenantId, id, w, {
      ...patchColumns(patch, sources),
      ...(name !== undefined ? { name } : {}),
      ...(margin !== undefined ? { margin } : {}),
      ...(engine && !keep ? { candidates: [], selection: null, calculatedAt: null } : {}),
    }, undefined, version);
  }
  return w;
}

/** Store the pick: an index into the stored candidates (one that is not there is refused), or none. */
async function writePick(tenantId: string, configId: string, userId: string, candidateIdx: number | null) {
  const w = await writableConfig(tenantId, configId, staff(userId));
  await db.transaction(async (tx) => {
    if (w.requestId !== null) await lockRequest(tx, tenantId, w.requestId, w.status);
    const [project] = await tx
      .select({ candidates: configuration.candidates })
      .from(configuration)
      .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId), ownedBy(w)))
      .for("update");
    if (!project) throw new ORPCError("CONFLICT", { message: t("REQUEST_STALE") });
    if (candidateIdx !== null && !project.candidates[candidateIdx])
      throw new ORPCError("BAD_REQUEST", { message: t("SELECTION_MISMATCH") });
    // Not the configuration's updated_at: that is the calculation's version, which a pick does not change.
    await tx.update(configuration).set({ selection: candidateIdx === null ? null : { candidateIdx } })
      .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId)));
    if (w.requestId !== null) await tx.update(request).set({ updatedAt: dbNow }).where(eq(request.id, w.requestId));
  });
}

export const configsRouter = {
  // Members can list models (id + name only) to start a configuration; editing stays admin-only.
  models: configuratorProcedure
    .meta(openapi({ summary: "List the models", description: "Every model a configuration can be started from: id, name, the author's description of what it configures, and its quote item (`quoteItemCode`): the item a quotation line is configured on." }))
    .handler(({ context }) =>
    db
      .select({
        id: configModel.id, name: configModel.name, description: sql<string | null>`${configModel.definition}->>'description'`,
        quoteItemCode: sql<string>`${configModel.definition}->'pricing'->>'quoteItemCode'`,
      })
      .from(configModel)
      .where(eq(configModel.tenantId, context.tenantId))
      .orderBy(configModel.name),
  ),

  create: blockProcedure
    .meta(openapi({
      summary: "Start a configuration",
      description: "Make a configuration of a model over quotation lines on the model's quote item (`lines`, SAP DocumentLine fields), before the quotation exists: posting the quotation links it. Without lines it makes one line (the quote item, quantity 1), answered as `line` for the caller to add to its quotation tagged `U_CF_Config` with `configId`. The extra batch quantities start from the model's defaults. Answers `configId`, `line` and what `configs.get` answers.",
    }))
    .input(z.object({
      modelId: z.uuid().describe("The model to configure"),
      lines: LinesZ.optional().describe("The quotation lines to configure together, all on the model's quote item"),
    }))
    .handler(async ({ input, context }) => {
      const model = await loadModel(context.tenantId, input.modelId);
      const quoteItem = model.definition.pricing.quoteItemCode;
      const off = notConfigurable(model.definition, input.lines ?? []);
      if (off.length) throw new ORPCError("BAD_REQUEST", { message: t("CONFIGURE_NOT_CONFIGURABLE", off.join(", "), quoteItem) });
      const name = input.lines ? undefined : await itemNameOf(context.tenantId, quoteItem);
      const line = { ItemCode: quoteItem, Quantity: 1, ...(name ? { ItemDescription: name } : {}) };
      const rows = engineRows(input.lines ?? [line]);
      const [row] = await db.transaction(async (tx) => {
        await tx.delete(configuration).where(and(eq(configuration.tenantId, context.tenantId), isNull(configuration.quotationId),
          isNull(configuration.requestId), lt(configuration.updatedAt, sql`now() - make_interval(days => ${UNPOSTED_DAYS})`)));
        return tx.insert(configuration).values({
          tenantId: context.tenantId, modelId: model.id, name: model.name, createdBy: context.userId,
          tables: { [LINES]: rows }, batches: seedExtras(model.definition.batchDefaults, engineBatches(rows, [])[0]!),
        }).returning({ id: configuration.id });
      });
      return { configId: row!.id, line, ...(await fullView(context.tenantId, row!.id, context.userId)) };
    }),

  get: blockProcedure
    .meta(openapi({
      summary: "Read a configuration",
      description: "A configured block of a quotation as the process page shows it: its fields, the model, the form state of every parameter (value, options, visibility, requiredness, price badge), the option tables the model names (`tables`: the first rows of each, for drawing value helps and table cells), what is still `missing`, the candidates with their prices per batch quantity, the cost breakdown per batch quantity, and the messages (`issues`). A stale calculation is brought up to date first. Fill what `missing` lists with `configs.calculate`.",
    }))
    .input(z.object({ id: z.uuid().describe("The configuration's id") }))
    .handler(({ input, context }) => fullView(context.tenantId, input.id, context.userId)),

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
  similar: blockProcedure
    .meta(openapi({
      summary: "Find similar past documents",
      description: "Rank the model's history rows against the given parameter values, best first. A quotation line field is keyed `lines.<Field>`; each of the configuration's lines (or `lines`, by SAP field name) is one probe, and a past row matches the parameters together with whichever line it fits best — its index is the result's `line`. Each result's `values` uses the same keys: a parameter's can be written back with `configs.calculate`'s `set`.",
    }))
    .input(z.object({
      id: z.uuid().describe("The configuration's id"),
      entries: EntriesZ.describe("The parameter values to match, by key"),
      // Capped: every history row is scored against every line.
      lines: z.array(EntriesZ).max(500).optional().describe("The lines to match instead of the configuration's own, by SAP field name"),
    }))
    .handler(({ input, context }) => searchSimilarRows(context.tenantId, input.id, input.entries, input.lines)),

  // One edit is one call: write what changed and answer the view it produced. The page sends a
  // commit at once (a field's change, a pick, a row), one call in flight; there is no timer.
  calculate: blockProcedure
    .meta(openapi({
      summary: "Fill in a configuration",
      description: "Write what changed — the name, parameter values (`set`), cleared parameters (`unset`), the extra quantities (`batches`), whole calculation tables, the configuration's quotation lines (`lines`, its whole set, as the quotation now holds them) — and answer the configuration as `configs.get` does, without the model. A field not named is left alone, so two clients editing different fields never overwrite each other. Refused with one message naming every problem: a key that is not a parameter, a read-only parameter, a value of the wrong type, a table or column the model does not declare, a line not on the model's quote item, or a configuration not the caller's to edit (a posted quotation's, or a customer's request not sent). Candidates are calculated once `missing` is empty; a calculation that cannot complete keeps the inputs and says why in `calculation`. Call with only the id to read the current state.",
    }))
    .input(EditZ.extend({
      sources: SourcesZ.optional()
        .describe("Where each written value came from, by field key (a parameter, a table or `batches`): the exact text read off a file with its page, or the user's own words. Optional; the in-app assistant always sends it."),
    }))
    .handler(async ({ input, context }) => {
      await writeEdit(context.tenantId, context.userId, input);
      return partial(context.tenantId, input.id);
    }),

  /** The configurator's Edit (document-lines-edit spec §6.6): the edit so far laid over the stored configuration,
   *  propagated and calculated in memory, answered as `calculate` answers — nothing written. */
  preview: blockProcedure
    .input(EditZ.extend({ pick: z.number().int().min(0).nullable().optional() }))
    .handler(async ({ input, context }) => {
      const { id, lines, ...buffer } = input;
      await writableConfig(context.tenantId, id, staff(context.userId));
      const [row] = await db.select({ modelId: configuration.modelId }).from(configuration)
        .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
      const problems = patchProblems((await loadModel(context.tenantId, row!.modelId)).definition, buffer, "internal");
      if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_ACCEPTED", problems.join("; ")) });
      return partial(context.tenantId, id, { ...buffer, ...(lines ? { lines: engineRows(lines) } : {}) });
    }),

  /** The configurator's Save: the edit's inputs and its pick stored together, if nothing wrote the configuration
   *  since `version` (its `project.updatedAt` when the edit began; else CONFLICT). The pick lands on the
   *  calculation the new inputs make. */
  save: blockProcedure
    .input(EditZ.extend({ version: z.string().min(1), pick: z.number().int().min(0).nullable().optional() }))
    .handler(async ({ input, context }) => {
      const { version, pick, ...edit } = input;
      await writeEdit(context.tenantId, context.userId, edit, version);
      if (pick !== undefined) {
        await calculateProject(context.tenantId, input.id);
        await writePick(context.tenantId, input.id, context.userId, pick);
      }
      return partial(context.tenantId, input.id);
    }),

  // The pick is an index into the stored candidates; what it prices is read off them (draft-lines.ts priceLines).
  select: blockProcedure
    .meta(openapi({
      summary: "Pick the design to quote",
      description: "Store which candidate (design) the configuration quotes: an index into `candidates.rows` of the current calculation, or null to unpick. A lone candidate needs no pick. Answers what `configs.calculate` answers.",
    }))
    .input(z.object({
      configId: z.uuid().describe("The configuration's id"),
      candidateIdx: z.number().int().min(0).nullable().describe("Index into the view's candidates.rows, or null"),
    }))
    .handler(async ({ input, context }) => {
      await writePick(context.tenantId, input.configId, context.userId, input.candidateIdx);
      return partial(context.tenantId, input.configId);
    }),
};
