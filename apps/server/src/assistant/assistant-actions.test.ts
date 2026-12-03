import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { chat, toolDefinition } from "@tanstack/ai";
import { fakeText } from "@tanstack/ai/testing";
import { z } from "zod";
import { db, aiAction } from "@confire/db";
import { actionLog, actions, ACTIONS_PAGE, mcpReport, RESULT_CAP } from "./actions.ts";
import { makeTenant } from "../../test/harness.ts";

// The AI's action log: every chat tool call, with its arguments and answer; the MCP report; the pages.
// The MCP side's own write is in mcp.test.ts.

describe.skipIf(!process.env.DATABASE_URL)("action log", () => {
  test("the chat logs each tool call: arguments, the answer (capped) or the error, its thread and configuration", async () => {
    const { tenantId } = await makeTenant();
    const configId = crypto.randomUUID();
    const m = { tenantId, userId: "u1", threadId: crypto.randomUUID(), configId, kind: "chat" as const };
    const big = toolDefinition({ name: "big", description: "x", inputSchema: z.object({ q: z.string() }) }).server(async () => ({ s: "x".repeat(RESULT_CAP * 2) }));
    const boom = toolDefinition({ name: "boom", description: "x", inputSchema: z.object({}) }).server(async () => { throw new Error("no luck"); });
    const fake = fakeText();
    fake.setResponses([{ toolCalls: [{ name: "big", input: { q: "brackets" } }, { name: "boom", input: {} }] }, { text: "done" }]);
    for await (const _ of chat({ adapter: fake, threadId: "t1", messages: [{ role: "user", content: "hi" }], tools: [big, boom], middleware: [actionLog(m)] }));
    const rows = await db.select().from(aiAction).where(eq(aiAction.tenantId, tenantId));
    const by = Object.fromEntries(rows.map((r) => [r.tool, r]));
    expect(by.big).toMatchObject({ source: "chat", userId: "u1", threadId: m.threadId, configurationId: configId, args: { q: "brackets" }, ok: true, error: null });
    expect(by.big!.result!.length).toBe(RESULT_CAP + 1); // cut, with its ellipsis
    expect(by.boom).toMatchObject({ ok: false, result: null });
    expect(by.boom!.error).toContain("no luck");
  });

  test("mcpReport: this month's MCP calls by tool, client and user; SAP writes posted or not; chat calls and last month apart", async () => {
    const { tenantId } = await makeTenant();
    const row = { tenantId, source: "mcp" as const, clientId: "claude", args: {}, durationMs: 5 };
    const lastMonth = new Date(); lastMonth.setUTCDate(1); lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    await db.insert(aiAction).values([
      { ...row, userId: "a", tool: "configs_get", ok: true, result: "{}" },
      { ...row, userId: "a", tool: "b1_write", ok: true, result: '{"posted":false,"note":"Not posted: the user declined."}' },
      { ...row, userId: "b", tool: "b1_write", ok: true, result: '{"docEntry":1}', clientId: "chatgpt" },
      { ...row, userId: "b", tool: "b1_read", ok: false, error: "nope" },
      { ...row, userId: "a", tool: "configs_get", ok: true, at: lastMonth },
      { ...row, source: "chat", userId: "a", tool: "configs_get", ok: true, clientId: null },
    ]);
    const r = await mcpReport(tenantId);
    expect(r.totals).toEqual({ calls: 4, errors: 1, users: 2, clients: 2, posted: 1, notPosted: 1 });
    expect(r.tools.map((t) => [t.tool, t.calls, t.errors]).sort()).toEqual([["b1_read", 1, 1], ["b1_write", 2, 0], ["configs_get", 1, 0]]);
    // No oauth_client row: the client is shown by its id.
    expect(r.clients.map((c) => [c.client, c.calls])).toEqual([["claude", 3], ["chatgpt", 1]]);
    expect(r.users.map((u) => [u.userId, u.calls, u.tools]).sort()).toEqual([["a", 2, 2], ["b", 2, 2]]);
    expect(r.days.at(-1)).toMatchObject({ calls: 4, errors: 1 });
    expect(r.months.map((x) => x.calls)).toEqual([0, 0, 0, 0, 1, 4]);
  });

  test("actions: newest first, a page at a time, one source", async () => {
    const { tenantId } = await makeTenant();
    const at = Date.now();
    await db.insert(aiAction).values(Array.from({ length: ACTIONS_PAGE + 5 }, (_, i) => ({
      tenantId, userId: "a", source: "chat" as const, tool: `t${i}`, ok: true, durationMs: 1, at: new Date(at - i * 1000),
    })));
    await db.insert(aiAction).values({ tenantId, userId: "a", source: "mcp", tool: "other", ok: true, durationMs: 1 });
    const p1 = await actions(tenantId, "chat");
    expect(p1.rows).toHaveLength(ACTIONS_PAGE);
    expect(p1.more).toBe(true);
    expect(p1.rows[0]!.tool).toBe("t0");
    const last = p1.rows.at(-1)!;
    const p2 = await actions(tenantId, "chat", { at: last.at, id: last.id });
    expect(p2.rows.map((r) => r.tool)).toEqual(["t100", "t101", "t102", "t103", "t104"]);
    expect(p2.more).toBe(false);
  });
});
