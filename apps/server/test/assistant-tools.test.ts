import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configuration } from "@confire/db";
import { requireAdmin } from "../src/orpc/base.ts";
import { CHAT_TOOLS, GENERAL, pageFor, SYSTEM } from "../src/assistant/pages.ts";
import { SKILL_LIST } from "../src/assistant/skills.ts";
import { CARD_FIELDS, chatTools, LIST_CAP, missingSources, procedureOf, withoutVisuals, type ToolCtx } from "../src/assistant/tools.ts";
import { newThread } from "../src/assistant/threads.ts";
import { MASTERDATA_TOOLS, MODEL_TOOLS } from "../src/assistant/model-tools.ts";
import { readsClientContent } from "../src/assistant/auto.ts";
import { PIPELINE_INPUT } from "./fixtures/pipeline-report.ts";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "./harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "./mock-agent.ts";

// The chat's tools (spec §4.3, §4.5): the existing procedures, run through their own builders with
// the request's headers, the same set on every page. The route is a hint; the builders are the permission.

const CHAT = { chat: "make it 200 wide" };
const NO_QUERY = { select: [], filter: [], orderby: [] };

test("registry: a configuration page configures; unknown routes are general", () => {
  expect(pageFor("/$slug/configurations/$id").kind).toBe("configure");
  expect(pageFor("/$slug/models/$id").kind).toBe("model");
  expect(pageFor("/$slug/whatever").kind).toBe("general");
  expect(pageFor("/$slug/whatever")).toBe(GENERAL);
  expect(CHAT_TOOLS).toContain("configs_create");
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
  const note = pageFor("/$slug/models/$id/").section({ dirty: false, model: { id: "m1", name: "Cable", dirty: true } });
  expect(note).toContain('"Cable" (id m1)');
  expect(note).toContain("unsaved edits");
  expect(note).toContain("model_get");
  expect(pageFor("/$slug/models/new/").section({ dirty: false, model: { id: null, name: "", dirty: false } })).toContain("a new, unsaved model");
});

test("the model skill is in the catalog, and the prompt routes to it", () => {
  expect(SKILL_LIST.map((s) => s.name)).toContain("model");
  expect(SYSTEM).toContain("→ model");
});

test("ask_user may carry a detail, drawn above its question: a plan to approve", () => {
  const ask = chatTools({ headers: new Headers(), tenantId: "t", userId: "u", thread: { id: "x" } as never, meter: {} as never, taint: { client: false } })
    .find((t) => t.name === "ask_user")!;
  const schema = (ask as unknown as { inputSchema: { safeParse: (v: unknown) => { success: boolean; data?: { detail?: string } } } }).inputSchema;
  const r = schema.safeParse({ question: "Build it like this?", options: [{ label: "Yes, build it" }, { label: "Change something" }], detail: "- Width: 500–2000 mm" });
  expect(r.success).toBe(true);
  expect(r.data?.detail).toBe("- Width: 500–2000 mm");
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
    const { id } = await call(router.configs.create, { modelId: m!.id, name: "Cable", customer: null }, { context: { headers } });
    const thread = await newThread(tenantId, u.userId);
    const ctx: ToolCtx = { headers, tenantId, userId: u.userId, thread, meter: { tenantId, userId: u.userId, threadId: thread.id, configId: null, kind: "chat" }, taint: { client: false } };
    const tool = (name: string, c = ctx) => {
      const t = chatTools(c).find((x) => x.name === name)!;
      return (input: unknown) => (t as unknown as { execute: (i: unknown) => Promise<any> }).execute(input);
    };
    return { tenantId, slug, u, modelId: m!.id, id, ctx, tool };
  }

  test("a tool with a forged x-tenant is refused", async () => {
    const w = await world();
    const other = await makeTenant();
    const forged = { ...w.ctx, headers: tenantHeaders(other.slug, w.u.cookie) };
    await expect(w.tool("configs_rows", forged)({ query: NO_QUERY })).rejects.toThrow("Not a member of this workspace");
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
    for (let i = 0; i < 24; i++) await call(router.configs.create, { modelId: w.modelId, name: `C${i}`, customer: null }, { context: { headers: w.ctx.headers } });
    const out = await w.tool("configs_rows")({ query: NO_QUERY, top: 500 });
    expect(out.rows).toHaveLength(LIST_CAP);
    expect(out.total).toBe(25);

    await connectTenant(w.tenantId, agent);
    await seedCache(w.tenantId, "schema", "Quotations", {
        name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document" as never, keys: ["DocEntry"],
        fields: CARD_FIELDS.Quotations.map((name) => ({ name, kind: name.startsWith("Doc") && name !== "DocCurrency" && name !== "DocDate" ? "number" : "string", edmType: "Edm.String" })) as never,
      });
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
});

test("a report over Confire's configurations reads client content; one over SAP alone does not", async () => {
  const confire = { ...PIPELINE_INPUT, datasets: { c: { from: [{ source: "confire", entity: "Configurations" }] } } };
  expect(await readsClientContent("t", "report_set", { definition: confire })).toBe(true);
  expect(await readsClientContent("t", "report_set", { definition: PIPELINE_INPUT })).toBe(false);
  expect(await readsClientContent("t", "report_set", { definition: null })).toBe(false);
});
