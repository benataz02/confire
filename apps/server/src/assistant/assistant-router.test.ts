import { afterEach, describe, expect, test } from "bun:test";
import { mcpUrl } from "../platform/tenant.ts";
import { and, eq } from "drizzle-orm";
import { fakeText, type FakeTextAdapter } from "@tanstack/ai/testing";
import { db, aiUsage, assistantSettings, assistantThread, configModel, configuration, DEFAULT_PRESETS, quotationEvent, quotationFile, request } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { fileParts, type FileRef } from "./files.ts";
import { readRequest } from "./intake.ts";
import { appendMessages, dehydrate } from "./threads.ts";
import { useTestAdapter } from "./model.ts";
import { limitOf } from "./usage.ts";
import { router } from "../orpc/router.ts";
import { call, makeTenant, makeUser, tenantHeaders, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";

// The assistant's procedures (spec §4.1): the fixed steps — start the quotation read_request proposed,
// with its configured product, read its values — plus the switch and the month's usage for admins. A drop is a chat turn
// (route.ts), stored here as the route stores it (`dropTurn`).

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const PDF = Buffer.from("%PDF-1.7 RFQ ACME bracket");
afterEach(() => useTestAdapter(null));

async function world() {
  const { tenantId, slug } = await makeTenant();
  const admin = await makeUser("admin", tenantId);
  const member = await makeUser("member", tenantId);
  await db.insert(assistantSettings).values({ tenantId, assistant: true });
  const [m] = await db.insert(configModel).values({
    tenantId, name: "Cable", definition: { ...TEST_MODEL, description: "Steel and aluminium cables" },
  }).returning({ id: configModel.id });
  const as = (u: { cookie: string }) => ({ context: { headers: tenantHeaders(slug, u.cookie) } });
  const fake = fakeText();
  useTestAdapter(fake);
  return { tenantId, slug, admin, member, modelId: m!.id, staff: as(member), adminCtx: as(admin), fake, as };
}

/** A drop as the panel makes one: a new general thread, one uploaded assistant file. */
async function drop(w: Awaited<ReturnType<typeof world>>) {
  const { id: threadId } = await call(router.assistant.newThread, undefined, w.staff);
  const { assistantFileRoutes } = await import("./files.ts");
  const res = await assistantFileRoutes().request(`/files/${w.slug}/assistant/${threadId}?name=RFQ_ACME.pdf`, {
    method: "POST", body: new Uint8Array(PDF), headers: { cookie: w.member.cookie },
  });
  const { ref } = (await res.json()) as { ref: FileRef };
  return { threadId, ref };
}

/** The drop's turn as the chat route stores it: the files, then the user's words. */
async function dropTurn(w: Awaited<ReturnType<typeof world>>, threadId: string, refs: FileRef[], text: string) {
  const parts = await fileParts(w.tenantId, refs, { threadId });
  await appendMessages(threadId, [dehydrate({ role: "user", content: [...parts, { type: "text", content: text }] })], text);
  return parts;
}

const LINE = { partCode: "CAB-3", description: "Cable 3 m", quantity: null, length: 3000, width: null };
const proposalFor = (fake: FakeTextAdapter<string>, modelId: string | null) =>
  fake.setResponses([{ text: JSON.stringify({ modelId, why: "A cable is asked for", customer: { name: "ACME", emailDomain: "acme.test" }, lines: [LINE] }) }]);

describe.skipIf(!process.env.DATABASE_URL)("assistant router", () => {
  test("read_request proposes the tenant's model, never a foreign id, and meters", async () => {
    const w = await world();
    const { threadId, ref } = await drop(w);
    const parts = await dropTurn(w, threadId, [ref], "Please quote 50 cables");
    const meter = { tenantId: w.tenantId, userId: w.member.userId, threadId, configId: null, kind: "intake" as const };
    proposalFor(w.fake, w.modelId);
    const p = await readRequest({ headers: w.staff.context.headers, tenantId: w.tenantId }, { parts, text: "Please quote 50 cables", meter });
    expect(p).toMatchObject({ model: { id: w.modelId, name: "Cable" }, customers: [] });
    // the parts read as quotation lines on the model's quote item, with SAP's field names; no quantity read is 1
    expect(p.lines).toEqual([{ ItemCode: "CFG", Quantity: 1, ItemDescription: "Cable 3 m", U_CF_ItemCode: "CAB-3", Lengh1: 3000 }]);
    expect(p.customerError).toBeTruthy(); // no SAP here: the card's value help still works
    const [t] = await db.select().from(assistantThread).where(eq(assistantThread.id, threadId));
    expect(JSON.stringify(t!.messages)).not.toContain(PDF.toString("base64"));
    expect(await db.select().from(aiUsage).where(and(eq(aiUsage.tenantId, w.tenantId), eq(aiUsage.threadId, threadId)))).toHaveLength(1);
    // the request names a model that is not this tenant's: no proposal, never a foreign id
    proposalFor(w.fake, null);
    expect((await readRequest({ headers: w.staff.context.headers, tenantId: w.tenantId }, { parts, text: "x", meter })).model).toBeNull();
  });

  test("start makes the configuration over the proposed lines, links the thread, and remembers the customer", async () => {
    const w = await world();
    const { threadId, ref } = await drop(w);
    await dropTurn(w, threadId, [ref], "50 cables");
    const lines = [{ ItemCode: "CFG", Quantity: 50, U_CF_ItemCode: "CAB-3" }];
    const { configId, line } = await call(router.assistant.start, { threadId, modelId: w.modelId, lines, customer: { cardCode: "C1", cardName: "ACME" } }, w.staff);
    expect(line).toMatchObject({ ItemCode: "CFG" });
    const [c] = await db.select().from(configuration).where(eq(configuration.id, configId));
    expect(c).toMatchObject({ b1DocEntry: null, modelId: w.modelId, tables: { lines } });
    const [t] = await db.select().from(assistantThread).where(eq(assistantThread.id, threadId));
    expect(t!.configurationId).toBe(configId);
    expect(JSON.stringify(t!.messages.at(-1))).toContain("ACME (C1)");
    // nothing of a quotation exists before it is posted
    expect(await db.select().from(request).where(eq(request.tenantId, w.tenantId))).toEqual([]);
    // a configuration's thread starts nothing else
    expect(await codeOf(call(router.assistant.start, { threadId, modelId: w.modelId }, w.staff))).toBe("BAD_REQUEST");
  });

  test("extract after start reads the last drop and appends extract_values", async () => {
    const w = await world();
    const { threadId, ref } = await drop(w);
    await dropTurn(w, threadId, [ref], "50 cables");
    const { configId: id } = await call(router.assistant.start, { threadId, modelId: w.modelId }, w.staff);
    let sent = "";
    w.fake.setResponses([({ request }) => {
      sent = JSON.stringify(request.messages);
      return { text: JSON.stringify({ set: [{ key: "material", value: "steel", source: { file: "RFQ_ACME.pdf", page: 1, quote: "STEEL" } }], batches: null, tables: [], unsure: [], notes: [] }) };
    }]);
    const r = await call(router.assistant.extract, { threadId, configId: id }, w.staff);
    expect(sent).toContain("RFQ_ACME.pdf");
    expect(sent).toContain("50 cables");
    expect(r.result.applied.map((a) => a.key)).toEqual(["material"]);
    expect((await db.select().from(configuration).where(eq(configuration.id, id)))[0]!.entries).toEqual({ material: "steel" });
    const [t] = await db.select().from(assistantThread).where(eq(assistantThread.id, threadId));
    expect(t!.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(JSON.stringify(t!.messages.at(-2))).toContain("extract_values");
    // a refusal appends nothing: posted, it is the quotation's edit's, not a chat of one who only reads Quotations
    await db.update(configuration).set({ b1DocEntry: 9, b1Company: TEST_COMPANY }).where(eq(configuration.id, id));
    await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "read" } });
    expect(await codeOf(call(router.assistant.extract, { threadId, configId: id }, w.staff))).toBe("CONFLICT");
    expect((await db.select().from(assistantThread).where(eq(assistantThread.id, threadId)))[0]!.messages).toHaveLength(3);
  });

  test("settings and usage are admin-only; status never throws", async () => {
    const w = await world();
    expect(await codeOf(call(router.assistant.settings, undefined, w.staff))).toBe("FORBIDDEN");
    expect(await codeOf(call(router.assistant.usage, undefined, w.staff))).toBe("FORBIDDEN");
    await call(router.assistant.saveSettings, { assistant: false }, w.adminCtx);
    expect(await call(router.assistant.settings, undefined, w.adminCtx)).toEqual({ assistant: false, mcp: false, mcpUrl, available: true });
    expect(await call(router.assistant.status, undefined, w.staff)).toEqual({ enabled: false, reason: "switch", limitReached: false, isAdminHint: false });
    await call(router.assistant.saveSettings, { assistant: true }, w.adminCtx);
    await db.insert(aiUsage).values({
      tenantId: w.tenantId, userId: "u", configurationId: crypto.randomUUID(), model: "claude-sonnet-5-5", kind: "chat",
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: String(await limitOf(w.tenantId)),
    });
    expect(await call(router.assistant.status, undefined, w.adminCtx)).toEqual({ enabled: true, reason: null, limitReached: true, isAdminHint: true });
    // switched on, but the server has no API key: say that, not "turn it on in Settings"
    useTestAdapter(null);
    expect(await call(router.assistant.status, undefined, w.adminCtx)).toMatchObject({ enabled: false, reason: "no_key" });
    expect(await call(router.assistant.usage, undefined, w.adminCtx)).toMatchObject({ cost: await limitOf(w.tenantId), limit: await limitOf(w.tenantId), assisted: 1 });
  });

  test("configs.models carries each model's description", async () => {
    const w = await world();
    expect(await call(router.configs.models, undefined, w.staff)).toEqual([{ id: w.modelId, name: "Cable", description: "Steel and aluminium cables", quoteItemCode: "CFG" }]);
  });

  test("thread answers the stored history as UI messages", async () => {
    const w = await world();
    const { threadId, ref } = await drop(w);
    await dropTurn(w, threadId, [ref], "50 cables");
    const t = await call(router.assistant.thread, {}, w.staff);
    expect(t.id).toBe(threadId);
    expect(t.messages.map((m) => m.role)).toEqual(["user"]);
    expect(t.messages[0]!.parts.find((p) => p.type === "document")).toMatchObject({ metadata: { title: "RFQ_ACME.pdf" } });
  });
});
