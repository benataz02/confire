import { call, ORPCError } from "@orpc/server";
import { modelMessagesToUIMessages, type ContentPart, type ModelMessage } from "@tanstack/ai";
import { z } from "zod";
import { db, assistantSettings, DocLineZ, type DocLine } from "@confire/db";
import { adminProcedure, userProcedure } from "../orpc/base.ts";
import { configsRouter } from "../configurator/router.ts";
import { assertSap } from "../access/sap-access.ts";
import { extractInto } from "./extract.ts";
import { fileParts, FileRefZ, type FileRef } from "./files.ts";
import { ASSISTANT_MODEL, available } from "./model.ts";
import {
  appendMessages, blankThread, deleteThread, dehydrate, lastDrop, linkProject, listThreads, ownThread, setThread,
  threadFor, withThread, type Thread, withoutContext,
} from "./threads.ts";
import { userAutoWrite, workspaceAutoWrite } from "./auto.ts";
import { assistantOn, limitOf, monthUsage, offReason, rateLimit, usageReport } from "./usage.ts";
import { actions, ActionsZ, mcpReport } from "./actions.ts";
import { t as text } from "../platform/i18n/index.ts";
import { mcpUrl } from "../platform/tenant.ts";
import { eq } from "drizzle-orm";


/** The External AI (MCP) switch: off unless an admin turned it on. */
const mcpOn = async (tenantId: string) =>
  (await db.select({ mcp: assistantSettings.mcp }).from(assistantSettings).where(eq(assistantSettings.tenantId, tenantId)).limit(1))[0]?.mcp ?? false;

// The assistant's fixed steps (spec §4.1), called by the panel: start the quotation read_request proposed,
// with its configuration (`start`, no model call), and read its values (`extract`, a drop on a configuration's page).
// A drop anywhere else is a chat turn (route.ts), which decides what the files are for. Each step's
// result is written into the thread as a tool call and its result, so the chat and the panel read
// one history and the chat model can refer back to them.

const isAdmin = (role: string) => role === "admin" || role === "owner";

/** One step's call and result, as the chat model would have made them. */
function toolPair(name: string, result: unknown): ModelMessage[] {
  const id = `${name}_${crypto.randomUUID()}`;
  return [
    { role: "assistant", content: null, toolCalls: [{ id, type: "function", function: { name, arguments: "{}" } }] },
    { role: "tool", toolCallId: id, content: JSON.stringify(result) },
  ];
}

const userMessage = (parts: ContentPart[], text: string): ModelMessage => ({
  role: "user", content: [...parts, ...(text.trim() ? [{ type: "text" as const, content: text }] : [])],
});

/** Store, then answer what was stored, as the panel draws it: no file bytes either way. */
async function append(threadId: string, msgs: ModelMessage[], title?: string) {
  return modelMessagesToUIMessages(await appendMessages(threadId, msgs.map(dehydrate), title));
}

/** A general thread's configuration, started (configure-lines spec §5.11): made by `configs.create` with the caller's
 *  headers (their SAP access and license apply) before any quotation exists, the thread linked to it (and
 *  `thread.configId` set, for the rest of a chat run). The drop stays the chat's: there is no quotation yet to file
 *  it on. Answers the configuration and its line (the one made when no lines were given). */
export async function startConfiguration(
  ctx: { headers: Headers; tenantId: string; userId: string }, t: Thread,
  input: { modelId: string; lines?: DocLine[] },
): Promise<{ configId: string; line: { ItemCode: string; Quantity: number; ItemDescription?: string } }> {
  // Read again: a chat run's thread is as it was when the run began, and a report_set earlier in the
  // same run may have made it a report's.
  const now = await ownThread(ctx.tenantId, ctx.userId, t.id);
  if (now.configId) throw new ORPCError("BAD_REQUEST", { message: text("CHAT_HAS_CONFIG") });
  // A report's chat stays the report's (reports spec §4): it never adopts a configuration.
  if (now.reportId) throw new ORPCError("BAD_REQUEST", { message: text("CHAT_IS_REPORT") });
  const { configId, line } = await call(configsRouter.create, { modelId: input.modelId, ...(input.lines ? { lines: input.lines } : {}) },
    { context: { headers: ctx.headers, assistantThreadId: t.id } });
  await linkProject(t.id, configId);
  t.configId = configId;
  return { configId, line };
}

export const assistantRouter = {
  /** The panel's empty state: on, over budget, and whether to show the Settings link. Never throws. */
  status: userProcedure.handler(async ({ context }) => {
    const reason = await offReason(context.tenantId);
    return {
      enabled: reason === null,
      /** why not: "switch" (an admin turns it on in Settings) or "no_key" (the server has no API key) */
      reason,
      limitReached: (await monthUsage(context.tenantId)).cost >= (await limitOf(context.tenantId)),
      isAdminHint: isAdmin(context.role),
      /** auto mode (b1-tools spec §5.3): whether the workspace allows it (the chat box draws the
       *  toggle only then), and this user's own switch */
      autoWrite: { allowed: await workspaceAutoWrite(context.tenantId), on: await userAutoWrite(context.tenantId, context.userId) },
    };
  }),

  /** One of this user's threads by id (one picked in the drawer, a report's), else theirs for a configuration, else their latest
   *  general one. */
  thread: userProcedure
    .input(z.object({ configId: z.uuid().optional(), id: z.uuid().optional() }))
    .handler(async ({ input, context }) => {
      const t = input.id
        ? await ownThread(context.tenantId, context.userId, input.id)
        : await threadFor(context.tenantId, context.userId, input.configId ?? null);
      // A configuration's chat reads it: Read on SAP's Quotations, as the configuration itself (configs.get).
      if (t.configId) await assertSap(context, "read", "Quotations");
      return { id: t.id, configId: t.configId, reportId: t.reportId, messages: modelMessagesToUIMessages(withoutContext(t.messages)) };
    }),

  /** New chat: a blank general thread (the user's blank one, if there is one). A configuration's chat
   *  starts over by Delete: the next open makes a fresh one. */
  newThread: userProcedure
    .input(z.object({}).optional())
    .handler(async ({ context }) => ({ id: (await blankThread(context.tenantId, context.userId)).id })),

  /** The panel drawer's chat list: this user's own, pinned first, optionally searched. */
  threads: userProcedure
    .input(z.object({ q: z.string().max(200).optional() }).optional())
    .handler(({ input, context }) => listThreads(context.tenantId, context.userId, input?.q)),

  renameThread: userProcedure
    .input(z.object({ id: z.uuid(), title: z.string().trim().min(1).max(200) }))
    .handler(({ input, context }) => setThread(context.tenantId, context.userId, input.id, { title: input.title })),

  pinThread: userProcedure
    .input(z.object({ id: z.uuid(), pinned: z.boolean() }))
    .handler(({ input, context }) => setThread(context.tenantId, context.userId, input.id, { pinned: input.pinned })),

  deleteThread: userProcedure
    .input(z.object({ id: z.uuid() }))
    .handler(({ input, context }) => deleteThread(context.tenantId, context.userId, input.id)),

  /** Start the confirmed configuration from a general thread (read_request's card): the thread becomes the
   *  configuration's. No model call. Answers the `configId` and its line. */
  start: userProcedure
    .input(z.object({
      threadId: z.uuid(), modelId: z.uuid(), lines: z.array(DocLineZ).min(1).max(500).optional(),
      customer: z.object({ cardCode: z.string().min(1).max(15), cardName: z.string().max(100) }).optional(),
    }))
    .handler(async ({ input, context }) => {
      rateLimit(context.userId);
      const t = await ownThread(context.tenantId, context.userId, input.threadId);
      const r = await startConfiguration(context, t, { modelId: input.modelId, lines: input.lines });
      // The customer the user confirmed: the chat's to remember until the quotation is posted (there is none yet).
      if (input.customer) await appendMessages(t.id, [{ role: "assistant", content: text("CHAT_CUSTOMER", input.customer.cardName, input.customer.cardCode) }]);
      return r;
    }),

  /** Read values into the thread's configuration: the files and text given, or the last drop. */
  extract: userProcedure
    .input(z.object({
      threadId: z.uuid(), configId: z.uuid(),
      text: z.string().max(50_000).optional(), refs: z.array(FileRefZ).max(10).optional(),
    }))
    .handler(async ({ input, context }) => {
      const t = await ownThread(context.tenantId, context.userId, input.threadId);
      if (t.configId !== input.configId) throw new ORPCError("BAD_REQUEST", { message: text("CHAT_OTHER_CONFIG") });
      await assertSap(context, "read", "Quotations");
      return withThread(t.id, async () => {
        rateLimit(context.userId);
        const given = !!input.text?.trim() || !!input.refs?.length;
        const drop = given ? { refs: (input.refs ?? []) as FileRef[], text: input.text ?? "" } : lastDrop(t.messages);
        if (!drop) throw new ORPCError("BAD_REQUEST", { message: text("CHAT_NO_DROP") });
        const result = await extractInto(
          { headers: context.headers, tenantId: context.tenantId, userId: context.userId, threadId: t.id }, input.configId, drop,
        );
        const user = given ? [userMessage(await fileParts(context.tenantId, drop.refs, { configId: input.configId, threadId: t.id }), drop.text)] : [];
        return { messages: await append(t.id, [...user, ...toolPair("extract_values", result)]), result };
      });
    }),

  /** The switches, whether this server can call Claude at all (an API key is set), and the MCP
   *  connector address the External AI switch opens (spec §4.10). */
  settings: adminProcedure.handler(async ({ context }) => ({
    assistant: await assistantOn(context.tenantId), b1AutoWrite: await workspaceAutoWrite(context.tenantId),
    mcp: await mcpOn(context.tenantId), mcpUrl, available: available(),
  })),

  /** `b1AutoWrite` off stops auto mode at once for everyone: every write is read for it. */
  saveSettings: adminProcedure
    .input(z.object({
      assistant: z.boolean(), b1AutoWrite: z.boolean().optional(), mcp: z.boolean().optional(),
    }))
    .handler(async ({ input, context }) => {
      const set = {
        assistant: input.assistant,
        ...(input.b1AutoWrite !== undefined ? { b1AutoWrite: input.b1AutoWrite } : {}),
        ...(input.mcp !== undefined ? { mcp: input.mcp } : {}),
      };
      await db.insert(assistantSettings).values({ tenantId: context.tenantId, ...set })
        .onConflictDoUpdate({ target: assistantSettings.tenantId, set: { ...set, updatedAt: new Date() } });
      return {
        assistant: input.assistant, b1AutoWrite: await workspaceAutoWrite(context.tenantId),
        mcp: await mcpOn(context.tenantId), mcpUrl, available: available(),
      };
    }),

  /** This month's spend against the limit, and the configurations it went to. */
  usage: adminProcedure.handler(async ({ context }) => ({
    ...(await monthUsage(context.tenantId)), limit: await limitOf(context.tenantId), model: ASSISTANT_MODEL,
  })),

  /** The AI usage page: this month by day, kind and user, and the last six months. */
  usageReport: adminProcedure.handler(({ context }) => usageReport(context.tenantId)),
  /** The same page's MCP view: tool calls from the users' own AI (no cost to Confire). */
  mcpReport: adminProcedure.handler(({ context }) => mcpReport(context.tenantId)),
  /** The AI's action log, newest first, a page at a time. */
  actions: adminProcedure.input(ActionsZ).handler(({ input, context }) => actions(context.tenantId, input.source, input.before)),
};
