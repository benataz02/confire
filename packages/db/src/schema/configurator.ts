import { sql } from "drizzle-orm";
import {
  boolean, customType, date, doublePrecision, index, jsonb, integer, numeric, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { Entries, ModelDef, Outputs, QuerySource, TableRows, Val } from "@confire/config-engine";
import { pipeline, project } from "./pipeline.ts";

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

export type ProjectCustomer = { cardCode: string; cardName: string };
/** Where a value came from: a quote read off a named file, or the user's own words in the chat. */
export type ValueSource = { file: string; page: number | null; quote: string } | { chat: string };
/** By field key (a parameter, a table, or `batches`): the value the source wrote, and the source. */
export type ProjectSources = Record<string, { value: unknown; source: ValueSource }>;

// One enumerated configuration, priced per batch quantity, and the user's pick of one.
export type ConfigCandidate = { assignment: Entries; perBatch: { batchQty: number; outputs: Outputs }[] };
export type ConfigSelection = { candidateIdx: number; batchQty: number };

// A configuration: customer + model + entries + batches, plus the single calculation those entries
// produced, and where it stands on its pipeline (spec 2026-11-23 §5.5). There is no run history and no id but this one — a recalculate overwrites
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
    modelId: uuid("model_id").notNull(),
    name: text("name").notNull(),
    customer: jsonb("customer").$type<ProjectCustomer>(),
    // Its pipeline and where it stands on it. lifecycle.ts is the only writer of `step` (move,
    // enterFixed); the pipeline never changes after create (spec §2: no moving to another pipeline).
    pipelineId: uuid("pipeline_id").notNull().references(() => pipeline.id),
    step: text("step").notNull(),
    stepAt: timestamp("step_at", { withTimezone: true }).notNull().defaultNow(),
    // The client's own draft (spec §5.4 rule 5): a portal configuration the client put on its pipeline's
    // first step itself — by creating it, or by undoing its submit. Staff never see one; a request staff
    // sent back there is not private ("Changes requested"). A column so lists filter it in SQL.
    clientPrivate: boolean("client_private").notNull().default(false),
    // The folder it is filed in (projects.ts is the only writer). Deleting the folder leaves it unfiled.
    projectId: uuid("project_id").references(() => project.id, { onDelete: "set null" }),
    // The portal fence (spec §6): a client's request. Null = an internal-only configuration. Every
    // portal read and write is fenced on it together with tenantId — a company is (tenant, CardCode).
    portalCardCode: text("portal_card_code"),
    // Set by the first staff move when nobody holds it yet, and by staff's Reassign (lifecycle.ts
    // `assign`); the client sees the name. No foreign key and nothing clears it: someone who has left
    // the workspace counts as no assignee when a notification is routed.
    assigneeId: text("assignee_id"),
    entries: jsonb("entries").$type<Entries>().notNull().default({}),
    batches: jsonb("batches").$type<number[]>().notNull().default([]),
    // This configuration's margin in percent, over the model's `pricing.margin`; null = the model's.
    // An engine input like `batches`: writing it empties the calculation. Staff only (configs.calculate).
    margin: doublePrecision("margin"),
    // Row data for the model's tables (item matrix, calculation tables), by table key. A sibling
    // column rather than more keys in `entries`: Entries values are compared with === across
    // propagate/enumerate/enrichLookups, and widening Val to hold row arrays would touch all of it.
    tables: jsonb("tables").$type<TableRows>().notNull().default({}),
    // Value provenance (assistant spec §4.7). Written only by `configs.calculate` (and copied by
    // duplicate), in the same UPDATE as the patch: a write without a source for a key drops it. A
    // key's marker shows while its entry still equals `value`.
    sources: jsonb("sources").$type<ProjectSources>().notNull().default({}),
    candidates: jsonb("candidates").$type<ConfigCandidate[]>().notNull().default([]),
    selection: jsonb("selection").$type<ConfigSelection[]>(),
    // When `candidates` was computed, and null whenever they are empty. Compared against
    // config_model.updatedAt to decide whether a recalculate can be skipped — cheaper than the
    // ModelDef deep-compare it replaces.
    calculatedAt: timestamp("calculated_at", { withTimezone: true }),
    // The CURRENT quotation: a re-quote modifies it, or replaces it when B1 has it closed (§7.3).
    // Each `quoted` event keeps its own docEntry, so an earlier quotation stays findable.
    b1DocEntry: integer("b1_doc_entry"),
    // The company b1DocEntry lives in (sap_connection.companyDb when it was posted). A DocEntry means
    // nothing in another company: there a re-quote creates instead of patching, and no link shows.
    b1Company: text("b1_company"),
    quotedAt: timestamp("quoted_at", { withTimezone: true }),
    // The DocDate of the SAP or Beas document behind the furthest fixed step past `quoted`, for the
    // portal home's sub-line and the walk's 12-month window. Written by `enterFixed`, cleared by a
    // (re-)quote.
    sapStepAt: date("sap_step_at", { mode: "string" }),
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
    index("configuration_tenant_pipeline_step_idx").on(t.tenantId, t.pipelineId, t.step),
    index("configuration_portal_company_idx").on(t.tenantId, t.portalCardCode),
    index("configuration_project_idx").on(t.projectId),
  ],
);

export type Configuration = typeof configuration.$inferSelect;

/** A step change is one kind, `moved`, whatever moved it (spec §5.5). */
export const CONFIG_EVENT_KINDS = ["created", "moved", "revised", "comment", "file", "assigned", "document_sent"] as const;
export type ConfigEventKind = (typeof CONFIG_EVENT_KINDS)[number];
export type ProjectInputs = { entries: Entries; batches: number[]; tables: TableRows };
/** Indicative figures per batch quantity — what the client saw at submit (§7.2). `from`: several
 *  candidates, so the cheapest one. */
export type PortalPrice = { batchQty: number; unitPrice: number; total: number; from: boolean };
export type RevisionDiff = {
  entries: Record<string, [Val | undefined, Val | undefined]>;
  batches?: [number[], number[]];
  /** row counts, before and after, for every table whose rows changed */
  tables: Record<string, [number, number]>;
};
/** A `moved` event's own part: where to, from where, and who moved it — staff, the client, or a SAP or Beas
 *  document (`sap`). The rest of its payload is what the step needs. */
export type MoveRef = { to: string; from: string; by: "staff" | "client" | "sap" };
/** Entering `quoted`: the quotation. `company`: where docEntry lives (absent on events older than company
 *  switches = the configuration's b1Company). */
export type QuotedPayload = { docEntry: number; docNum: number | null; value: number; mode: "created" | "updated"; inputs: ProjectInputs; company?: string | null };
export type MovedPayload = MoveRef & (
  | QuotedPayload
  | SapStepPayload
  /** a client's move to staff's turn freezes its inputs, with the figures the client saw (§7.4) */
  | { inputs?: ProjectInputs; prices?: PortalPrice[] }
);
/** `payload` per kind (spec §5.5). */
export type ProjectEventPayload =
  | MovedPayload
  | RevisionDiff
  | { fileId: string; name: string; size: number }
  /** `assigned`: the name is snapshotted, so the timeline needs no join */
  | { assigneeId: string; assigneeName: string }
  /** `created` from the assistant's panel, or over MCP by the user's own AI */
  | { via: "assistant" | "mcp" }
  /** `document_sent` (document-mail spec §5.5): the PDF as sent is `fileId`; `to` the addresses the
   *  mail went to, empty when it did not go, and `error` why not — staff only (the portal's copy drops it) */
  | DocumentSentPayload;
/** A fixed step past `quoted`: the SAP or Beas document that moved it there (`Orders`, `Workorder`,
 *  `DeliveryNotes`, `Invoices`, `Reclamation`). */
export type SapStepPayload = { entity: string; docEntry: number; docNum: number | null; docDate: string; company: string };
export type DocumentSentPayload = {
  entity: string; docEntry: number; docNum: number | null; company: string | null; fileId: string; to: string[]; error?: string;
};

// The configuration's timeline (spec §6, §8), append-only. lifecycle.ts writes every `moved` event in
// the same transaction as the guarded step UPDATE; comments are written beside it.
// `visibility` is the portal fence: the portal reads `external` only, in SQL.
export const configurationEvent = pgTable(
  "configuration_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    configurationId: uuid("configuration_id").notNull().references(() => configuration.id, { onDelete: "cascade" }),
    // clock_timestamp(), not now(): now() is the transaction's start, and a move writes `revised` and
    // its own event in one transaction — they must not tie on the timeline.
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    kind: text("kind").$type<ConfigEventKind>().notNull(),
    actorUserId: text("actor_user_id"),
    actorSide: text("actor_side").$type<"internal" | "external">().notNull(),
    visibility: text("visibility").$type<"external" | "internal">().notNull().default("external"),
    note: text("note"),
    payload: jsonb("payload").$type<ProjectEventPayload>(),
    // P7: a notification that failed lands here instead of failing the request.
    mailError: text("mail_error"),
    // Who its notification mail went to (by their own switches), so the timeline can say so.
    mailedTo: text("mailed_to").array(),
  },
  (t) => [index("configuration_event_configuration_idx").on(t.configurationId, t.at)],
);
export type ConfigurationEvent = typeof configurationEvent.$inferSelect;

// node-postgres reads bytea as a Buffer and writes one as is.
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

// Attachments (spec D14) in Postgres: a configuration's files, and the tenant's branding logo
// (`configurationId` null — the one row GET /files/:id serves without a session, D20). Append-only like
// the timeline: nothing deletes a file. A configuration's are written only by lifecycle.ts.
// ponytail: bytea in the main database; move `data` to S3-compatible storage (Bun's S3Client)
// when database size or backups hurt.
export const configurationFile = pgTable(
  "configuration_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    configurationId: uuid("configuration_id").references(() => configuration.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").references(() => configurationEvent.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    uploadedBy: text("uploaded_by"),
    // The download fence, as on the event: the portal serves `external` files only.
    visibility: text("visibility").$type<"external" | "internal">().notNull().default("external"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("configuration_file_configuration_idx").on(t.configurationId)],
);

