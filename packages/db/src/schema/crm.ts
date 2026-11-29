import { sql } from "drizzle-orm";
import { boolean, index, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organization } from "./auth.ts";
import { configuration } from "./configurator.ts";
import type { Channels, DealStep, Fact, PersonSource } from "../crm.ts";

// The CRM (spec 2026-11-23-sales-lifecycle-crm-design.md §5.3): companies, people, deals on pipelines a
// workspace edits, activities. Per tenant, staff only — no portal reader — and no column on an app table:
// a deal reaches its configurations through `deal_configuration`, which the CRM owns. Writers:
// pipelines.ts (pipeline), deals.ts (deal, deal_configuration, move activities), crm.ts (the rest).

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
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("company_tenant_idx").on(t.tenantId, t.createdAt),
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
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("deal_tenant_pipeline_step_idx").on(t.tenantId, t.pipelineId, t.step),
  index("deal_company_idx").on(t.companyId),
]);

/** A configuration made for a deal: one deal per configuration; deleting either side drops the link. */
export const dealConfiguration = pgTable("deal_configuration", {
  tenantId: tenant(),
  dealId: uuid("deal_id").notNull().references(() => deal.id, { onDelete: "cascade" }),
  configurationId: uuid("configuration_id").notNull().references(() => configuration.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.configurationId] }), index("deal_configuration_deal_idx").on(t.dealId)]);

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
