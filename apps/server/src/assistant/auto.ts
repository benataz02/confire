import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, assistantFile, assistantSettings, assistantThread, configuration, quotation, quotationEvent, quotationFile } from "@confire/db";
import { getUserState } from "../views/ui-views.ts";

// Auto mode (b1-tools spec §5.3): whether a b1.write/b1.copy posts at once or answers a proposal the
// user posts with a click. Read on every write, never sent by the client with one.

/** The user's own switch, a `ui_user_state` entry the chat box's toggle writes (views.setState). */
export const AUTO_WRITE_KEY = "assistant:autoWrite";

export const workspaceAutoWrite = async (tenantId: string): Promise<boolean> => {
  const [s] = await db.select({ on: assistantSettings.b1AutoWrite }).from(assistantSettings)
    .where(eq(assistantSettings.tenantId, tenantId)).limit(1);
  return !!s?.on;
};

export const userAutoWrite = async (tenantId: string, userId: string): Promise<boolean> =>
  (await getUserState(tenantId, userId, AUTO_WRITE_KEY)) === true;

/** The tools whose answer can carry text a client wrote: the customers' requests and the quotations list (a posted
 *  request's reference and comments are in SAP's header), and — named by the input field holding it — any quotation
 *  a client wrote into (posted from its request, or one the customer answered or commented on in the portal), a
 *  configuration of a request or of such a quotation, or a post of a request. Read by the chat's guard (route.ts). */
const CLIENT_CONTENT_TOOLS: ReadonlySet<string> = new Set(["quotations_rows", "requests_rows", "requests_get"]);
const CLIENT_QUOTATION_TOOLS: ReadonlySet<string> = new Set(["quotations_get", "timeline_list"]);
const CLIENT_BLOCK_TOOLS: Readonly<Record<string, string>> = {
  configs_get: "id", configs_calculate: "id", configs_select: "configId", configs_similar: "id",
};

const UUID = /^[0-9a-f-]{36}$/i;
/** A quotation a client wrote into: posted from its request, or any event of the customer's on it (a comment,
 *  a file, an answer). */
const clientWrote = sql`(${quotation.fromPortal} or exists (select 1 from ${quotationEvent}
  where ${quotationEvent.quotationId} = ${quotation.id} and ${quotationEvent.actorSide} = 'external'))`;

/** `ref`: a quotation by Confire id or SAP DocEntry (any company: failing closed), in this workspace. */
async function isClientQuotation(tenantId: string, ref: { id?: unknown; docEntry?: unknown }): Promise<boolean> {
  const by = typeof ref.id === "string" && UUID.test(ref.id) ? eq(quotation.id, ref.id)
    : Number.isInteger(ref.docEntry) ? eq(quotation.b1DocEntry, ref.docEntry as number) : null;
  if (!by) return false;
  const [q] = await db.select({ id: quotation.id }).from(quotation).where(and(eq(quotation.tenantId, tenantId), by, clientWrote)).limit(1);
  return !!q;
}

/** A configuration of a request, or of a quotation a client wrote into, in this workspace. */
async function isClientBlock(tenantId: string, configId: unknown): Promise<boolean> {
  if (typeof configId !== "string" || !UUID.test(configId)) return false;
  const [p] = await db.select({ id: configuration.id }).from(configuration)
    .leftJoin(quotation, eq(quotation.id, configuration.quotationId))
    .where(and(eq(configuration.id, configId), eq(configuration.tenantId, tenantId),
      or(isNotNull(configuration.requestId), and(isNotNull(quotation.id), clientWrote)))).limit(1);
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
  const a = (args ?? {}) as Record<string, unknown>;
  if (CLIENT_QUOTATION_TOOLS.has(toolName)) return isClientQuotation(tenantId, a);
  if (toolName === "post_quotation") return typeof a.requestId === "string";
  const field = CLIENT_BLOCK_TOOLS[toolName];
  return field ? isClientBlock(tenantId, a[field]) : false;
}

/** The chat holds client content: a drop in the thread, any file of its block's quotation (the portal
 *  client's uploads included), a block of a quotation a client wrote into, or an earlier run that read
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
  if (await isClientBlock(tenantId, t.configId)) return true;
  const [file] = await db.select({ id: quotationFile.id }).from(quotationFile)
    .innerJoin(configuration, eq(configuration.quotationId, quotationFile.quotationId))
    .where(and(eq(quotationFile.tenantId, tenantId), eq(configuration.id, t.configId))).limit(1);
  return !!file;
}

/** Both switches on, and none of the exceptions: no client content in the chat (files, a client's
 *  quotation, a read of what a client wrote — this run's or an earlier one's), not an Invoice (copied or
 *  written, it posts to the accounts and is undone only by a credit memo), not an MCP call — Confire cannot see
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
