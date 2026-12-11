import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, configModel, configuration, request, RequestLineZ, type RequestLine } from "@confire/db";
import { formState, referencedTables } from "@confire/config-engine";
import { portalBuyerProcedure, portalMemberProcedure, requirePortalConfigurator } from "./base.ts";
import { declaresWhere, toPortalForm, toPortalLookups, toPortalModelDef, toPortalPage, toPortalPrices, toPortalRows } from "../projection.ts";
import { fencedRequest } from "../../lifecycle/lifecycle.ts";
import { actorOf, proveQuotation, type Seat } from "../proof.ts";
import { lastSubmitted } from "./requests.ts";
import {
  batchesOf, createDraft, keepsCandidates, linesOf, linesPatch, liveProject, loadModel, notConfigurable, QueryPageZ, queryTablePage,
  writableConfig, writeConfig, type EditBuffer,
} from "../../configurator/config-project.ts";
import { engineRows } from "@confire/db/draft-lines";
import { PatchZ, patchColumns, patchProblems, touchesEngine, type InputPatch } from "../../configurator/config-patch.ts";
import { t } from "../../platform/i18n/index.ts";

// The customer's configurations (spec §7.1; configure-lines spec §5.8): a draft its request form made (Configure,
// `create`) until the form's Save links it, a configured line of its request, which it edits while the request is
// a draft, read-only once posted (SAP's quotation then). The projection of the model, form and lookups is the fence
// (projection.ts): never a candidate.

const configuratorReads = portalMemberProcedure.use(requirePortalConfigurator);
const configuratorWrites = portalBuyerProcedure.use(requirePortalConfigurator);

/** Where a configuration belongs, fenced for the customer: its request by the CardCode its creation locked
 *  (`posted`: on SAP's quotation now), a staff-made SAP quotation's by a live SAP read (`proveQuotation`), a draft by
 *  its company and creator (`draft`). Any other draft is staff's or another seat's: never this customer's. */
async function ownerOf(c: Seat, configId: string): Promise<{ requestId: string; posted: boolean } | { docEntry: number } | { draft: true }> {
  const [b] = await db.select({
    requestId: configuration.requestId, b1DocEntry: configuration.b1DocEntry, b1Company: configuration.b1Company,
    cardCode: configuration.cardCode, createdBy: configuration.createdBy,
  }).from(configuration).where(and(eq(configuration.id, configId), eq(configuration.tenantId, c.tenantId))).limit(1);
  if (b?.requestId) {
    const [r] = await db.select().from(request).where(and(eq(request.id, b.requestId), eq(request.tenantId, c.tenantId))).limit(1);
    fencedRequest(r, actorOf(c));
    return { requestId: b.requestId, posted: b.b1DocEntry !== null };
  }
  if (b && b.b1DocEntry === null && b.cardCode === c.cardCode && b.createdBy === c.user.id) return { draft: true };
  if (b?.b1DocEntry == null) throw new ORPCError("NOT_FOUND");
  await proveQuotation(c, b.b1Company, b.b1DocEntry);
  return { docEntry: b.b1DocEntry };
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
    /** what it is a line of: the request's page or the quotation's; none for a draft (its form's) */
    owner: "requestId" in owner ? { requestId: owner.requestId } : "docEntry" in owner ? { docEntry: owner.docEntry } : null,
    /** the quantities priced: the lines' own, then the extras; one line: quantities, several: multipliers */
    batches: batchesOf(row),
    lineCount: linesOf(row.tables).length,
    model: { id: model.id, name: model.name, portalPricing: model.portalPricing, definition: toPortalModelDef(def) },
    canEdit: writable,
    form,
    lookups: toPortalLookups(def, form, lookups),
    missing: live.missing,
    prices: !indicative || "docEntry" in owner || ("posted" in owner && owner.posted) ? null
      : writable || !("requestId" in owner) ? toPortalPrices(row.candidates, batchesOf(row))
      : (await lastSubmitted(owner.requestId))?.prices?.[row.id] ?? null,
    calcError: calc.state !== "failed" ? null : calc.noSolution ? calc.message ?? null : t("QUOTE_CONFIG_UNPRICED"),
  };
}

const BlockZ = z.object({ id: z.uuid() });
const LinesZ = z.array(RequestLineZ).min(1).max(500);
const NameZ = z.string().trim().min(1).max(200);

/** One edit of the customer's written: its inputs, emptying the candidates in the same statement (a broken rule
 *  keeps the last calculation), and its name. `lines`: its form's lines for it, as the form holds them now.
 *  `version`: the Save's check that nothing wrote it since. */
async function writeBlock(c: Seat, id: string, edit: InputPatch, o: { name?: string; version?: string; lines?: RequestLine[] } = {}) {
  const w = await writableConfig(c.tenantId, id, actorOf(c));
  let patch = edit;
  let keep = false;
  if (touchesEngine(patch) || o.lines) {
    const [stored] = await db.select({
      modelId: configuration.modelId, name: configuration.name, batches: configuration.batches,
      entries: configuration.entries, tables: configuration.tables, margin: configuration.margin,
    }).from(configuration).where(and(eq(configuration.id, id), eq(configuration.tenantId, c.tenantId))).limit(1);
    const def = (await loadModel(c.tenantId, stored!.modelId)).definition;
    if (o.lines) {
      const off = notConfigurable(def, o.lines);
      if (off.length) throw new ORPCError("BAD_REQUEST", { message: t("CONFIGURE_NOT_CONFIGURABLE", off.join(", "), def.pricing.quoteItemCode) });
      patch = { ...linesPatch(def, stored!, engineRows(o.lines)), ...patch };
    }
    const problems = patchProblems(def, patch, "external");
    if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_EDITABLE", problems.join("; ")) });
    keep = await keepsCandidates(c.tenantId, stored!, patch);
  }
  const engine = touchesEngine(patch);
  if (!engine && o.name === undefined) return;
  await writeConfig(c.tenantId, id, w, {
    ...(engine ? patchColumns(patch) : {}), ...(o.name !== undefined ? { name: o.name } : {}),
    ...(engine && !keep ? { candidates: [], selection: null, calculatedAt: null } : {}),
  }, undefined, o.version);
}

export const blocksRouter = {
  get: configuratorReads.input(BlockZ).handler(({ input, context }) => blockPayload(context, input.id)),

  /** Configure on the request form (configure-lines spec §5.3): a draft of a published model over the form's `lines`
   *  (all on its quote item), the seat's until the form's Save links it; without lines, one new line of the model's
   *  item (`line`) for the form to add. */
  create: configuratorWrites
    .input(z.object({ modelId: z.uuid(), lines: LinesZ.optional() }))
    .handler(async ({ input, context }) => {
      const model = await loadModel(context.tenantId, input.modelId);
      if (!model.portal) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
      return createDraft(context.tenantId, actorOf(context), model, input.lines);
    }),

  /** One edit is one call (§7.1): write what changed, emptying the candidates in the same statement, and answer
   *  the payload — which calculates once the inputs are complete. A broken rule keeps the last calculation.
   *  `lines`: the configuration's lines as its form holds them now (the form sends them before opening it). */
  calculate: configuratorWrites.input(z.object({ id: z.uuid(), lines: LinesZ.optional(), ...PatchZ })).handler(async ({ input, context }) => {
    const { id, lines, ...patch } = input;
    await writeBlock(context, id, patch, { lines });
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
   *  configuration on one of its company's requests (posted or not) or drafts (unpublishing never breaks one). Hidden columns
   *  out. */
  queryPage: configuratorReads.input(QueryPageZ).handler(async ({ input, context }) => {
    const model = await loadModel(context.tenantId, input.modelId);
    const own = model.portal || (await db.select({ id: configuration.id }).from(configuration)
      .leftJoin(request, eq(request.id, configuration.requestId))
      .where(and(eq(configuration.modelId, model.id), eq(configuration.tenantId, context.tenantId),
        sql`coalesce(${request.cardCode}, ${configuration.cardCode}) = ${context.cardCode}`)).limit(1)).length > 0;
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
