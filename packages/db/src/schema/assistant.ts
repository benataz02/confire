import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { configuration } from "./configurator.ts";
import { bytea } from "./quotation.ts";
import { assistantReport } from "./report.ts";

// The assistant (spec docs/superpowers/specs/2026-10-24-ai-assistant-design.md §4.7): the workspace
// switch, the chat threads and their dropped files, and the meter. Written only by
// apps/server/src/assistant/.

/** The workspace switches, off until an admin turns them on. Columns, not a jsonb document: the
 *  chat route and the MCP route filter on them. `mcp` is *External AI (MCP)*: the users' own Claude or
 *  ChatGPT reaching this workspace (spec §4.10). `b1AutoWrite` is the workspace's half
 *  of the assistant's auto mode (b1-tools spec §5.3): off = every SAP write is a proposal the user
 *  posts with a click, whatever a user chose. */
export const assistantSettings = pgTable("assistant_settings", {
  tenantId: text("tenant_id").primaryKey(),
  assistant: boolean("assistant").notNull().default(false),
  b1AutoWrite: boolean("b1_auto_write").notNull().default(false),
  mcp: boolean("mcp").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// One thread per (user, configuration), plus the user's general threads (`configurationId` null).
// `messages` is TanStack AI's ModelMessage[], typed loosely so this package takes no @tanstack/ai
// dependency (threads.ts casts at its boundary). Append-only: Sonnet 5.5 refuses edited history
// (preserved thinking), so nothing rewrites or deletes a stored message. `busyUntil` is the one-run
// lease (`withThread`) and `leaseId` its holder: only the run that took it renews or releases it. Stored file parts carry a reference, never their bytes. The panel's drawer lists them
// (pinned first, then `updatedAt`); a rename or a pin leaves `updatedAt` alone so the list stays put.
export const assistantThread = pgTable(
  "assistant_thread",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    configurationId: uuid("configuration_id").references(() => configuration.id, { onDelete: "cascade" }),
    /** A report's chat (reports spec §4): one per (user, report); deleting the report deletes it. */
    reportId: uuid("report_id").references(() => assistantReport.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    pinned: boolean("pinned").notNull().default(false),
    messages: jsonb("messages").$type<Record<string, unknown>[]>().notNull().default([]),
    busyUntil: timestamp("busy_until", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("assistant_thread_configuration_uq").on(t.tenantId, t.userId, t.configurationId).where(sql`${t.configurationId} is not null`),
    uniqueIndex("assistant_thread_report_uq").on(t.tenantId, t.userId, t.reportId).where(sql`${t.reportId} is not null`),
    index("assistant_thread_user_idx").on(t.tenantId, t.userId, t.updatedAt),
  ],
);

/** A thread's dropped files before a configuration exists; `assistant.start` copies them into
 *  `quotation_file` through `addFile`. */
export const assistantFile = pgTable("assistant_file", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id").notNull(),
  threadId: uuid("thread_id").notNull().references(() => assistantThread.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AiUsageKind = "intake" | "extract" | "chat" | "research" | "notes";

// The meter: one row per model call. No foreign keys on purpose — a billing row outlives its thread
// and its configuration. An "assisted configuration" is a distinct configurationId here.
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    threadId: uuid("thread_id"),
    configurationId: uuid("configuration_id"),
    model: text("model").notNull(),
    kind: text("kind").$type<AiUsageKind>().notNull(),
    /** The chat's loaded skill when the call ran (`configure`, `report`); null = none. */
    skill: text("skill"),
    /** What the call was for: the tools whose results it read, or the tool that made it (intake's
     *  read_request). Empty = the user's message. */
    tools: text("tools").array().notNull().default(sql`'{}'::text[]`),
    /** uncached input tokens; the cache parts are their own columns */
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheReadTokens: integer("cache_read_tokens").notNull(),
    cacheWriteTokens: integer("cache_write_tokens").notNull(),
    /** USD, from the price table in apps/server/src/assistant/usage.ts */
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_usage_tenant_at_idx").on(t.tenantId, t.at)],
);

export type AiActionSource = "chat" | "mcp";

// The AI's action log (the AI usage page): one row per tool call, from the in-app chat or from a user's
// own AI over MCP — who, what, with which arguments and what came back. No foreign keys, as the meter:
// a row outlives its thread, its configuration and its user. Kept forever.
// ponytail: no pruning; add it (on write, there is no job runner) when the table's size matters.
export const aiAction = pgTable(
  "ai_action",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    source: text("source").$type<AiActionSource>().notNull(),
    /** The MCP client (`oauth_client.client_id`: Claude, ChatGPT…); null in the chat. */
    clientId: text("client_id"),
    threadId: uuid("thread_id"),
    configurationId: uuid("configuration_id"),
    tool: text("tool").notNull(),
    args: jsonb("args"),
    ok: boolean("ok").notNull(),
    /** The answer as JSON text, cut at RESULT_CAP characters (assistant/actions.ts); null on an error. */
    result: text("result"),
    error: text("error"),
    durationMs: integer("duration_ms").notNull(),
    /** Milliseconds, so a page's cursor survives the round trip through a JS Date. */
    at: timestamp("at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [index("ai_action_tenant_source_at_idx").on(t.tenantId, t.source, t.at)],
);
