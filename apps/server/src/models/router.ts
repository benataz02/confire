import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, desc, eq, inArray, max, ne, sql } from "drizzle-orm";
import { db, configModel, configModelVersion, configuration, user } from "@confire/db";
import { applyModelPatch, checkModel, isEmptyPatch, ModelDefZ, ModelPatchZ, syncTables, type Issue, type KnownTable, type LineFields, type ModelDef, type ModelPatch } from "@confire/config-engine";
import type { B1EntitySchema } from "@confire/b1";
import { configuratorAdminProcedure } from "../orpc/base.ts";
import { knownTables, resolveLookups } from "../configurator/lookups.ts";
import { masterdataRows } from "../configurator/config-project.ts";
import { ensureFresh, rowCache } from "../masterdata/masterdata-sync.ts";
import { ensurePriceList, priceListOf } from "../configurator/price-list.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { copyName } from "../platform/copy-name.ts";
import { t } from "../platform/i18n/index.ts";
import { entry } from "../sap/sap-cache.ts";
import { entitySchema } from "../entities/entity-meta.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { addModelVersion } from "./model-versions.ts";

// Admin-only configurator model builder API. save is the gate: a model that passes
// ModelDefZ + checkModel here can never produce a parse/unknown-ref error at runtime.

/** SAP's Quotations DocumentLines fields, what a formula's `lines_<Field>` may name: the cached schema (stale is
 *  fine: SAP's line fields change with a UDF, rarely), else one read through the agent, else none.
 *  shortcut: a save with SAP down checks no line field; refuse instead if a typo ever gets through. */
export async function lineFieldsOf(tenantId: string): Promise<LineFields | undefined> {
  let schema = (await entry<B1EntitySchema>(tenantId, "schema", "Quotations"))?.data ?? undefined;
  if (!schema) {
    try {
      const { b1 } = await tenantConnector(tenantId);
      schema = await viaB1(() => entitySchema(tenantId, b1, "Quotations"));
    } catch {
      return undefined;
    }
  }
  const lines = schema.fields.find((f) => f.name === "DocumentLines")?.fields;
  if (!lines) return undefined;
  return new Map(lines.map((f) => [f.name, {
    type: f.kind === "number" ? "number" as const : f.kind === "boolean" ? "boolean" as const : "string" as const, label: f.label ?? f.name,
  }]));
}

/** The tenant's rules on top of checkModel: one model per quote item (a configured line's item names its model),
 *  and its formulas' line fields SAP's. `self`: the model being saved, whose own item is no clash. */
async function tenantGate(tenantId: string, slug: string, definition: ModelDef, known: KnownTable[], self?: string): Promise<Issue[]> {
  const code = definition.pricing?.quoteItemCode?.trim() ?? "";
  const [taken] = code ? await db.select({ name: configModel.name }).from(configModel).where(and(
    eq(configModel.tenantId, tenantId), ...(self ? [ne(configModel.id, self)] : []),
    sql`upper(trim(${configModel.definition}->'pricing'->>'quoteItemCode')) = ${code.toUpperCase()}`,
  )).limit(1) : [];
  return [
    ...checkModel(definition, known, slug, await lineFieldsOf(tenantId)),
    ...(taken ? [{ path: "pricing.quoteItemCode", message: t("MODEL_QUOTE_ITEM_TAKEN", code, taken.name) }] : []),
  ];
}

/** models.save/create reject an invalid definition with BAD_REQUEST + data.issues (span Issues). */
async function assertValid(tenantId: string, slug: string, definition: ModelDef, known: KnownTable[], self?: string) {
  const issues = await tenantGate(tenantId, slug, definition, known, self);
  if (issues.length) throw new ORPCError("BAD_REQUEST", { message: t("MODEL_HAS_ERRORS"), data: { issues } });
}

/** `parameters.2.defaultExpr` as checkModel writes it: `parameters[2].defaultExpr`. */
const issuePath = (path: PropertyKey[]) =>
  path.reduce<string>((out, k) => (typeof k === "number" ? `${out}[${k}]` : out ? `${out}.${String(k)}` : String(k)), "");

/** Everything the save gate would say of a draft, at once: ModelDefZ's refusals, then checkModel's.
 *  A draft may fail the schema (a new model's empty quote item); checkModel takes it unparsed, as the
 *  builder's own check does. */
async function gateIssues(tenantId: string, slug: string, definition: ModelDef, known: KnownTable[], self?: string): Promise<Issue[]> {
  const parsed = ModelDefZ.safeParse(definition);
  const schema = parsed.success ? [] : parsed.error.issues.map((i) => ({ path: issuePath(i.path), message: i.message }));
  return [...schema, ...await tenantGate(tenantId, slug, definition, known, self)];
}

/** A patch to a draft rather than to a save: what a draft may hold, a new model's empty quote item
 *  included — the save gate (ModelPatchZ on models.save) still refuses it, and `check` reports it. */
export const DraftPatchZ = ModelPatchZ.extend({
  pricing: ModelDefZ.shape.pricing.extend({ quoteItemCode: z.string() }).optional(),
});

/** The customer portal's columns beside the definition: optional on a save, defaulted on a create. */
const PortalZ = {
  portal: z.boolean().optional(),
  portalPricing: z.enum(["indicative", "request"]).optional(),
};

const MODEL_FIELDS: SqlFields = {
  name: { col: configModel.name, kind: "string" },
  updatedAt: { col: configModel.updatedAt, kind: "date" },
};

export const modelsRouter = {
  /** One page of the models list for a saved view. */
  rows: configuratorAdminProcedure.input(ListPageZ).handler(async ({ input, context }) => {
    const { where, orderBy } = compileQuery(MODEL_FIELDS, input.query);
    const raw = await db
      .select({ id: configModel.id, name: configModel.name, updatedAt: configModel.updatedAt, _total: TOTAL })
      .from(configModel)
      .where(and(eq(configModel.tenantId, context.tenantId), where))
      // `id` last so the order is total — OFFSET paging over a non-unique sort duplicates and skips
      // rows between pages.
      .orderBy(...orderBy, configModel.name, configModel.id)
      .limit(input.top)
      .offset(input.skip ?? 0);
    return listPage(raw, input.top, input.skip);
  }),

  get: configuratorAdminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    const [row] = await db
      .select()
      .from(configModel)
      .where(and(eq(configModel.id, input.id), eq(configModel.tenantId, context.tenantId)))
      .limit(1);
    if (!row) throw new ORPCError("NOT_FOUND");
    return row;
  }),

  /** The save gate on a draft, and on a patch laid over it: what the assistant's model tools check
   *  an edit with before the builder applies it (spec 2026-11-13-model-assistant-design.md §4). `added`
   *  is the patch's own problems — matched by message, since an insertion shifts paths. Writes nothing. */
  check: configuratorAdminProcedure
    .input(z.object({ definition: z.record(z.string(), z.unknown()), patch: DraftPatchZ.optional(), id: z.uuid().optional() }))
    .handler(async ({ input, context }) => {
      const known = knownTables(await masterdataRows(context.tenantId));
      const base = input.definition as unknown as ModelDef;
      const definition = input.patch ? applyModelPatch(base, input.patch as ModelPatch) : base;
      const gate = (d: ModelDef) => gateIssues(context.tenantId, context.tenantSlug, d, known, input.id);
      const issues = await gate(definition);
      const had = new Set((input.patch ? await gate(base) : issues).map((i) => i.message));
      return { definition, issues, added: issues.filter((i) => !had.has(i.message)) };
    }),

  /** A model's first save: there is nothing stored to diff against yet. RETURNING the whole row so
   *  the builder seeds models.get for the page it moves to instead of fetching it back. */
  create: configuratorAdminProcedure
    .input(z.object({ definition: ModelDefZ, ...PortalZ }))
    .handler(async ({ input, context }) => {
      await assertValid(context.tenantId, context.tenantSlug, input.definition, knownTables(await masterdataRows(context.tenantId)));
      const ins = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(configModel)
          .values({
            tenantId: context.tenantId, name: input.definition.name, definition: input.definition,
            portal: input.portal, portalPricing: input.portalPricing,
          })
          .returning();
        await addModelVersion(tx, {
          tenantId: context.tenantId, modelId: row!.id, kind: "create", definition: row!.definition,
          portal: row!.portal, portalPricing: row!.portalPricing, savedBy: context.userId,
        });
        return row!;
      });
      // The model's prices start filling now, off the save's path (price-list.ts).
      ensurePriceList(context.tenantId, priceListOf(input.definition));
      return ins;
    }),

  /** What changed since the builder's last save (`diffModel`), laid over the stored definition under
   *  a row lock, so a concurrent save of other items is merged rather than overwritten. The gate
   *  runs on the merged model: that is what is stored. The portal columns (spec D15, D21) ride
   *  along when they changed, but only a definition change moves `updatedAt`: it is what makes a
   *  stored calculation stale, and publishing cannot change one. Unpublishing hides the model from
   *  the catalog; projects already created from it keep working. */
  save: configuratorAdminProcedure
    // restoredFrom: the version the builder loaded before this save (a restore is an ordinary save,
    // spec 2026-11-13). Only a label on the version, but an audit label, so it must name one.
    .input(z.object({ id: z.uuid(), patch: ModelPatchZ, ...PortalZ, restoredFrom: z.number().int().positive().optional() }))
    .handler(async ({ input, context }) => {
      const known = knownTables(await masterdataRows(context.tenantId));
      const portal = {
        ...(input.portal === undefined ? {} : { portal: input.portal }),
        ...(input.portalPricing === undefined ? {} : { portalPricing: input.portalPricing }),
      };
      const saved = await db.transaction(async (tx) => {
        const fence = and(eq(configModel.id, input.id), eq(configModel.tenantId, context.tenantId));
        const [row] = await tx.select({
          definition: configModel.definition, updatedAt: configModel.updatedAt,
          portal: configModel.portal, portalPricing: configModel.portalPricing,
        }).from(configModel).where(fence).for("update");
        if (!row) throw new ORPCError("NOT_FOUND");
        if (input.restoredFrom !== undefined) {
          const [from] = await tx.select({ version: configModelVersion.version }).from(configModelVersion)
            .where(and(eq(configModelVersion.modelId, input.id), eq(configModelVersion.version, input.restoredFrom)));
          if (!from) throw new ORPCError("BAD_REQUEST", { message: t("MODEL_VERSION_UNKNOWN", input.restoredFrom) });
        }
        // The stored definition already passed the gate: a portal-only save does not run it again.
        const changed = !isEmptyPatch(input.patch);
        const definition = changed ? applyModelPatch(row.definition, input.patch) : row.definition;
        if (changed) await assertValid(context.tenantId, context.tenantSlug, definition, known, input.id);
        const priceList = priceListOf(definition);
        if (!changed && !Object.keys(portal).length) return { updatedAt: row.updatedAt, priceList, version: undefined };
        const [updated] = await tx.update(configModel)
          .set({ ...portal, ...(changed ? { name: definition.name, definition, updatedAt: new Date() } : {}) })
          .where(fence)
          .returning();
        // What the patch named, then the portal columns that actually moved: the list's summary.
        const parts = [
          ...Object.keys(input.patch),
          ...(["portal", "portalPricing"] as const).filter((k) => k in portal && portal[k] !== row[k]),
        ];
        const version = await addModelVersion(tx, {
          tenantId: context.tenantId, modelId: input.id, kind: "save", changed: parts,
          ...(input.restoredFrom === undefined ? {} : { detail: { restoredFrom: input.restoredFrom } }),
          definition: updated!.definition, portal: updated!.portal, portalPricing: updated!.portalPricing,
          savedBy: context.userId,
        });
        return { updatedAt: updated!.updatedAt, priceList, version };
      });
      // After the commit, off the save's path: a list the model now names, missing or stale, fills.
      ensurePriceList(context.tenantId, saved.priceList);
      // `version`: the one this save wrote; none when nothing changed.
      return { updatedAt: saved.updatedAt, ...(saved.version === undefined ? {} : { version: saved.version }) };
    }),

  /** The model's versions, newest first, without their snapshots (the list's lines).
   *  ponytail: no paging; add it when a model passes a few hundred versions. */
  versions: configuratorAdminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    const [model] = await db.select({ id: configModel.id }).from(configModel)
      .where(and(eq(configModel.id, input.id), eq(configModel.tenantId, context.tenantId)));
    if (!model) throw new ORPCError("NOT_FOUND");
    return db
      .select({
        version: configModelVersion.version, kind: configModelVersion.kind, detail: configModelVersion.detail,
        changed: configModelVersion.changed, savedAt: configModelVersion.savedAt, savedByName: user.name,
      })
      .from(configModelVersion)
      .leftJoin(user, eq(user.id, configModelVersion.savedBy))
      .where(and(eq(configModelVersion.modelId, input.id), eq(configModelVersion.tenantId, context.tenantId)))
      .orderBy(desc(configModelVersion.version));
  }),

  /** One version's snapshot: what the diff compares and a restore loads. */
  version: configuratorAdminProcedure
    .input(z.object({ id: z.uuid(), version: z.number().int().positive() }))
    .handler(async ({ input, context }) => {
      const [row] = await db
        .select({
          version: configModelVersion.version, definition: configModelVersion.definition,
          portal: configModelVersion.portal, portalPricing: configModelVersion.portalPricing,
        })
        .from(configModelVersion)
        .where(and(
          eq(configModelVersion.modelId, input.id), eq(configModelVersion.version, input.version),
          eq(configModelVersion.tenantId, context.tenantId),
        ));
      if (!row) throw new ORPCError("NOT_FOUND");
      return row;
    }),

  // Copy under the first free name. Server-side so the stored definition is what gets copied,
  // not whatever the browser last rendered. No checkModel: a byte-identical copy of a stored
  // definition either already passed on save, or now fails only because masterdata was deleted
  // since — an unhelpful error on an unedited copy. Nothing cached is copied: the definition
  // keeps its table names, and the cache belongs to the masterdata rows those names point at.
  duplicate: configuratorAdminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    return db.transaction(async (tx) => {
      // Locked so the source's version number, named on the copy's first version, cannot move.
      const [row] = await tx
        .select()
        .from(configModel)
        .where(and(eq(configModel.id, input.id), eq(configModel.tenantId, context.tenantId)))
        .for("update");
      if (!row) throw new ORPCError("NOT_FOUND");
      const taken = await tx
        .select({ name: configModel.name })
        .from(configModel)
        .where(eq(configModel.tenantId, context.tenantId));
      const name = copyName(row.name, taken.map((t) => t.name));
      const [ins] = await tx
        .insert(configModel)
        .values({
          tenantId: context.tenantId, name,
          definition: { ...row.definition, name },
        })
        .returning();
      const [src] = await tx.select({ n: max(configModelVersion.version) })
        .from(configModelVersion).where(eq(configModelVersion.modelId, row.id));
      await addModelVersion(tx, {
        tenantId: context.tenantId, modelId: ins!.id, kind: "copy",
        // A source with no versions yet (stored before they were kept, or directly) names none.
        detail: { fromModelId: row.id, fromName: row.name, ...(src?.n ? { fromVersion: src.n } : {}) },
        definition: ins!.definition, portal: ins!.portal, portalPricing: ins!.portalPricing,
        savedBy: context.userId,
      });
      return ins!;
    });
  }),

  // One delete path for the object page (one id) and the list report (many). All-or-nothing: if
  // any model in the batch is in use the whole batch is refused, so there is no half-deleted
  // selection to explain — and the message names which ones, which a per-id loop could not.
  remove: configuratorAdminProcedure.input(z.object({ ids: z.array(z.uuid()).min(1) })).handler(async ({ input, context }) => {
    const inUse = await db
      .selectDistinct({ name: configModel.name })
      .from(configuration)
      .innerJoin(configModel, eq(configModel.id, configuration.modelId))
      .where(and(eq(configuration.tenantId, context.tenantId), inArray(configuration.modelId, input.ids)));
    if (inUse.length)
      throw new ORPCError("BAD_REQUEST", {
        message: t(inUse.length === 1 ? "MODEL_IN_USE" : "MODELS_IN_USE", inUse.map((m) => m.name).join(", ")),
      });
    await db.delete(configModel).where(and(inArray(configModel.id, input.ids), eq(configModel.tenantId, context.tenantId)));
    return { ok: true };
  }),


  // Live preview for the (possibly unsaved) builder draft: the resolver every configuration read uses, keyed
  // by the posted definition instead of a saved model id. Client sends a stripped-down "lookup
  // skeleton" so typing in expression fields doesn't refetch.
  //
  // No try/catch any more: the resolve reads the cache, so the only errors left are the model's
  // own (an unknown table, a missing column) and those are the builder's to show as issues rather
  // than a gateway failure.
  previewLookups: configuratorAdminProcedure
    .input(z.object({ definition: ModelDefZ }))
    .handler(async ({ input, context }) => {
      const rows = await masterdataRows(context.tenantId);
      await ensureFresh(context.tenantId, rows.filter((r) => syncTables(input.definition).has(r.name)));
      return resolveLookups(input.definition, rows, rowCache(context.tenantId));
    }),
};
