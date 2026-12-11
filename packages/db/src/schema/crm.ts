import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organization } from "./auth.ts";
import type { Channels, CompanyState, CrmSettingsDoc, DealQualification, DealStep, Fact, Fit, PersonSource, RunFilters, RunStatus, Signal } from "../crm.ts";

// The CRM (spec 2026-11-23-sales-lifecycle-crm-design.md §5.3): companies, people, deals on pipelines a
// workspace edits, activities. Per tenant, staff only — no portal reader — and no column on an app table:
// a deal reaches its quotations through `deal_quotation`, which the CRM owns. Writers:
// pipelines.ts (pipeline), deals.ts (deal, deal_quotation, move activities), crm.ts (the rest);
// phase 2 (§5.4): prospect.ts (prospect_run, crm_settings).

const tenant = () => text("tenant_id").notNull().references(() => organization.id, { onDelete: "cascade" });
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** A deal's ordered list of steps, one jsonb document (pipelineProblems is the gate on save). */
export const pipeline = pgTable("pipeline", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  name: text("name").notNull(),
  steps: jsonb("steps").$type<DealStep[]>().notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("pipeline_tenant_idx").on(t.tenantId),
  uniqueIndex("pipeline_tenant_default_idx").on(t.tenantId).where(sql`${t.isDefault}`),
]);

export const company = pgTable("company", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  name: text("name").notNull(),
  // The SAP business partner, once it is one.
  cardCode: text("card_code"),
  // The dedupe key: lower-case, no www.
  domain: text("domain"),
  website: text("website"),
  // The switchboard.
  phone: text("phone"),
  country: text("country"),
  region: text("region"),
  cnae: text("cnae"),
  employees: text("employees"),
  facts: jsonb("facts").$type<Record<string, Fact>>().notNull().default({}),
  ownerId: text("owner_id"),
  // Parked until then (Not interested); the desk skips it.
  recontactAt: timestamp("recontact_at", { withTimezone: true }),
  // The exclusion-list (Lista Robinson) check of the switchboard, ticked by a person.
  exclusionCheckedAt: timestamp("exclusion_checked_at", { withTimezone: true }),
  // Phase 2 (§5.4). Fit: the workspace's rules and rubric against the facts, each reason linked to its
  // fact; recomputed whenever they change. Signals: dated intent (a BORME act, a job post, a request).
  fit: jsonb("fit").$type<Fit | null>(),
  signals: jsonb("signals").$type<Signal[]>().notNull().default([]),
  // A run proposes, a person accepts (active) or rejects with a reason; a rejected company stays, so
  // the next run does not propose it again.
  state: text("state").$type<CompanyState>().notNull().default("active"),
  rejectReason: text("reject_reason"),
  runId: uuid("run_id").references(() => prospectRun.id, { onDelete: "set null" }),
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("company_tenant_idx").on(t.tenantId, t.createdAt),
  index("company_tenant_state_idx").on(t.tenantId, t.state),
  uniqueIndex("company_tenant_card_code_idx").on(t.tenantId, t.cardCode).where(sql`${t.cardCode} is not null`),
  uniqueIndex("company_tenant_domain_idx").on(t.tenantId, t.domain).where(sql`${t.domain} is not null`),
]);

export const person = pgTable("person", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  companyId: uuid("company_id").notNull().references(() => company.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  title: text("title"),
  email: text("email"),
  // The direct number.
  phone: text("phone"),
  linkedinUrl: text("linkedin_url"),
  howWeKnow: text("how_we_know"),
  source: jsonb("source").$type<PersonSource>().notNull(),
  channels: jsonb("channels").$type<Channels>().notNull().default({}),
  // GDPR art. 14: told who we are and where we got their data.
  noticeSentAt: timestamp("notice_sent_at", { withTimezone: true }),
  // Every channel closed, for good.
  objectedAt: timestamp("objected_at", { withTimezone: true }),
  // The exclusion-list check of the direct number.
  exclusionCheckedAt: timestamp("exclusion_checked_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [index("person_company_idx").on(t.companyId), index("person_tenant_idx").on(t.tenantId)]);

export const deal = pgTable("deal", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  pipelineId: uuid("pipeline_id").notNull().references(() => pipeline.id),
  step: text("step").notNull(),
  stepAt: timestamp("step_at", { withTimezone: true }).notNull().defaultNow(),
  name: text("name").notNull(),
  companyId: uuid("company_id").notNull().references(() => company.id, { onDelete: "cascade" }),
  personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
  assigneeId: text("assignee_id"),
  value: numeric("value", { precision: 14, scale: 2 }),
  // The deal's problem, who decides, the timeline (phase 2's Fill from notes proposes them).
  qualification: jsonb("qualification").$type<DealQualification>().notNull().default({}),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("deal_tenant_pipeline_step_idx").on(t.tenantId, t.pipelineId, t.step),
  index("deal_company_idx").on(t.companyId),
]);

/** A SAP quotation made for a deal: one deal per quotation; deleting the deal drops the link. */
export const dealQuotation = pgTable("deal_quotation", {
  tenantId: tenant(),
  dealId: uuid("deal_id").notNull().references(() => deal.id, { onDelete: "cascade" }),
  // The SAP quotation, by pointer: SAP keeps the quotation (spec 2026-12-11-no-quotation-table-design.md).
  b1Company: text("b1_company").notNull(),
  b1DocEntry: integer("b1_doc_entry").notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.b1Company, t.b1DocEntry] }), index("deal_quotation_deal_idx").on(t.dealId)]);

/** A logged call, meeting, email, note, task or move. A task is one with `due_at` and no `done_at`; a
 *  company's next step is its earliest open task. */
export const activity = pgTable("activity", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  companyId: uuid("company_id").notNull().references(() => company.id, { onDelete: "cascade" }),
  personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
  dealId: uuid("deal_id").references(() => deal.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  outcome: text("outcome"),
  note: text("note"),
  // A move's { from, to }.
  payload: jsonb("payload").$type<{ from: string; to: string } | null>(),
  dueAt: timestamp("due_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  userId: text("user_id"),
  createdAt: created(),
}, (t) => [
  index("activity_company_idx").on(t.companyId, t.createdAt),
  index("activity_deal_idx").on(t.dealId),
  index("activity_open_task_idx").on(t.tenantId, t.dueAt).where(sql`${t.dueAt} is not null and ${t.doneAt} is null`),
]);

/** Phase 2 (§5.4): one AI list-building pass, started by hand, worked in `background`. */
export const prospectRun = pgTable("prospect_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenant(),
  brief: text("brief").notNull(),
  filters: jsonb("filters").$type<RunFilters>().notNull(),
  status: text("status").$type<RunStatus>().notNull().default("running"),
  /** companies proposed (new to the workspace) */
  found: integer("found").notNull().default(0),
  /** model calls, search fees and provider spend, USD */
  costUsd: numeric("cost_usd", { precision: 10, scale: 4 }).notNull().default("0"),
  error: text("error"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("prospect_run_tenant_idx").on(t.tenantId, t.createdAt)]);

/** Phase 2: the workspace's ICP rules, research rubric, provider keys (encrypted) and monthly budget. */
export const crmSettings = pgTable("crm_settings", {
  tenantId: text("tenant_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  doc: jsonb("doc").$type<CrmSettingsDoc>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
