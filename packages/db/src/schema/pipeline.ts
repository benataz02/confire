import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { DefaultFor, PipelineKind, PipelineStep } from "../pipeline.ts";

// A workspace's pipelines (spec 2026-11-23 §5.2, §5.5): one jsonb document of steps each, loaded and saved
// whole like a model. pipelines.ts is the only writer. Each origin has one default per workspace
// (`default_for`): the portal's requests, staff's own configurations, and (phase 2) deals.
export const pipeline = pgTable(
  "pipeline",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    kind: text("kind").$type<PipelineKind>().notNull(),
    name: text("name").notNull(),
    steps: jsonb("steps").$type<PipelineStep[]>().notNull(),
    defaultFor: text("default_for").$type<DefaultFor>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pipeline_tenant_idx").on(t.tenantId),
    uniqueIndex("pipeline_tenant_default_uq").on(t.tenantId, t.defaultFor).where(sql`${t.defaultFor} is not null`),
  ],
);
export type Pipeline = typeof pipeline.$inferSelect;
