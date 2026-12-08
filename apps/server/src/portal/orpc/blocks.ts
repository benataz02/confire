import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, configModel, configuration, quotation, request } from "@confire/db";
import { formState, referencedTables } from "@confire/config-engine";
import { portalBuyerProcedure, portalMemberProcedure, requirePortalConfigurator } from "./base.ts";
import { declaresWhere, toPortalForm, toPortalLookups, toPortalModelDef, toPortalPage, toPortalPrices, toPortalRows } from "../projection.ts";
import { fencedRequest } from "../../lifecycle/lifecycle.ts";
import { actorOf, proof, type Seat } from "../proof.ts";
import { lastSubmitted } from "./requests.ts";
import {
  batchesOf, keepsCandidates, linesOf, liveProject, loadModel, QueryPageZ, queryTablePage, writableConfig, writeConfig,
  type EditBuffer,
} from "../../configurator/config-project.ts";
import { PatchZ, patchColumns, patchProblems, touchesEngine, type InputPatch } from "../../configurator/config-patch.ts";
import { t } from "../../platform/i18n/index.ts";

// The customer's configurations (spec §7.1; configure-lines spec §5.8): a configured line of its request, which it
// edits while the request is private, or of a quotation posted from one, read-only. The projection of the model,
// form and lookups is the fence (projection.ts): never a candidate.

const configuratorReads = portalMemberProcedure.use(requirePortalConfigurator);
const configuratorWrites = portalBuyerProcedure.use(requirePortalConfigurator);

/** Where a configuration belongs, fenced for the customer: its request by the CardCode its creation locked, its
 *  quotation by a live SAP read (`proof`). One of neither is staff's: never a customer's. */
async function ownerOf(c: Seat, configId: string): Promise<{ requestId: string } | { docEntry: number; quotationId: string }> {
  const [b] = await db.select({ requestId: configuration.requestId, quotationId: configuration.quotationId }).from(configuration)
    .where(and(eq(configuration.id, configId), eq(configuration.tenantId, c.tenantId))).limit(1);
  if (b?.requestId) {
    const [r] = await db.select().from(request).where(and(eq(request.id, b.requestId), eq(request.tenantId, c.tenantId))).limit(1);
    fencedRequest(r, actorOf(c));
    return { requestId: b.requestId };
  }
  if (!b?.quotationId) throw new ORPCError("NOT_FOUND");
  const { side } = await proof(c, { id: b.quotationId });
  return { quotationId: b.quotationId, docEntry: side!.b1DocEntry! };
}

/**
 * A configuration as the portal configurator draws it (spec §7.1). Its request or quotation is fenced first. The
 * read brings a stale calculation up to date while the customer may write it (liveProject). `prices`: an
 * indicative model's figures — live while the customer edits, then those it sent; none once posted (the quotation
 * shows SAP's).
 */
async function blockPayload(c: Seat, configId: string, preview?: EditBuffer) {
  const owner = await ownerOf(c, configId);
  const live = await liveProject(c.tenantId, and(eq(configuration.id, configId), eq(configuration.tenantId, c.tenantId))!, "external", undefined, preview);
  const { row, model, lookups, prop, writable } = live;
  const def = model.definition;
  const indicative = model.portalPricing === "indicative";
  const form = toPortalForm(formState(def, lookups, prop, row.tables), indicative);
  // A failed calculation's message is the engine's (a formula's error) unless no candidate fits the inputs.
  const calc = live.calculation;
  return {
    block: {
      id: row.id, name: row.name, modelId: row.modelId, entries: row.entries, batches: row.batches,
      tables: toPortalRows(def, row.tables), calculatedAt: row.calculatedAt, updatedAt: row.updatedAt,
    },
    /** what it is a line of: the request's page or the quotation's */
    owner: "requestId" in owner ? { requestId: owner.requestId } : { docEntry: owner.docEntry },
    /** the quantities priced: the lines' own, then the extras; one line: quantities, several: multipliers */
    batches: batchesOf(row),
    lineCount: linesOf(row.tables).length,
    model: { id: model.id, name: model.name, portalPricing: model.portalPricing, definition: toPortalModelDef(def) },
    canEdit: writable,
    form,
    lookups: toPortalLookups(def, form, lookups),
    missing: live.missing,
    prices: !indicative || !("requestId" in owner) ? null
      : writable ? toPortalPrices(row.candidates, batchesOf(row)) : (await lastSubmitted(owner.requestId))?.prices?.[row.id] ?? null,
    calcError: calc.state !== "failed" ? null : calc.noSolution ? calc.message ?? null : t("QUOTE_CONFIG_UNPRICED"),
  };
}

const BlockZ = z.object({ id: z.uuid() });
const NameZ = z.string().trim().min(1).max(200);

/** One edit of the customer's written: its inputs, emptying the candidates in the same statement (a broken rule
 *  keeps the last calculation), and its name. `version`: the Save's check that nothing wrote it since. */
async function writeBlock(c: Seat, id: string, patch: InputPatch, o: { name?: string; version?: string } = {}) {
  const w = await writableConfig(c.tenantId, id, actorOf(c));
  const engine = touchesEngine(patch);
  let keep = false;
  if (engine) {
    const [stored] = await db.select({
      modelId: configuration.modelId, name: configuration.name, batches: configuration.batches,
      entries: configuration.entries, tables: configuration.tables, margin: configuration.margin,
    }).from(configuration).where(and(eq(configuration.id, id), eq(configuration.tenantId, c.tenantId))).limit(1);
    const def = (await loadModel(c.tenantId, stored!.modelId)).definition;
    const problems = patchProblems(def, patch, "external");
    if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_EDITABLE", problems.join("; ")) });
    keep = await keepsCandidates(c.tenantId, stored!, patch);
  }
  if (!engine && o.name === undefined) return;
  await writeConfig(c.tenantId, id, w, {
    ...(engine ? patchColumns(patch) : {}), ...(o.name !== undefined ? { name: o.name } : {}),
    ...(engine && !keep ? { candidates: [], selection: null, calculatedAt: null } : {}),
  }, undefined, o.version);
}

export const blocksRouter = {
  get: configuratorReads.input(BlockZ).handler(({ input, context }) => blockPayload(context, input.id)),

  /** The configuration's label. */
  update: configuratorWrites.input(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200) }))
    .handler(async ({ input, context }) => {
      const w = await writableConfig(context.tenantId, input.id, actorOf(context));
      await writeConfig(context.tenantId, input.id, w, { name: input.name });
      return blockPayload(context, input.id);
    }),

  /** One edit is one call (§7.1): write what changed, emptying the candidates in the same statement, and answer
   *  the payload — which calculates once the inputs are complete. A broken rule keeps the last calculation. */
  calculate: configuratorWrites.input(z.object({ id: z.uuid(), ...PatchZ })).handler(async ({ input, context }) => {
    const { id, ...patch } = input;
    await writeBlock(context, id, patch);
    return blockPayload(context, id);
  }),

  /** The configurator's Edit (document-lines-edit spec §6.6): the edit so far laid over the stored configuration and
   *  calculated in memory, answered as `calculate` answers (the projection is the fence) — nothing written. */
  preview: configuratorWrites.input(z.object({ id: z.uuid(), name: NameZ.optional(), ...PatchZ })).handler(async ({ input, context }) => {
    const { id, ...buffer } = input;
    await writableConfig(context.tenantId, id, actorOf(context));
    const [stored] = await db.select({ modelId: configuration.modelId }).from(configuration)
      .where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
    const problems = patchProblems((await loadModel(context.tenantId, stored!.modelId)).definition, buffer, "external");
    if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_EDITABLE", problems.join("; ")) });
    return blockPayload(context, id, buffer);
  }),

  /** The configurator's Save: the edit stored in one write, if nothing wrote the configuration since `version` (its
   *  `block.updatedAt` when the edit began; else CONFLICT). */
  save: configuratorWrites.input(z.object({ id: z.uuid(), version: z.string().min(1), name: NameZ.optional(), ...PatchZ }))
    .handler(async ({ input, context }) => {
      const { id, version, name, ...patch } = input;
      await writeBlock(context, id, patch, { name, version });
      return blockPayload(context, id);
    }),

  /** Value help (§7.1): a table the model names, of a model the customer may use — published, or the model of a
   *  configuration on one of its company's requests or quotations (unpublishing never breaks one). Hidden columns
   *  out. */
  queryPage: configuratorReads.input(QueryPageZ).handler(async ({ input, context }) => {
    const model = await loadModel(context.tenantId, input.modelId);
    const own = model.portal || (await db.select({ id: configuration.id }).from(configuration)
      .leftJoin(request, eq(request.id, configuration.requestId))
      .leftJoin(quotation, eq(quotation.id, configuration.quotationId))
      .where(and(eq(configuration.modelId, model.id), eq(configuration.tenantId, context.tenantId),
        sql`coalesce(${request.cardCode}, ${quotation.cardCode}) = ${context.cardCode}`)).limit(1)).length > 0;
    if (!own || !referencedTables(model.definition).has(input.table)) throw new ORPCError("NOT_FOUND");
    // Only a filter the model declares: a free one on a column the portal hides would answer, row count by row
    // count, what that column holds.
    if (input.where && !declaresWhere(model.definition, input.table, input.where)) throw new ORPCError("NOT_FOUND");
    return toPortalPage(model.definition, input.table, await queryTablePage(context.tenantId, input));
  }),
};

/** The catalog (D21): every published model, for every company on the tenant. */
export const modelsRouter = {
  list: configuratorReads.handler(({ context }) =>
    db.select({
      id: configModel.id, name: configModel.name, portalPricing: configModel.portalPricing,
      description: sql<string | null>`${configModel.definition}->>'description'`,
      // the item a configured line of it is on
      quoteItemCode: sql<string>`${configModel.definition}->'pricing'->>'quoteItemCode'`,
    })
      .from(configModel)
      .where(and(eq(configModel.tenantId, context.tenantId), eq(configModel.portal, true)))
      .orderBy(configModel.name)),
};
