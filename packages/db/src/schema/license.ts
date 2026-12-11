import { boolean, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { Addon } from "../license.ts";
import { organization } from "./auth.ts";

// Licensing (spec docs/superpowers/specs/2026-12-03-licensing-design.md §5.1): one row per workspace, and
// the grants an operator hands an email address before it may create one. Read through
// @confire/db/license (`effectiveLicense`), never column by column.

export const license = pgTable("license", {
  tenantId: text("tenant_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  activeSince: timestamp("active_since", { withTimezone: true }),
  demoSince: timestamp("demo_since", { withTimezone: true }),
  band: text("band").notNull().default("s"),
  configuratorSince: timestamp("configurator_since", { withTimezone: true }),
  portalSince: timestamp("portal_since", { withTimezone: true }),
  crmSince: timestamp("crm_since", { withTimezone: true }),
  aiCeilingUsd: numeric("ai_ceiling_usd"),
  configuratorDemoAt: timestamp("configurator_demo_at", { withTimezone: true }),
  portalDemoAt: timestamp("portal_demo_at", { withTimezone: true }),
  crmDemoAt: timestamp("crm_demo_at", { withTimezone: true }),
  /** The add-ons a demo leaves out; empty = every add-on. */
  demoWithout: text("demo_without").array().$type<Addon[]>().notNull().default([]),
  /** Confire's own workspace: the site's demo form and in-app demo requests land in its CRM. Here, not in
   *  `organization.metadata`, because Better Auth's create endpoint lets the creator write the metadata. */
  sales: boolean("sales").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
}, (t) => [uniqueIndex("license_one_sales").on(t.sales).where(sql`${t.sales}`)]);

export const licenseGrant = pgTable(
  "license_grant",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    band: text("band").notNull().default("s"),
    demo: boolean("demo").notNull().default(false),
    configurator: boolean("configurator").notNull().default(false),
    portal: boolean("portal").notNull().default(false),
    crm: boolean("crm").notNull().default(false),
    /** A demo grant's add-ons left out; empty = every add-on. */
    demoWithout: text("demo_without").array().$type<Addon[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    tenantId: text("tenant_id"),
  },
  (t) => [uniqueIndex("license_grant_open_email").on(t.email).where(sql`${t.usedAt} is null`)],
);
