import { sql } from "drizzle-orm";
import {
  boolean, doublePrecision, index, jsonb, integer, numeric, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { Entries, ModelDef, Outputs, QuerySource, TableRows, Val } from "@confire/config-engine";
import { quotation, request } from "./quotation.ts";

// Configurator persistence: a mutable model, and one configuration document that carries its own
// latest calculation. Spec: docs/superpowers/specs/2026-07-03-configurator-design.md.

// The whole model is one jsonb document (ModelDef), loaded/saved whole like ui_view.state.
/** What a portal client sees of a model's prices before the quotation (spec §7.2). */
export type PortalPricing = "indicative" | "request";

export const configModel = pgTable(
  "config_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    name: text("name").notNull(),
    definition: jsonb("definition").$type<ModelDef>().notNull(),
    // Customer portal (spec D15, D21): columns, not ModelDef keys. Saved by models.save beside the
    // definition; only a definition change bumps `updatedAt`, which makes stored calculations stale.
    portal: boolean("portal").notNull().default(false),
    portalPricing: text("portal_pricing").$type<PortalPricing>().notNull().default("request"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("config_model_tenant_idx").on(t.tenantId)],
);

export type ModelVersionKind = "baseline" | "create" | "save" | "copy" | "rename";
export type ModelVersionDetail = {
  /** a save that put an earlier version back */
  restoredFrom?: number;
  /** a copy's source, by id and by the name and version it had then */
  fromModelId?: string; fromName?: string; fromVersion?: number;
  /** a masterdata rename carried into the model */
  from?: string; to?: string;
};

// Every write of a model is a numbered snapshot of what was stored, written in the write's own
// transaction by model-versions.ts (spec 2026-11-13-model-versions-design.md). Whole, not a patch:
// restore is a copy, and a merged concurrent save is recorded as it was actually stored.
// ponytail: every version kept whole, forever; prune or compress when a model's history measurably
//           hurts storage or backups.
export const configModelVersion = pgTable(
  "config_model_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    modelId: uuid("model_id").notNull().references(() => configModel.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    kind: text("kind").$type<ModelVersionKind>().notNull(),
    detail: jsonb("detail").$type<ModelVersionDetail>(),
    /** the parts a save changed (its patch's keys, plus the portal columns), for the list's summary */
    changed: text("changed").array(),
    definition: jsonb("definition").$type<ModelDef>().notNull(),
    portal: boolean("portal").notNull(),
    portalPricing: text("portal_pricing").$type<PortalPricing>().notNull(),
    /** null on a baseline: nobody is known to have made it */
    savedBy: text("saved_by"),
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [uniqueIndex("config_model_version_model_version_uq").on(t.modelId, t.version)],
);

export type ConfigTableColumn = { key: string; label: string; type: "string" | "number" | "boolean" };

/** A live B1/Beas read, stored whole. Same shape QuerySourceZ validates, plus the two
 *  display-only fields the value-help dialog reads. */
export type MasterdataQuery = QuerySource & {
  /** dialog headers; missing/blank -> show the key. Engine ignores. */
  labels?: Record<string, string>;
  /** keys omitted from the value-help dialog. Still fetched, still derived. */
  hidden?: string[];
  /** Minutes before the cache is stale and a read triggers a background sync. Absent = manual
   *  sync only. Lives in the jsonb because the admin authors it, like `labels`/`hidden` — the
   *  sync's own state is its sap_cache entry, so a save cannot clobber it. */
  syncMinutes?: number;
};

// Admin-maintained masterdata, referenced by name from LookupRef/LOOKUP(). Two kinds in one table:
// "table" keeps its values here in `columns`/`rows`; "query" keeps the B1/Beas read in `query` and
// its VALUES in its sap_cache entry (kind masterdata, key = id), refilled by a sync. Models reference either kind
// identically — they never hold the definition, and the resolver never learns which kind it was.
// ponytail: a "table" kind's rows stay one jsonb blob — they are hand-typed, so tens of rows.
//           Only synced rows, which have no ceiling, go to sap_cache.
export const configMasterdata = pgTable(
  "config_masterdata",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").$type<"table" | "query">().notNull().default("table"),
    columns: jsonb("columns").$type<ConfigTableColumn[]>().notNull().default([]),
    rows: jsonb("rows").$type<Val[][]>().notNull().default([]),
    query: jsonb("query").$type<MasterdataQuery>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("config_masterdata_tenant_name_uq").on(t.tenantId, t.name)],
);
export type ConfigMasterdata = typeof configMasterdata.$inferSelect;

/** Where a value came from: a quote read off a named file, or the user's own words in the chat. */
export type ValueSource = { file: string; page: number | null; quote: string } | { chat: string };
/** By field key (a parameter, a table, or `batches`): the value the source wrote, and the source. */
export type ProjectSources = Record<string, { value: unknown; source: ValueSource }>;
/** A block's inputs, as frozen in its quotation's events (quotation.ts FrozenInputs). */
export type ProjectInputs = { entries: Entries; batches: number[]; tables: TableRows };

// One enumerated configuration, priced per batch quantity, and the user's pick of one.
export type ConfigCandidate = { assignment: Entries; perBatch: { batchQty: number; outputs: Outputs }[] };
/** The picked design: one per configuration. */
export type ConfigPick = { candidateIdx: number };

// A configuration: one model's run over some quotation lines (spec 2026-12-07-configure-lines-design.md §5.4) —
// model + entries + batches + a copy of its lines (`tables.lines`), plus the single calculation they produced.
// Made from a document form before its document is saved: a draft (neither id) its creator's form holds, linked by
// the form's Save — a staff quotation's post, a customer's request's create or save (then posting moves it to the
// quotation); its customer, step and SAP document are its quotation's. There is no run history and no id but this one — a recalculate overwrites
// `candidates` in place.
//
// `candidates` are the entries in this same row, enumerated: there is no second copy of `entries`
// because `candidates` is emptied in the SAME statement that writes `entries`/`batches`/`tables`.
// A reader therefore sees either the old inputs with their own candidates, or the new inputs with
// none — never a mismatched pair. That is structural, which is why there is no `calculated` status
// flag claiming it: `calculatedAt !== null` is the whole freshness signal.
export const configuration = pgTable(
  "configuration",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    quotationId: uuid("quotation_id").references(() => quotation.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").references(() => request.id, { onDelete: "cascade" }),
    // The SAP quotation it was posted on (quotations/post.ts): what "postable" and an update's "mine" test. A
    // DocEntry means nothing in another company.
    b1DocEntry: integer("b1_doc_entry"),
    b1Company: text("b1_company"),
    // A customer's draft (portal Configure): its company, until its request's Save links it (then null). Staff
    // never see one; a draft without it is staff's.
    cardCode: text("card_code"),
    modelId: uuid("model_id").notNull(),
    // the block's label
    name: text("name").notNull(),
    entries: jsonb("entries").$type<Entries>().notNull().default({}),
    // The extra quantities (alternatives), beside the regular one its lines set (draft-lines.ts engineBatches).
    batches: jsonb("batches").$type<number[]>().notNull().default([]),
    // This configuration's margin in percent, over the model's `pricing.margin`; null = the model's.
    // An engine input like `batches`: writing it empties the calculation. Staff only (configs.calculate).
    margin: doublePrecision("margin"),
    // Row data for the model's calc tables, by table key, and its quotation lines' copy under `lines`. A sibling
    // column rather than more keys in `entries`: Entries values are compared with === across
    // propagate/enumerate/enrichLookups, and widening Val to hold row arrays would touch all of it.
    tables: jsonb("tables").$type<TableRows>().notNull().default({}),
    // Value provenance (assistant spec §4.7). Written only by `configs.calculate` (and copied by
    // duplicate), in the same UPDATE as the patch: a write without a source for a key drops it. A
    // key's marker shows while its entry still equals `value`.
    sources: jsonb("sources").$type<ProjectSources>().notNull().default({}),
    candidates: jsonb("candidates").$type<ConfigCandidate[]>().notNull().default([]),
    selection: jsonb("selection").$type<ConfigPick>(),
    // When `candidates` was computed, and null whenever they are empty. Compared against
    // config_model.updatedAt to decide whether a recalculate can be skipped — cheaper than the
    // ModelDef deep-compare it replaces.
    calculatedAt: timestamp("calculated_at", { withTimezone: true }),
    // Engineered value/cost of the selected candidates, captured when the quotation is confirmed
    // so the posted document's DocTotal can be checked against a frozen figure. Recomputing would
    // resolve the model's live lookups and could disagree with what was posted.
    quotedValue: numeric("quoted_value", { precision: 18, scale: 4 }),
    quotedCost: numeric("quoted_cost", { precision: 18, scale: 4 }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("configuration_quotation_idx").on(t.quotationId), index("configuration_request_idx").on(t.requestId),
    index("configuration_b1_doc_idx").on(t.tenantId, t.b1Company, t.b1DocEntry),
  ],
);

export type Configuration = typeof configuration.$inferSelect;
