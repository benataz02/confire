import * as Sentry from "@sentry/bun";
import type { AnyServerTool, ChatMiddleware } from "@tanstack/ai";
import { ToolInputRequiredError } from "@tanstack/ai-mcp/server";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, aiAction, oauthClient, user, type AiActionSource } from "@confire/db";
import type { Meter } from "./usage.ts";

// The AI's action log: every tool call, from the chat (a middleware) and over MCP (each tool wrapped in
// mcp.ts), and the MCP half of the AI usage page. MCP costs Confire no tokens — the user's own AI runs the
// model — so its report counts calls, not dollars.

/** How much of a tool's answer is kept: a list can be large, and the log is for reading. */
export const RESULT_CAP = 8_000;

type Action = {
  tenantId: string; userId: string; source: AiActionSource; clientId?: string | null;
  threadId?: string | null; configurationId?: string | null;
  tool: string; args: unknown; ok: boolean; result?: unknown; error?: unknown; durationMs: number;
};

const resultText = (r: unknown): string | null => {
  if (r === undefined) return null;
  const s = typeof r === "string" ? r : JSON.stringify(r);
  return s.length > RESULT_CAP ? `${s.slice(0, RESULT_CAP)}…` : s;
};
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** One row. Never fails the call it records: a write already done must not read as failed. */
async function logAction(a: Action): Promise<void> {
  try {
    await db.insert(aiAction).values({
      tenantId: a.tenantId, userId: a.userId, source: a.source, clientId: a.clientId ?? null,
      threadId: a.threadId ?? null, configurationId: a.configurationId ?? null,
      tool: a.tool, args: a.args ?? null, ok: a.ok,
      result: a.ok ? resultText(a.result) : null, error: a.ok ? null : errorText(a.error),
      durationMs: Math.round(a.durationMs),
    });
  } catch (e) {
    Sentry.captureException(e);
  }
}

const parsed = (args: string): unknown => {
  try { return JSON.parse(args); } catch { return args; }
};

/** The chat's log: each tool call as it answers, under the meter's thread and configuration then. */
export function actionLog(m: Meter): ChatMiddleware {
  return {
    name: "action-log",
    onAfterToolCall: (_ctx, info) => logAction({
      tenantId: m.tenantId, userId: m.userId, source: "chat", threadId: m.threadId, configurationId: m.configId,
      tool: info.toolName, args: parsed(info.toolCall.function.arguments), ok: info.ok, result: info.result, error: info.error,
      durationMs: info.duration,
    }),
  };
}

/** Who an MCP call is: mcp.ts puts it on the request's context. */
export type McpWho = { tenantId: string; mcpUserId: string; clientId: string };

/** An MCP tool that logs each call. Spec 2026 elicitation ends a call to ask (ToolInputRequiredError) and
 *  runs it again with the answer: only the run that answers is logged. */
export function loggedTool(tool: AnyServerTool): AnyServerTool {
  const execute = tool.execute!;
  return {
    ...tool,
    execute: async (args: unknown, call?: unknown) => {
      const who = (call as { context: McpWho }).context;
      const start = performance.now();
      const log = (o: { ok: boolean; result?: unknown; error?: unknown }) => logAction({
        tenantId: who.tenantId, userId: who.mcpUserId, source: "mcp", clientId: who.clientId || null,
        tool: tool.name, args, ...o, durationMs: performance.now() - start,
      });
      try {
        const result = await execute(args, call);
        await log({ ok: true, result });
        return result;
      } catch (e) {
        if (!(e instanceof ToolInputRequiredError)) await log({ ok: false, error: e });
        throw e;
      }
    },
  } as AnyServerTool;
}

const THIS_MONTH = sql`date_trunc('month', now())`;
const MCP_WRITES = ["b1_write", "b1_copy", "post_quotation"];
/** A confirmed write that did not post answers `{ posted: false, note }` (tools.ts `confirmed`). */
const NOT_POSTED = sql`left(${aiAction.result}, 15) = '{"posted":false'`;
const count = (where?: ReturnType<typeof sql>) =>
  (where ? sql<number>`count(*) filter (where ${where})` : sql<number>`count(*)`).mapWith(Number);
const CALLS = { calls: count(), errors: count(sql`not ${aiAction.ok}`) };
const clientName = sql<string | null>`coalesce(${oauthClient.name}, ${aiAction.clientId})`;

/** MCP calls per day of this month, or per month of the last six, gaps included. */
async function series(tenantId: string, step: "day" | "month") {
  const start = step === "day" ? THIS_MONTH : sql`date_trunc('month', now()) - interval '5 months'`;
  const { rows } = await db.execute<{ at: string; calls: number; errors: number }>(sql`
    select to_char(s, ${step === "day" ? "YYYY-MM-DD" : "YYYY-MM"}) as at,
      count(a.id)::int as calls, (count(a.id) filter (where not a.ok))::int as errors
    from generate_series(${start}, now(), ${`1 ${step}`}::interval) s
    left join ai_action a on a.tenant_id = ${tenantId} and a.source = 'mcp' and a.at >= s and a.at < s + ${`1 ${step}`}::interval
    group by s order by s`);
  return rows;
}

/** The MCP view: this month's calls, errors, people and client apps, the SAP writes they asked for
 *  (posted or not), by tool, client and user; its days, the last six months. */
export async function mcpReport(tenantId: string) {
  const month = and(eq(aiAction.tenantId, tenantId), eq(aiAction.source, "mcp"), gte(aiAction.at, THIS_MONTH));
  const write = sql`${aiAction.tool} in (${sql.join(MCP_WRITES.map((w) => sql`${w}`), sql`, `)}) and ${aiAction.ok}`;
  const [[totals], tools, clients, users, days, months] = await Promise.all([
    db.select({
      ...CALLS,
      users: sql<number>`count(distinct ${aiAction.userId})`.mapWith(Number),
      clients: sql<number>`count(distinct ${aiAction.clientId})`.mapWith(Number),
      posted: count(sql`${write} and not ${NOT_POSTED}`),
      notPosted: count(sql`${write} and ${NOT_POSTED}`),
    }).from(aiAction).where(month),
    db.select({ tool: aiAction.tool, ...CALLS }).from(aiAction).where(month).groupBy(aiAction.tool).orderBy(sql`count(*) desc`),
    db.select({ client: clientName, ...CALLS }).from(aiAction).leftJoin(oauthClient, eq(oauthClient.clientId, aiAction.clientId))
      .where(month).groupBy(clientName).orderBy(sql`count(*) desc`),
    db.select({ userId: aiAction.userId, name: user.name, ...CALLS, tools: sql<number>`count(distinct ${aiAction.tool})`.mapWith(Number) })
      .from(aiAction).leftJoin(user, eq(user.id, aiAction.userId))
      .where(month).groupBy(aiAction.userId, user.name).orderBy(sql`count(*) desc`),
    series(tenantId, "day"),
    series(tenantId, "month"),
  ]);
  return { totals: totals!, tools, clients, users, days, months };
}

export const ACTIONS_PAGE = 100;

/** A page of the log: the source, and the last row of the page before. */
export const ActionsZ = z.object({ source: z.enum(["chat", "mcp"]), before: z.object({ at: z.coerce.date(), id: z.uuid() }).optional() });

/** The log, newest first, a page at a time: `before` is the last row's (at, id). */
export async function actions(tenantId: string, source: AiActionSource, before?: { at: Date; id: string }) {
  const rows = await db.select({
    id: aiAction.id, at: aiAction.at, userId: aiAction.userId, userName: user.name, source: aiAction.source,
    clientId: aiAction.clientId, client: oauthClient.name, threadId: aiAction.threadId, configurationId: aiAction.configurationId,
    tool: aiAction.tool, args: aiAction.args, ok: aiAction.ok, result: aiAction.result, error: aiAction.error, durationMs: aiAction.durationMs,
  }).from(aiAction)
    .leftJoin(user, eq(user.id, aiAction.userId))
    .leftJoin(oauthClient, eq(oauthClient.clientId, aiAction.clientId))
    .where(and(
      eq(aiAction.tenantId, tenantId), eq(aiAction.source, source),
      before ? sql`(${aiAction.at}, ${aiAction.id}) < (${before.at.toISOString()}::timestamptz, ${before.id}::uuid)` : undefined,
    ))
    .orderBy(desc(aiAction.at), desc(aiAction.id))
    .limit(ACTIONS_PAGE + 1);
  return { rows: rows.slice(0, ACTIONS_PAGE), more: rows.length > ACTIONS_PAGE };
}
