import { ORPCError } from "@orpc/server";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, assistantFile, assistantSettings, assistantThread, configuration, configurationFile } from "@confire/db";
import { getUserState } from "../ui-views.ts";
import { t } from "../i18n/index.ts";

// Auto mode (b1-tools spec §5.3): whether a b1.write/b1.copy posts at once or answers a proposal the
// user posts with a click. Read on every write, never sent by the client with one.

/** The user's own switch, a `ui_user_state` entry the chat box's toggle writes (views.setState). */
export const AUTO_WRITE_KEY = "assistant:autoWrite";

export const workspaceAutoWrite = async (tenantId: string): Promise<boolean> => {
  const [s] = await db.select({ on: assistantSettings.b1AutoWrite }).from(assistantSettings)
    .where(eq(assistantSettings.tenantId, tenantId)).limit(1);
  return !!s?.on;
};

/** The SAP entity sets an admin switched off for the assistant and MCP (Settings → Assistant). */
export const sapOff = async (tenantId: string): Promise<Set<string>> => {
  const [s] = await db.select({ off: assistantSettings.b1Off }).from(assistantSettings)
    .where(eq(assistantSettings.tenantId, tenantId)).limit(1);
  return new Set(s?.off ?? []);
};

/** Refuses a call naming a switched-off set. The b1 router is the assistant's own (chat, MCP, its
 *  cards), so it always checks; a router the pages share checks only under `fromAi`. */
export async function assertSapOn(tenantId: string, ...entities: string[]): Promise<void> {
  const off = await sapOff(tenantId);
  const hit = entities.filter((e) => off.has(e));
  if (hit.length) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_AI_OFF", hit.join(", ")) });
}

/** A call made by the chat's tools or over MCP: contexts no request can fill (orpc/base.ts). */
export const fromAi = (c: { assistantThreadId?: string; mcpUserId?: string }): boolean => !!(c.assistantThreadId || c.mcpUserId);

export const userAutoWrite = async (tenantId: string, userId: string): Promise<boolean> =>
  (await getUserState(tenantId, userId, AUTO_WRITE_KEY)) === true;

/** The tools whose answer can carry text a client wrote: a client's request lists (their names), and
 *  — named by the input field holding the configuration — any configuration that is a client's
 *  request (its entries, its comments on the timeline, its name). Read by the chat's guard (route.ts). */
export const CLIENT_CONTENT_TOOLS: ReadonlySet<string> = new Set(["requests_rows"]);
export const CLIENT_PROJECT_TOOLS: Readonly<Record<string, string>> = {
  configs_get: "id", configs_calculate: "id", configs_select: "id", configs_similar: "id",
  propose_quotation: "configIds", timeline_list: "configId",
};

/** A configuration that is a client's request (portal), in this workspace. */
export async function isClientProject(tenantId: string, configId: unknown): Promise<boolean> {
  if (typeof configId !== "string" || !/^[0-9a-f-]{36}$/i.test(configId)) return false;
  const [p] = await db.select({ id: configuration.id }).from(configuration)
    .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId), isNotNull(configuration.portalCardCode))).limit(1);
  return !!p;
}

/** Whether a tool call reads content a client wrote (before it runs: the guard taints the run first,
 *  so a write later in the same step already sees it). */
export async function readsClientContent(tenantId: string, toolName: string, args: unknown): Promise<boolean> {
  if (CLIENT_CONTENT_TOOLS.has(toolName)) return true;
  // A report over Confire's configurations reads their names and customers, a client's requests'
  // among them (reports spec §5.3). One over SAP alone reads no client's words.
  if (toolName === "report_set") {
    const datasets = ((args as { definition?: { datasets?: Record<string, { from?: { source?: string }[] }> } } | null)?.definition?.datasets) ?? {};
    return Object.values(datasets).some((d) => (d?.from ?? []).some((s) => s?.source === "confire"));
  }
  const field = CLIENT_PROJECT_TOOLS[toolName];
  if (!field) return false;
  // propose_quotation names several (configIds): any client's request among them taints.
  const ids = [(args as Record<string, unknown> | null)?.[field]].flat();
  return (await Promise.all(ids.map((id) => isClientProject(tenantId, id)))).some(Boolean);
}

/** The chat holds client content: a drop in the thread, any file of its configuration (the portal
 *  client's uploads included), a configuration that is a client's request, or an earlier run that read
 *  something a client wrote (its assistant messages carry `clientContent`, route.ts). That is where
 *  text written to steer the model comes from. */
export async function chatHasClientContent(tenantId: string, userId: string, threadId: string): Promise<boolean> {
  const [t] = await db.select({
    configId: assistantThread.configurationId,
    read: sql<boolean>`exists (select 1 from jsonb_array_elements(${assistantThread.messages}) m where m->'metadata'->>'clientContent' = 'true')`,
  }).from(assistantThread)
    .where(and(eq(assistantThread.id, threadId), eq(assistantThread.tenantId, tenantId), eq(assistantThread.userId, userId)))
    .limit(1);
  // A thread that is not this user's is no reason to post: fail closed.
  if (!t) return true;
  if (t.read) return true;
  const [drop] = await db.select({ id: assistantFile.id }).from(assistantFile)
    .where(and(eq(assistantFile.threadId, threadId), eq(assistantFile.tenantId, tenantId))).limit(1);
  if (drop) return true;
  if (!t.configId) return false;
  if (await isClientProject(tenantId, t.configId)) return true;
  const [file] = await db.select({ id: configurationFile.id }).from(configurationFile)
    .where(and(eq(configurationFile.tenantId, tenantId), eq(configurationFile.configurationId, t.configId))).limit(1);
  return !!file;
}

/** Both switches on, and none of the exceptions: no client content in the chat (files, a client's
 *  request, a read of what a client wrote — this run's or an earlier one's), not an Invoice copy (it
 *  posts to the accounts and is undone only by a credit memo), not an MCP call — Confire cannot see
 *  what an external AI read, so over MCP every write is a proposal the user confirms (spec §4.10).
 *  No thread and no MCP = a browser call: no exception. */
export async function autoWrite(
  c: { tenantId: string; userId: string; assistantThreadId?: string; assistantClientContent?: boolean; mcpUserId?: string },
  o: { target: string },
): Promise<boolean> {
  if (o.target === "Invoices" || c.mcpUserId || c.assistantClientContent) return false;
  if (!(await workspaceAutoWrite(c.tenantId)) || !(await userAutoWrite(c.tenantId, c.userId))) return false;
  return !c.assistantThreadId || !(await chatHasClientContent(c.tenantId, c.userId, c.assistantThreadId));
}
