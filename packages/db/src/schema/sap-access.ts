import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { member, organization } from "./auth.ts";
import type { SapLevel, SapRole } from "../sap-access.ts";

// Per-user SAP access (spec docs/superpowers/specs/2026-11-26-sap-permissions-design.md): a role's
// preset per workspace and a member's own exceptions. No row = the default preset (no seeding, no
// backfill); `levels` is keyed by entity set, `fallback` is every set it does not name.

export const sapAccessRole = pgTable(
  "sap_access_role",
  {
    tenantId: text("tenant_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    role: text("role").$type<SapRole>().notNull(),
    fallback: text("fallback").$type<SapLevel>().notNull(),
    levels: jsonb("levels").$type<Record<string, SapLevel>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.role] })],
);

export const sapAccessUser = pgTable("sap_access_user", {
  memberId: text("member_id").primaryKey().references(() => member.id, { onDelete: "cascade" }),
  tenantId: text("tenant_id").notNull(),
  levels: jsonb("levels").$type<Record<string, SapLevel>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
