import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, assistantFile, assistantSettings, configModel, configuration, quotation, quotationEvent, quotationFile } from "@confire/db";
import { requireAdmin } from "../orpc/base.ts";
import { CHAT_TOOLS, GENERAL, pageFor, SKILL_TOOLS, SYSTEM, systemFor } from "./pages.ts";
import { SKILL_LIST, SKILLS, skillsFor } from "./skills.ts";
import { chat, convertSchemaToJsonSchema, toolDefinition, type AnyServerTool } from "@tanstack/ai";
import { fakeText } from "@tanstack/ai/testing";
import { CARD_FIELDS, chatTools, leanSchema, LIST_CAP, mcpTools, missingSources, procedureOf, skillTools, withoutVisuals, type ToolCtx } from "./tools.ts";
import { newThread, ownThread } from "./threads.ts";
import { MASTERDATA_TOOLS, MODEL_TOOLS } from "./model-tools.ts";
import { readsClientContent } from "./auto.ts";
import { PIPELINE_INPUT } from "../../test/fixtures/pipeline-report.ts";
import { router } from "../orpc/router.ts";
import { call, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The chat's tools (spec §4.3, §4.5): the existing procedures, run through their own builders with
// the request's headers, the same set on every page. The route is a hint; the builders are the permission.

const CHAT = { chat: "make it 200 wide" };
const NO_QUERY = { select: [], filter: [], orderby: [] };

test("registry: a block's page configures, a quotation's says which; unknown routes are general", () => {
  expect(pageFor("/$slug/quotations/$id_/configurations/$cid").kind).toBe("configure");
  const q1 = "5a1e9c3b-2d4f-4b6a-8c0e-7f9d1b3a5c2e";
  expect(pageFor("/$slug/quotations/$id").section({ dirty: false, params: { id: q1 } })).toContain("quotations_get");
  expect(pageFor("/$slug/quotations/$id").section({ dirty: false, params: { id: q1 } })).toContain(q1);
  expect(pageFor("/$slug/quotations/sap/$docEntry").section({ dirty: false, params: { docEntry: "41" } })).toContain("DocEntry 41");
  expect(pageFor("/$slug/models/$id").kind).toBe("model");
  expect(pageFor("/$slug/whatever").kind).toBe("general");
  expect(pageFor("/$slug/whatever")).toBe(GENERAL);
  for (const n of ["quotations_rows", "quotations_get", "quotations_create", "quotations_patch", "post_quotation", "timeline_list"]) expect(CHAT_TOOLS).toContain(n);
  for (const n of ["configs_rows", "configs_create", "requests_rows", "propose_quotation"]) expect(CHAT_TOOLS).not.toContain(n);
  expect([...CHAT_TOOLS]).toEqual([...CHAT_TOOLS].sort()); // a fixed order: the prompt prefix stays the same
});

test("no tool posts, and only the model skill's tools are admin-only", () => {
  expect(CHAT_TOOLS).not.toContain("configs_createQuote");
  const admin = new Set<string>([...MODEL_TOOLS, ...MASTERDATA_TOOLS]);
  for (const name of admin) expect(CHAT_TOOLS).toContain(name);
  for (const name of CHAT_TOOLS) {
    const p = procedureOf(name);
    expect(p?.["~orpc"].orderedMiddlewares.some((m) => m.middleware === requireAdmin) ?? false).toBe(admin.has(name));
  }
  // the check itself can see an admin procedure
  expect(router.assistant.settings["~orpc"].orderedMiddlewares.some((m) => m.middleware === requireAdmin)).toBe(true);
});

test("every builder route is the model page, and its note says what is open", () => {
  for (const r of ["/$slug/models/$id/", "/$slug/models/$id/parameter", "/$slug/models/$id/versions", "/$slug/models/new/", "/$slug/models/new/table"])
    expect(pageFor(r).kind).toBe("model");
  expect(pageFor("/$slug/models/").kind).toBe("general");
  const m1 = "0b8f3c2e-7a4d-4e1b-9c6a-2d5f8e1a3b7c";
  const note = pageFor("/$slug/models/$id/").section({ dirty: false, model: { id: m1, name: "Cable", dirty: true } });
  expect(note).toContain(`"Cable" (id ${m1})`);
  expect(note).toContain("unsaved edits");
  expect(note).toContain("model_get");
  expect(pageFor("/$slug/models/new/").section({ dirty: false, model: { id: null, name: "", dirty: false } })).toContain("a new, unsaved model");
});

test("the model skill is in the catalog, and the prompt routes to it", () => {
  expect(SKILL_LIST.map((s) => s.name)).toContain("model");
  expect(SYSTEM).toContain("→ model");
});

test("without the Configurator the chat offers only the report skill, under another fingerprint", async () => {
  const catalog = async (configurator: boolean) => {
    const fake = fakeText();
    let desc = "";
    fake.setResponses([({ request }) => { desc = (request.tools ?? []).find((x: { name: string }) => x.name === "load_skill")?.description ?? ""; return { text: "ok" }; }]);
    await chat({ adapter: fake, threadId: "t", messages: [{ role: "user", content: "hi" }], tools: [], middleware: [skillsFor(configurator).middleware], stream: false });
    return desc;
  };
  const [on, off] = [await catalog(true), await catalog(false)];
  for (const s of SKILL_LIST) expect(on).toContain(s.description);
  expect(off).toContain(SKILL_LIST.find((s) => s.name === "report")!.description);
  for (const s of SKILL_LIST.filter((s) => s.name !== "report")) expect(off).not.toContain(s.description);
  expect(skillsFor(false).fingerprint).not.toBe(skillsFor(true).fingerprint);
  // and the prompt routes to no skill it lacks
  expect(systemFor(false)).not.toMatch(/→ (configure|model)\b/);
  expect(systemFor(false)).toContain("→ report");
});

test("ask_user may carry a detail, drawn above its question: a plan to approve", () => {
  const ask = chatTools({ headers: new Headers(), tenantId: "t", userId: "u", thread: { id: "x" } as never, meter: {} as never, taint: { client: false } })
    .find((t) => t.name === "ask_user")!;
  // The engine validates a call through the schema's Standard Schema `validate`, as here.
  const schema = (ask as unknown as { inputSchema: { "~standard": { validate: (v: unknown) => { value?: { detail?: string }; issues?: unknown } } } }).inputSchema;
  const r = schema["~standard"].validate({ question: "Build it like this?", options: [{ label: "Yes, build it" }, { label: "Change something" }], detail: "- Width: 500–2000 mm" });
  expect(r.issues).toBeUndefined();
  expect(r.value?.detail).toBe("- Width: 500–2000 mm");
  expect(schema["~standard"].validate({ question: "Which?", options: [] }).issues).toBeDefined();
});

test("tool schemas go out lean: no regex beside a format, no ±2^53 bounds; zod still validates", () => {
  const max = Number.MAX_SAFE_INTEGER;
  expect(leanSchema({
    type: "object",
    properties: {
      id: { type: "string", format: "uuid", pattern: "^[0-9a-f-]+$" },
      n: { type: "integer", minimum: -max, maximum: max },
      top: { type: "integer", exclusiveMinimum: 0, maximum: 500 },
      code: { type: "string", pattern: "^[A-Z]+$" },
      byKey: { type: "object", propertyNames: { type: "string" }, additionalProperties: { type: "number" } },
      // a property's name is not a keyword, nor is a default's content
      format: { type: "string", default: { pattern: "x", format: "y" } },
      pattern: { type: "string" },
    },
  })).toEqual({
    type: "object",
    properties: {
      id: { type: "string", format: "uuid" },
      n: { type: "integer" },
      top: { type: "integer", exclusiveMinimum: 0, maximum: 500 },
      code: { type: "string", pattern: "^[A-Z]+$" },
      byKey: { type: "object", additionalProperties: { type: "number" } },
      format: { type: "string", default: { pattern: "x", format: "y" } },
      pattern: { type: "string" },
    },
  });
  const ctx = { headers: new Headers(), tenantId: "t", userId: "u", thread: { id: "x" } as never, meter: {} as never, taint: { client: false } };
  for (const tool of [...chatTools(ctx), ...mcpTools(() => ({ headers: new Headers() }))]) {
    const wire = JSON.stringify(convertSchemaToJsonSchema(tool.inputSchema));
    expect(wire).not.toContain(String(max));
    expect(wire).not.toContain("[0-9a-fA-F]{8}");
  }
  const get = chatTools(ctx).find((t) => t.name === "configs_get")!;
  expect((get.inputSchema as unknown as { "~standard": { validate: (v: unknown) => { issues?: unknown } } })["~standard"].validate({ id: "nope" }).issues).toBeDefined();
});

test("a skill's own tools: the model skill's and report_set, each in CHAT_TOOLS", () => {
  expect(SKILL_TOOLS.model!.toSorted()).toEqual([...MODEL_TOOLS, ...MASTERDATA_TOOLS].toSorted());
  expect(SKILL_TOOLS.report).toEqual(["report_set"]);
  for (const [skill, names] of Object.entries(SKILL_TOOLS)) {
    expect(SKILL_LIST.map((s) => s.name)).toContain(skill as never);
    for (const n of names) expect(CHAT_TOOLS).toContain(n);
  }
  expect(Object.values(SKILL_TOOLS).flat()).not.toContain("model_guide");
});

test("a skill's tools join the run once it loads the skill, as a mid-conversation addition", async () => {
  const tool = (name: string) => toolDefinition({ name, description: name, inputSchema: z.object({}) }).server(async () => ({ ok: true })) as AnyServerTool;
  const tools = ["quotations_rows", "model_get", "report_set"].map(tool);
  const fake = fakeText();
  // As chatAdapter() turns it on for the real adapter.
  Object.assign(fake, { midConversationChannels: { tools: true, systemPrompts: false } });
  const sent: { tools: string[]; changes: unknown }[] = [];
  const seen = (request: { tools?: { name: string }[]; midConversationChanges?: unknown }) =>
    sent.push({ tools: (request.tools ?? []).map((x) => x.name), changes: request.midConversationChanges });
  fake.setResponses([
    ({ request }) => { seen(request); return { toolCalls: [{ name: "load_skill", input: { name: "model" } }] }; },
    ({ request }) => { seen(request); return { text: "ok" }; },
  ]);
  await chat({ adapter: fake, threadId: "t", messages: [{ role: "user", content: "build a model" }], tools, middleware: [SKILLS, skillTools(tools)], stream: false });
  expect(sent[0]!.tools).toEqual(["quotations_rows", "load_skill"]);
  expect(sent[1]!.tools.toSorted()).toEqual(["load_skill", "model_get", "quotations_rows"]);
  // Added after load_skill's result (where the API takes a system message), the start point untouched:
  // the cached prefix holds.
  expect(sent[1]!.changes).toEqual({ start: { tools: ["quotations_rows", "load_skill"], systemPrompts: 0 }, changes: [{ before: 3, tools: ["model_get"] }] });
  // A history that called one keeps it defined, skill loaded or not.
  const later = skillTools(tools).onConfig!({} as never, { messages: [{ role: "assistant", content: null, toolCalls: [{ id: "1", type: "function", function: { name: "report_set", arguments: "{}" } }] }], tools: [tools[0]!], systemPrompts: [] } as never);
  expect((later as { tools: { name: string }[] }).tools.map((x) => x.name)).toEqual(["quotations_rows", "report_set"]);
});

test("the chat re-runs the intake steps and may ask: its history may hold their calls", () => {
  expect(CHAT_TOOLS).toEqual(expect.arrayContaining(["read_request", "extract_values", "ask_user"]));
});

test("tool results carry no drawing data", () => {
  expect(withoutVisuals({ form: { fields: {}, visuals: { hoja: {} } }, missing: [] })).toEqual({ form: { fields: {} }, missing: [] });
  expect(withoutVisuals({ rows: [] })).toEqual({ rows: [] });
});

test("missingSources names every unsourced write", () => {
  const id = crypto.randomUUID();
  expect(missingSources({ id, set: { a: 1, b: 2 }, batches: [5], sources: { a: CHAT } })).toEqual(["b", "batches"]);
  expect(missingSources({ id, tables: { holes: [] }, customer: { cardCode: "C1", cardName: "Acme" }, sources: {} })).toEqual(["holes", "customer"]);
  expect(missingSources({ id, unset: ["a"], name: "x", sources: {} })).toEqual([]);
});

describe.skipIf(!process.env.DATABASE_URL)("through the builders", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent({ Quotations: [{ DocEntry: 7, DocNum: 1007, CardCode: "C1", CardName: "ACME", DocTotal: 10, DocCurrency: "EUR", DocDate: "2026-10-01", DocumentStatus: "bost_Open" }] }); });
  afterAll(() => agent.stop());

  async function world() {
    const { tenantId, slug } = await makeTenant();
    const u = await makeUser("member", tenantId);
    const [m] = await db.insert(configModel).values({ tenantId, name: "Cable", definition: TEST_MODEL }).returning({ id: configModel.id });
    const headers = tenantHeaders(slug, u.cookie);
    const { id: quotationId, configId } = await call(router.quotations.create, { block: { modelId: m!.id, name: "Cable" } }, { context: { headers } });
    const id = configId!;
    const thread = await newThread(tenantId, u.userId);
    const ctx: ToolCtx = { headers, tenantId, userId: u.userId, thread, meter: { tenantId, userId: u.userId, threadId: thread.id, configId: null, kind: "chat" }, taint: { client: false } };
    const tool = (name: string, c = ctx) => {
      const t = chatTools(c).find((x) => x.name === name)!;
      return (input: unknown) => (t as unknown as { execute: (i: unknown) => Promise<any> }).execute(input);
    };
    return { tenantId, slug, u, modelId: m!.id, id, quotationId, ctx, tool, thread };
  }

  test("a tool with a forged x-tenant is refused", async () => {
    const w = await world();
    const other = await makeTenant();
    const forged = { ...w.ctx, headers: tenantHeaders(other.slug, w.u.cookie) };
    await expect(w.tool("quotations_rows", forged)({ query: NO_QUERY })).rejects.toThrow("Not a member of this workspace");
  });

  test("configs_calculate without sources is refused back to the model, nothing written", async () => {
    const w = await world();
    const calc = w.tool("configs_calculate");
    await expect(calc({ id: w.id, set: { material: "steel" }, sources: {} })).rejects.toThrow("material");
    expect((await db.select().from(configuration).where(eq(configuration.id, w.id)))[0]!.entries).toEqual({});
    const v = await calc({ id: w.id, set: { material: "steel" }, sources: { material: CHAT } });
    expect(v.project.sources).toEqual({ material: { value: "steel", source: CHAT } });
  });

  test("every tool's procedure has at most one input schema", () => {
    for (const name of CHAT_TOOLS)
      expect(procedureOf(name)?.["~orpc"].inputSchemas?.length ?? 0).toBeLessThanOrEqual(1);
  });

  test("list tools answer at most 20 rows and the total", async () => {
    const w = await world();
    await connectTenant(w.tenantId, agent);
    await seedCache(w.tenantId, "schema", "Quotations", {
        name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document" as never, keys: ["DocEntry"],
        fields: CARD_FIELDS.Quotations.map((name) => ({ name, kind: name.startsWith("Doc") && name !== "DocCurrency" && name !== "DocDate" ? "number" : "string", edmType: "Edm.String" })) as never,
      });
    for (let i = 0; i < 24; i++) await call(router.quotations.create, {}, { context: { headers: w.ctx.headers } });
    // 25 drafts (the world's own among them), then SAP's one quotation
    const out = await w.tool("quotations_rows")({ query: NO_QUERY, top: 500 });
    expect(out.rows).toHaveLength(LIST_CAP);
    // SAP's count of its quotations (the mock's one), plus the 25 drafts
    expect((agent.calls.filter((c) => c.route === "/entity-set").at(-1)!.body as { qs: string }).qs).toContain("$count=true");
    expect(out.total).toBe(26);
    const docs = await w.tool("entities_rows")({ entity: "Quotations", query: { ...NO_QUERY, select: ["DocNum"] } });
    expect(docs.rows).toHaveLength(1);
    const sent = agent.calls.filter((c) => c.route === "/entity-set").at(-1)!.body as { query: { select: string[] } };
    expect(sent.query.select).toEqual(expect.arrayContaining(CARD_FIELDS.Quotations));

    // Business partners are a configuration's customers: suppliers never reach the chat, whatever it asks.
    await seedCache(w.tenantId, "schema", "BusinessPartners", {
        name: "BusinessPartners", entityType: "BusinessPartner", table: "OCRD", label: "Business Partners", entityClass: "master" as never, keys: ["CardCode"],
        fields: CARD_FIELDS.BusinessPartners.map((name) => ({ name, kind: "string", edmType: "Edm.String" })) as never,
      });
    await w.tool("entities_rows")({ entity: "BusinessPartners", query: { ...NO_QUERY, filter: [{ field: "CardName", op: "contains", value: "caf" }] } });
    const bp = agent.calls.filter((c) => c.route === "/entity-set").at(-1)!.body as { query: { filter: string } };
    expect(bp.query.filter).toContain("CardType eq 'cCustomer'");
  });

  test("configs_get leaves the model definition out", async () => {
    const w = await world();
    const v = await w.tool("configs_get")({ id: w.id });
    expect(v.model).toMatchObject({ id: w.modelId, name: "Cable" });
    expect(v.model.definition).toBeUndefined();
  });

  test("quotations_create with a block: the chat becomes the block's, the drop the quotation's files, created via the assistant", async () => {
    const w = await world();
    const thread = await newThread(w.tenantId, w.u.userId);
    const [drop] = await db.insert(assistantFile).values({ tenantId: w.tenantId, threadId: thread.id, name: "RFQ.pdf", mime: "application/pdf", size: 9, data: Buffer.from("%PDF-1.4\n") }).returning({ id: assistantFile.id });
    thread.messages = [{ role: "user", content: [{ type: "text", content: "File: RFQ.pdf", metadata: { fileLabel: true } }, { type: "document", source: { type: "data", value: "", mimeType: "application/pdf" }, metadata: { title: "RFQ.pdf", file: { kind: "assistant", id: drop!.id, name: "RFQ.pdf", mime: "application/pdf" } } }] }];
    const ctx: ToolCtx = { ...w.ctx, thread, meter: { ...w.ctx.meter, threadId: thread.id } };
    const out = await w.tool("quotations_create", ctx)({ cardCode: undefined, block: { modelId: w.modelId, name: "ACME cable" } });
    expect([typeof out.id, typeof out.configId]).toEqual(["string", "string"]);
    expect(out.model).toContain("# Model: Cable"); // the run goes on with the block at once
    expect((await ownThread(w.tenantId, w.u.userId, thread.id)).configId).toBe(out.configId);
    expect(ctx.meter.configId).toBe(out.configId);
    const [created] = await db.select().from(quotationEvent).where(and(eq(quotationEvent.quotationId, out.id), eq(quotationEvent.kind, "created")));
    expect(created!.payload).toEqual({ via: "assistant" });
    expect((await db.select().from(quotationFile).where(eq(quotationFile.quotationId, out.id))).map((f) => f.name)).toEqual(["RFQ.pdf"]);
    // A second block in the same chat is refused before anything is created; a draft without one is not.
    const before = (await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length;
    await expect(w.tool("quotations_create", ctx)({ block: { modelId: w.modelId, name: "Another" } })).rejects.toThrow("already belongs");
    expect((await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length).toBe(before);
    const plain = await w.tool("quotations_create", ctx)({});
    expect(plain.configId).toBeUndefined();
  });

  describe("post_quotation", () => {
    const QUOTES = { name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"], fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }] } as never;
    const ITEM = { kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 } as const;
    async function posting(auto: boolean) {
      const w = await world();
      await connectTenant(w.tenantId, agent);
      await seedCache(w.tenantId, "schema", "Quotations", QUOTES);
      await db.insert(assistantSettings).values({ tenantId: w.tenantId, assistant: true, b1AutoWrite: auto });
      await call(router.views.setState, { key: "assistant:autoWrite", value: auto }, { context: { headers: w.ctx.headers } });
      const created = () => agent.calls.filter((c) => c.route === "/create" && c.body.entitySet === "Quotations").length;
      return { ...w, created };
    }

    test("a proposal the user posts with a click: the customer, the lines, the commandId the click posts with", async () => {
      const w = await posting(false);
      const q = await makeQuotation(w.tenantId, { cardCode: "C1", lines: [ITEM] });
      const before = w.created();
      const out = await w.tool("post_quotation")({ id: q.id });
      // (no toMatchObject with expect.any here: bun writes the matchers into the object it matched)
      expect([out.proposal.op, out.proposal.id, typeof out.proposal.commandId]).toEqual(["post_quotation", q.id, "string"]);
      expect(out.proposal.title).toContain("C1");
      expect(out.proposal.message).toContain("BI-120 × 200");
      expect(w.created()).toBe(before);
      // The click is quotations.post with that commandId.
      const posted = await call(router.quotations.post, { id: q.id, commandId: out.proposal.commandId }, { context: { headers: w.ctx.headers } });
      expect(posted.docEntry).toBeGreaterThan(0);
      expect(await w.tool("post_quotation")({ id: q.id })).toMatchObject({ posted: false });
      // A draft with no customer is answered before any proposal: SAP would refuse it.
      const nobody = await makeQuotation(w.tenantId, { lines: [ITEM] });
      const none = await w.tool("post_quotation")({ id: nobody.id });
      expect([none.posted, none.proposal, none.note]).toEqual([false, undefined, expect.stringContaining("no customer")]);
    });

    test("auto mode posts a staff draft at once, and never a quotation from the portal", async () => {
      const w = await posting(true);
      const own = await makeQuotation(w.tenantId, { cardCode: "C1", lines: [ITEM] });
      const out = await w.tool("post_quotation")({ id: own.id });
      expect(out.written).toMatchObject({ docEntry: expect.any(Number) });
      const theirs = await makeQuotation(w.tenantId, { fromPortal: true, cardCode: "C1", lines: [ITEM] });
      const before = w.created();
      const p = await w.tool("post_quotation")({ id: theirs.id });
      expect(p.proposal).toMatchObject({ id: theirs.id });
      expect(w.created()).toBe(before);
    });
  });
});

test("a report over Confire's configurations reads client content; one over SAP alone does not", async () => {
  expect(await readsClientContent("t", "quotations_rows", {})).toBe(true);
  const confire = { ...PIPELINE_INPUT, datasets: { c: { from: [{ source: "confire", entity: "Configurations" }] } } };
  expect(await readsClientContent("t", "report_set", { definition: confire })).toBe(true);
  expect(await readsClientContent("t", "report_set", { definition: PIPELINE_INPUT })).toBe(false);
  expect(await readsClientContent("t", "report_set", { definition: null })).toBe(false);
});
