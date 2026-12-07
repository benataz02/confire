import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  db, configModel, configuration, DEFAULT_PRESETS, OWNER_ACCESS, quotation, quotationEvent, dealQuotation, type DocLine,
} from "@confire/db";
import { postQuotation, type PostInput } from "./post.ts";
import { storePreset } from "../access/sap-access.ts";
import { CONFIG_UDF, DEDUP_UDF } from "../configurator/config-quote.ts";
import { calculateProject } from "../configurator/config-project.ts";
import { prepareWrite } from "../entities/entity-write.ts";
import { tenantConnector } from "../sap/b1.ts";
import { seedPipeline } from "../crm/pipelines.ts";
import { router } from "../orpc/router.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import type { ModelDef } from "@confire/config-engine";
import {
  call, insertSeat, makeConfiguration, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// SAP's create form's Save (spec 2026-12-07-configure-lines-design.md §5.6): the form's lines posted, each configured
// line re-priced from its configuration as stored, the U_CF_Key check-then-create, the side at `quoted` with its
// configurations linked. TEST_MODEL: quote item CFG, no BOM, SAW 10 min setup + 0.5 min a unit at 60/h, margin 50%.

type Line = Record<string, unknown>;
const PLAIN: DocLine = { ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 2, UnitPrice: 7 };
const SCHEMA = {
  name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
  fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }],
} as never;
const failure = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
/** The unit price at batch b: cost (10 + 0.5 b) / b minutes at 1/min, doubled by the 50% margin. */
const priceAt = (b: number) => (2 * (10 + 0.5 * b)) / b;

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });

async function setup(def: ModelDef = TEST_MODEL) {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  const owner = await makeUser("owner", t.tenantId);
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: def }).returning();
  /** A calculated configuration with no quotation over one CFG line of `quantity`, extras `batches`. */
  const configured = async (quantity: number, batches: number[] = [], o: { quotationId?: string; entries?: Record<string, string> } = {}) => {
    const { configId } = await makeConfiguration(t.tenantId, model!.id, {
      batches, entries: o.entries ?? { material: "steel" }, lines: [{ ItemCode: "CFG", Quantity: quantity }], quotationId: o.quotationId,
    });
    await calculateProject(t.tenantId, configId);
    return configId;
  };
  const post = (lines: DocLine[], o: Partial<PostInput> = {}) =>
    postQuotation(t.tenantId, owner.userId, { commandId: crypto.randomUUID(), header: { CardCode: "C1" }, lines, ...o });
  const config = async (id: string) => (await db.select().from(configuration).where(eq(configuration.id, id)))[0]!;
  const row = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
  return { ...t, owner, model: model!, configured, post, config, row };
}

const creates = (key: string) => agent.calls.filter((c) => c.route === "/create" && c.body.entitySet === "Quotations"
  && (c.body.data as Line)[DEDUP_UDF] === key);
const sentLines = (key: string) => (creates(key)[0]!.body.data as { DocumentLines: Line[] }).DocumentLines;

describe("posting the create form", () => {
  test("posts the form's lines re-priced from the stored configuration", async () => {
    const s = await setup();
    const c = await s.configured(5, [10]);
    const commandId = crypto.randomUUID();
    // a stale price, not typed (it equals the line's calculated price): the configuration's replaces both
    const posted = await s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c, UnitPrice: 1, U_CF_CalcPrice: 1 }, PLAIN], { commandId });
    const lines = sentLines(commandId);
    expect(lines.map((l) => [l.ItemCode, l.Quantity, l.LineType ?? "regular", l[CONFIG_UDF] ?? null])).toEqual([
      ["CFG", 5, "regular", c], ["CFG", 10, "dlt_Alternative", c], ["BI-120", 2, "regular", null]]);
    expect(lines[0]!.UnitPrice).toBeCloseTo(priceAt(5), 8);
    expect(lines[0]!.U_CF_CalcPrice).toBeCloseTo(priceAt(5), 8);
    expect(lines[1]!.UnitPrice).toBeCloseTo(priceAt(10), 8);
    expect(lines[2]!.UnitPrice).toBe(7);
    // SAP names the partner; the company's currency rides with a configured line
    expect((creates(commandId)[0]!.body.data as Line).CardName).toBeUndefined();

    const side = await s.row(posted.id);
    expect(side).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry, draft: null, fromPortal: false });
    const linked = await s.config(c);
    expect(linked.quotationId).toBe(posted.id);
    expect(linked.selection).toEqual({ candidateIdx: 0 });
    expect(Number(linked.quotedValue)).toBeCloseTo(Math.round(priceAt(5) * 5 * 100) / 100, 2);
    expect(Number(linked.quotedCost)).toBeCloseTo(priceAt(5) * 5 / 2, 4);
    const events = await db.select().from(quotationEvent).where(eq(quotationEvent.quotationId, posted.id));
    expect(events.map((e) => e.kind).sort()).toEqual(["created", "moved"]);
    expect(events.find((e) => e.kind === "moved")!.payload).toMatchObject({ to: "quoted", docEntry: posted.docEntry });
  });

  test("a typed UnitPrice posts as typed", async () => {
    const s = await setup();
    const c = await s.configured(5);
    const commandId = crypto.randomUUID();
    await s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c, UnitPrice: 99, U_CF_CalcPrice: 1 }], { commandId });
    const [l] = sentLines(commandId);
    expect(l!.UnitPrice).toBe(99);
    expect(l!.U_CF_CalcPrice).toBeCloseTo(priceAt(5), 8);
  });

  test("refuses a configuration of another quotation", async () => {
    const s = await setup();
    const other = await makeQuotation(s.tenantId, { b1DocEntry: 99 });
    const c = await s.configured(5, [], { quotationId: other.id });
    expect(await failure(s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }]))).toMatch(/^BAD_REQUEST: Line 1: its configuration belongs to another quotation/);
    const stranger = await setup();
    const foreign = await stranger.configured(5);
    expect(await failure(s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: foreign }]))).toMatch(/^BAD_REQUEST: Line 1/);
  });

  test("refuses lines that differ from the configuration's copy", async () => {
    const s = await setup();
    const c = await s.configured(5);
    expect(await failure(s.post([PLAIN, { ItemCode: "CFG", Quantity: 6, U_CF_Config: c }]))).toMatch(/^BAD_REQUEST: Line 2: its configuration has not caught up/);
  });

  test("refuses a quote-item line outside a configuration, naming it", async () => {
    const s = await setup();
    expect(await failure(s.post([PLAIN, { ItemCode: "cfg", Quantity: 1 }]))).toMatch(/^BAD_REQUEST: Line 2: cfg is a configurable item/);
  });

  test("refuses an uncalculated configuration and one with no pick among several", async () => {
    const mandatory: ModelDef = { ...TEST_MODEL, parameters: [...TEST_MODEL.parameters, { key: "note", label: "Note", type: "string", ui: "input", mandatory: true }] };
    const s = await setup(mandatory);
    const waiting = await s.configured(5);
    expect(await failure(s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: waiting }]))).toMatch(/^BAD_REQUEST: Line 1: complete and calculate/);
    const open = await setup();
    const several = await open.configured(5, [], { entries: {} });
    expect((await open.config(several)).candidates.length).toBeGreaterThan(1);
    expect(await failure(open.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: several }]))).toMatch(/^BAD_REQUEST: Line 1: pick one design/);
  });

  test("a retry with the same commandId adopts the first document", async () => {
    const s = await setup();
    const c = await s.configured(5);
    const commandId = crypto.randomUUID();
    const lines = [{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }];
    agent.lose.add("/create");
    expect(await failure(s.post(lines, { commandId }))).toMatch(/^SERVICE_UNAVAILABLE/);
    expect((await s.config(c)).quotationId).toBeNull();
    const again = await s.post(lines, { commandId });
    const third = await s.post(lines, { commandId });
    expect(creates(commandId)).toHaveLength(1);
    expect(third.docEntry).toBe(again.docEntry);
    expect(third.id).toBe(again.id);
    expect((await s.config(c)).quotationId).toBe(again.id);
  });

  test("two posts of one form at once make one SAP quotation", async () => {
    const s = await setup();
    const commandId = crypto.randomUUID();
    const [a, b] = await Promise.all([s.post([PLAIN], { commandId }), s.post([PLAIN], { commandId })]);
    expect(creates(commandId)).toHaveLength(1);
    expect(a.docEntry).toBe(b.docEntry);
  });

  test("a portal draft posts onto its own row", async () => {
    const s = await setup();
    const q = await makeQuotation(s.tenantId, { fromPortal: true, cardCode: "C1", lines: [{ ItemCode: "CFG", Quantity: 5 }] });
    const c = await s.configured(5, [], { quotationId: q.id });
    const lines = [{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }];
    expect(await failure(s.post(lines, { quotationId: q.id, header: { CardCode: "C2" } }))).toMatch(/^BAD_REQUEST/);
    // a configuration of no quotation is not the draft's
    const loose = await s.configured(5);
    expect(await failure(s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: loose }], { quotationId: q.id }))).toMatch(/^BAD_REQUEST: Line 1/);
    const posted = await s.post(lines, { quotationId: q.id });
    expect(posted.id).toBe(q.id);
    expect(await s.row(q.id)).toMatchObject({ step: "quoted", draft: null, b1DocEntry: posted.docEntry, fromPortal: true });
    expect((await s.config(c)).quotationId).toBe(q.id);
  });

  test("dealId links the new side to the deal", async () => {
    const s = await setup();
    await seedPipeline(s.tenantId);
    const as = { context: { headers: tenantHeaders(s.slug, s.owner.cookie) } };
    const { id: companyId } = await call(router.crm.companies.create, { name: "Deal Co", cardCode: "C1" }, as);
    const { id: dealId } = await call(router.crm.deals.create, { companyId, name: "D" }, as);
    const posted = await s.post([PLAIN], { dealId });
    expect((await db.select().from(dealQuotation).where(eq(dealQuotation.dealId, dealId))).map((r) => r.quotationId)).toEqual([posted.id]);
  });

  test("no customer, no post; a customer, a stranger and staff without Quotations write cannot post", async () => {
    const s = await setup();
    const before = agent.calls.length;
    expect(await failure(s.post([PLAIN], { header: {} }))).toBe("BAD_REQUEST: Customer is required before quoting");
    const stranger = await makeUser();
    const customer = await makeUser();
    await insertSeat(s.tenantId, "C1", customer.userId, "buyer");
    await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "read" } });
    const reader = await makeUser("member", s.tenantId);
    for (const u of [stranger, customer, reader])
      expect(await failure(postQuotation(s.tenantId, u.userId, { commandId: "k", header: { CardCode: "C1" }, lines: [PLAIN] }))).toMatch(/^FORBIDDEN/);
    expect(agent.calls.slice(before).some((c) => c.route === "/create")).toBe(false);
  });
});

describe("the order copy", () => {
  test("refuses a configured line with no part code, naming it", async () => {
    const s = await setup();
    agent.store.Quotations!.push({
      DocEntry: 4711, DocNum: 4711, CardCode: "C1", DocumentStatus: "bost_Open",
      DocumentLines: [
        { LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 1 },
        { LineNum: 1, ItemCode: "CFG", ItemDescription: "soporte a medida", Quantity: 1, U_CF_ItemCode: "", U_CF_Config: crypto.randomUUID() },
      ],
    });
    const conn = await tenantConnector(s.tenantId);
    const ctx = { tenantId: s.tenantId, b1: conn.b1, companyDb: conn.companyDb, userId: s.owner.userId, access: OWNER_ACCESS };
    const copy = (lines?: { baseEntry: number; baseLine: number; quantity: number }[]) => prepareWrite(ctx, "profile",
      { op: "copy", input: { sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [4711], ...(lines ? { lines } : {}) } });
    expect(await failure(copy())).toMatch(/^BAD_REQUEST: .*2: soporte a medida/);
    // the order of the other line alone goes
    expect(await failure(copy([{ baseEntry: 4711, baseLine: 0, quantity: 1 }]))).toBe("OK");
  });
});
