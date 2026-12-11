import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  db, configModel, configuration, DEFAULT_PRESETS, OWNER_ACCESS, quotationEvent, dealQuotation, request, type DocLine,
} from "@confire/db";
import { postQuotation, updateQuotation, type PostInput } from "./post.ts";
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
  call, insertSeat, makeConfiguration, makeRequest, makeTenant, makeUser, seedCache, tenantHeaders, TEST_COMPANY, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// SAP's create form's Save (spec 2026-12-07-configure-lines-design.md §5.6): the form's lines posted, each configured
// line re-priced from its configuration as stored, the U_CF_Key check-then-create, its configurations linked to the
// SAP quotation; a customer's request moves to `quoted` and stays (spec 2026-12-11-no-quotation-table-design.md). TEST_MODEL: quote item CFG, no BOM, SAW 10 min setup + 0.5 min a unit at 60/h, margin 50%.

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
  const configured = async (quantity: number, batches: number[] = [], o: { b1DocEntry?: number; requestId?: string; cardCode?: string; entries?: Record<string, string> } = {}) => {
    const { configId } = await makeConfiguration(t.tenantId, model!.id, {
      batches, entries: o.entries ?? { material: "steel" }, lines: [{ ItemCode: "CFG", Quantity: quantity }],
      requestId: o.requestId, cardCode: o.cardCode,
      ...(o.b1DocEntry !== undefined ? { b1DocEntry: o.b1DocEntry, b1Company: TEST_COMPANY } : {}),
    });
    await calculateProject(t.tenantId, configId);
    return configId;
  };
  const post = (lines: DocLine[], o: Partial<PostInput> = {}) =>
    postQuotation(t.tenantId, owner.userId, { commandId: crypto.randomUUID(), header: { CardCode: "C1" }, lines, ...o });
  const config = async (id: string) => (await db.select().from(configuration).where(eq(configuration.id, id)))[0]!;
  const req = async (id: string) => (await db.select().from(request).where(eq(request.id, id)))[0]!;
  const moves = async (id: string) => (await db.select().from(quotationEvent)
    .where(and(eq(quotationEvent.requestId, id), eq(quotationEvent.kind, "moved")))).map((e) => e.payload);
  return { ...t, owner, model: model!, configured, post, config, req, moves };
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

    // A staff post keeps nothing of SAP's: no request, no timeline.
    expect(await db.select().from(request).where(eq(request.tenantId, s.tenantId))).toEqual([]);
    expect(await db.select().from(quotationEvent).where(eq(quotationEvent.tenantId, s.tenantId))).toEqual([]);
    const linked = await s.config(c);
    expect([linked.b1DocEntry, linked.b1Company]).toEqual([posted.docEntry, TEST_COMPANY]);
    expect(linked.selection).toEqual({ candidateIdx: 0 });
    expect(Number(linked.quotedValue)).toBeCloseTo(Math.round(priceAt(5) * 5 * 100) / 100, 2);
    expect(Number(linked.quotedCost)).toBeCloseTo(priceAt(5) * 5 / 2, 4);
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
    const c = await s.configured(5, [], { b1DocEntry: 99 });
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

  test("the same lines in another key order are caught up (jsonb sorts a stored copy's keys)", async () => {
    const s = await setup();
    const { configId: c } = await makeConfiguration(s.tenantId, s.model.id, {
      batches: [], entries: { material: "steel" }, lines: [{ ItemCode: "CFG", ItemDescription: "Cable", Quantity: 5 }],
    });
    await calculateProject(s.tenantId, c);
    expect(await failure(s.post([{ ItemCode: "CFG", ItemDescription: "Cable", Quantity: 5, U_CF_Config: c }]))).toBe("OK");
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
    expect((await s.config(c)).b1DocEntry).toBeNull();
    const again = await s.post(lines, { commandId });
    const third = await s.post(lines, { commandId });
    expect(creates(commandId)).toHaveLength(1);
    expect(third.docEntry).toBe(again.docEntry);
    expect((await s.config(c)).b1DocEntry).toBe(again.docEntry);
  });

  test("two posts of one form at once make one SAP quotation", async () => {
    const s = await setup();
    const commandId = crypto.randomUUID();
    const [a, b] = await Promise.all([s.post([PLAIN], { commandId }), s.post([PLAIN], { commandId })]);
    expect(creates(commandId)).toHaveLength(1);
    expect(a.docEntry).toBe(b.docEntry);
  });

  test("a customer's request posts as a SAP quotation and stays, quoted", async () => {
    const s = await setup();
    const r = await makeRequest(s.tenantId, { cardCode: "C1", lines: [{ ItemCode: "CFG", Quantity: 5 }] });
    const c = await s.configured(5, [], { requestId: r.id });
    const lines = [{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }];
    expect(await failure(s.post(lines, { requestId: r.id, header: { CardCode: "C2" } }))).toMatch(/^BAD_REQUEST/);
    // A customer's draft is never staff's to post, nor the request's configuration a staff quotation's
    const theirs = await s.configured(5, [], { cardCode: "C1" });
    expect(await failure(s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: theirs }], { requestId: r.id }))).toMatch(/^BAD_REQUEST: Line 1/);
    expect(await failure(s.post(lines))).toMatch(/^BAD_REQUEST: Line 1/);
    // Configured while posting it: staff's draft goes with the request's configurations.
    const mine = await s.configured(2);
    const posted = await s.post([...lines, { ItemCode: "CFG", Quantity: 2, U_CF_Config: mine }], { requestId: r.id, header: { CardCode: "C1", SalesPersonCode: 4 } });
    expect(await s.req(r.id)).toMatchObject({ status: "quoted", b1DocEntry: posted.docEntry, b1Company: TEST_COMPANY, salesPersonCode: 4 });
    expect(await s.config(c)).toMatchObject({ b1DocEntry: posted.docEntry, b1Company: TEST_COMPANY, requestId: r.id });
    expect(await s.config(mine)).toMatchObject({ b1DocEntry: posted.docEntry, requestId: null });
    expect(await s.moves(r.id)).toEqual([expect.objectContaining({ to: "quoted", from: "submitted", by: "staff", docEntry: posted.docEntry })]);
    // Posted once: a second post of it (another form) is refused.
    expect(await failure(s.post(lines, { requestId: r.id }))).toMatch(/^CONFLICT/);
  });

  test("a retried post of a request quotes it once", async () => {
    const s = await setup();
    const r = await makeRequest(s.tenantId, { cardCode: "C1", lines: [{ ItemCode: "CFG", Quantity: 5 }] });
    const c = await s.configured(5, [], { requestId: r.id });
    const lines = [{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }];
    const commandId = crypto.randomUUID();
    const first = await s.post(lines, { commandId, requestId: r.id });
    // The answer was lost: the form posts again with its key.
    const again = await s.post(lines, { commandId, requestId: r.id });
    expect(again.docEntry).toBe(first.docEntry);
    expect(creates(commandId)).toHaveLength(1);
    expect((await s.req(r.id)).status).toBe("quoted");
    expect(await s.moves(r.id)).toHaveLength(1);
    expect((await s.config(c)).b1DocEntry).toBe(first.docEntry);
  });

  test("dealId links the new side to the deal", async () => {
    const s = await setup();
    await seedPipeline(s.tenantId);
    const as = { context: { headers: tenantHeaders(s.slug, s.owner.cookie) } };
    const { id: companyId } = await call(router.crm.companies.create, { name: "Deal Co", cardCode: "C1" }, as);
    const { id: dealId } = await call(router.crm.deals.create, { companyId, name: "D" }, as);
    const posted = await s.post([PLAIN], { dealId });
    expect((await db.select().from(dealQuotation).where(eq(dealQuotation.dealId, dealId))).map((r) => [r.b1Company, r.b1DocEntry]))
      .toEqual([[TEST_COMPANY, posted.docEntry]]);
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

describe("a posted quotation's edit (quotations.update)", () => {
  test("sends what changed as one replace PATCH, links a configuration made in the edit, freezes figures again, keeps a typed price", async () => {
    const s = await setup();
    const c = await s.configured(5);
    const posted = await s.post([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: c }, PLAIN, { ...PLAIN, ItemCode: "BI-200" }]);
    const doc = () => agent.store.Quotations!.find((r) => r.DocEntry === posted.docEntry)!;
    const [cfg, plain] = doc().DocumentLines as Line[];
    const added = await s.configured(3);
    const update = (lines: Line[], header: Record<string, unknown> = {}) => updateQuotation(s.tenantId, s.owner.userId, {
      docEntry: posted.docEntry, etag: doc()["@odata.etag"] as string, header, lines: lines as DocLine[],
    });
    // A typed price on the configured line (not an engine field: its configuration is not judged), BI-200 deleted,
    // a configured line added.
    await update([{ ...cfg, UnitPrice: 50 }, plain!, { ItemCode: "CFG", Quantity: 3, U_CF_Config: added, UnitPrice: priceAt(3), U_CF_CalcPrice: priceAt(3) }],
      { Comments: "edited" });
    const sent = agent.calls.filter((x) => x.route === "/update").at(-1)!.body as { data: { Comments: string; DocumentLines: Line[] }; replaceCollections: boolean };
    expect(sent.replaceCollections).toBe(true);
    expect(sent.data.Comments).toBe("edited");
    expect(sent.data.DocumentLines.map((l) => (l.LineNum === undefined ? l.ItemCode : Object.keys(l).sort().join())))
      .toEqual(["LineNum,UnitPrice", "LineNum", "CFG"]);
    expect((doc().DocumentLines as Line[]).map((l) => l.ItemCode)).toEqual(["CFG", "BI-120", "CFG"]);
    expect((await s.config(added)).b1DocEntry).toBe(posted.docEntry);
    expect(Number((await s.config(c)).quotedValue)).toBeCloseTo(250, 2);

    // A configuration's engine field changed: it is judged as a post judges it — its copy is not the lines.
    const [cfg2, plain2, added2] = doc().DocumentLines as Line[];
    expect(await failure(update([{ ...cfg2, Quantity: 6 }, plain2!, added2!]))).toContain("caught up");
    // Another quotation's configuration is refused.
    const other = await s.configured(2);
    await s.post([{ ItemCode: "CFG", Quantity: 2, U_CF_Config: other }]);
    expect(await failure(update([cfg2!, plain2!, added2!, { ItemCode: "CFG", Quantity: 2, U_CF_Config: other }]))).toStartWith("BAD_REQUEST");
    // The pages' generic update takes no quotation.
    const headers = tenantHeaders(s.slug, s.owner.cookie);
    expect(await failure(call(router.entities.update, { entity: "Quotations", key: posted.docEntry, etag: 'W/"1"', data: { Comments: "x" } },
      { context: { headers } }))).toStartWith("BAD_REQUEST");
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
