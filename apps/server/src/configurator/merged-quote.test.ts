import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, configModel, configuration, configurationEvent, DEFAULT_PRESETS, documentMail } from "@confire/db";
import { encryptSecret } from "../platform/crypto.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { router } from "../orpc/router.ts";
import { CONFIG_UDF } from "./config-quote.ts";
import { quotedEvent } from "../lifecycle/lifecycle.ts";
import { storePreset } from "../access/sap-access.ts";
import { call, makeTenant, makeUser, tenantHeaders, TEST_ITEMS, TEST_MODEL, asRequest } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Configurations → quotation (docs/superpowers/specs/2026-11-16-configs-to-quotation-design.md): several
// configurations of one customer in one quotation, every line naming its configuration (U_CF_Config),
// a re-quote rewriting only its own lines, and SAP progress followed per line.

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(() => agent.stop());

async function setup() {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  const admin = await makeUser("admin", t.tenantId);
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL }).returning();
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  /** An internal configuration, calculated (TEST_MODEL: one candidate at batches 100 and 500). */
  const config = async (name: string, cardCode = "C1", material = "steel") => {
    const { id } = await call(router.configs.create, { modelId: model!.id, name, customer: { cardCode, cardName: `Customer ${cardCode}` } }, staff);
    await call(router.configs.calculate, { id, set: { material }, tables: TEST_ITEMS }, staff);
    return id;
  };
  const quote = async (configIds: string[]) => {
    const draft = await call(router.configs.quoteDraft, { configIds }, staff);
    return { draft, posted: await call(router.configs.createQuote, { configIds, commandId: draft.commandId }, staff) };
  };
  const row = async (id: string) => (await db.select().from(configuration).where(eq(configuration.id, id)))[0]!;
  const quotation = (docEntry: number) => agent.store.Quotations!.find((q) => q.DocEntry === docEntry)!;
  return { ...t, admin, staff, config, quote, row, quotation };
}

describe("one configuration", () => {
  test("the quote path makes Confire's UDFs when the company lacks them (no Settings visit needed)", async () => {
    const s = await setup();
    delete agent.store.UserFieldsMD;
    const id = await s.config("Kabel");
    await call(router.configs.quoteDraft, { configIds: [id] }, s.staff);
    expect((agent.store.UserFieldsMD ?? []).map((u) => `${u.TableName}.${u.Name}`)).toContain("QUT1.CF_Config");
  });

  test("a lone candidate with no picks is quoted at every batch quantity, and the picks are stored", async () => {
    const s = await setup();
    const id = await s.config("Kabel");
    expect((await s.row(id)).selection).toBeNull();
    const { draft, posted } = await s.quote([id]);
    const lines = draft.data.DocumentLines as Record<string, unknown>[];
    expect(lines.map((l) => [l.Quantity, l.LineType, l[CONFIG_UDF]])).toEqual([[100, undefined, id], [500, "dlt_Alternative", id]]);
    expect(draft.projects).toEqual([{ id, name: "Kabel" }]);
    const r = await s.row(id);
    expect(r).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
    expect(r.selection).toEqual([{ candidateIdx: 0, batchQty: 100 }, { candidateIdx: 0, batchQty: 500 }]);
    expect((s.quotation(posted.docEntry).DocumentLines as Record<string, unknown>[]).map((l) => l[CONFIG_UDF])).toEqual([id, id]);
  });
});

type Line = Record<string, unknown>;
const linesOf = (q: Record<string, unknown>) => q.DocumentLines as Line[];
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);

describe("several configurations, one quotation", () => {
  test("two configurations of one customer: one quotation, each line naming its configuration, both quoted with it", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B", "C1", "alu");
    const { draft, posted } = await s.quote([a, b]);
    expect(draft.projects).toEqual([{ id: a, name: "Kabel A" }, { id: b, name: "Kabel B" }]);
    // each configuration's first pick is regular, its other quantities alternatives (outside DocTotal)
    expect(linesOf(s.quotation(posted.docEntry)).map((l) => [l[CONFIG_UDF], l.Quantity, l.LineType, l.LineNum])).toEqual([
      [a, 100, undefined, 0], [a, 500, "dlt_Alternative", 1], [b, 100, undefined, 2], [b, 500, "dlt_Alternative", 3],
    ]);
    const [ra, rb] = [await s.row(a), await s.row(b)];
    expect(ra).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
    expect(rb).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
    expect(Number(ra.quotedValue) + Number(rb.quotedValue)).toBeCloseTo(draft.totals.value, 4);
    for (const id of [a, b]) {
      const quoted = await db.select().from(configurationEvent)
        .where(and(eq(configurationEvent.configurationId, id), quotedEvent));
      expect(quoted.map((e) => (e.payload as { docEntry: number }).docEntry)).toEqual([posted.docEntry]);
    }
  });

  test("refused, naming the configuration, and nothing posted: two customers, one already quoted, a client's request", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const other = await s.config("Fremd", "C2");
    const quoted = await s.config("Schon");
    await s.quote([quoted]);
    const request = await s.config("Anfrage");
    await asRequest(request, "in_review");
    const before = agent.store.Quotations!.length;
    expect(await codeOf(call(router.configs.quoteDraft, { configIds: [a, other] }, s.staff))).toMatch(/^BAD_REQUEST: .*Fremd/);
    expect(await codeOf(call(router.configs.quoteDraft, { configIds: [a, quoted] }, s.staff))).toMatch(/^BAD_REQUEST: .*Schon/);
    expect(await codeOf(call(router.configs.quoteDraft, { configIds: [a, request] }, s.staff))).toMatch(/^BAD_REQUEST: .*Anfrage/);
    // the post checks again: a draft fetched before the other was quoted cannot post
    expect(await codeOf(call(router.configs.createQuote, { configIds: [a, quoted], commandId: "0".repeat(64) }, s.staff))).toMatch(/^BAD_REQUEST: .*Schon/);
    expect(agent.store.Quotations!.length).toBe(before);
  });

  test("a retry after a half-finished post reuses the quotation and quotes the rest", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B");
    const { posted } = await s.quote([a, b]);
    // as if the call died after SAP posted and A's move, before B's
    await db.update(configuration).set({ step: "draft", b1DocEntry: null, b1Company: null, quotedAt: null }).where(eq(configuration.id, b));
    const before = agent.store.Quotations!.length;
    const again = await s.quote([a, b]);
    expect(again.posted).toMatchObject({ docEntry: posted.docEntry, reused: true });
    expect(agent.store.Quotations!.length).toBe(before);
    expect(await s.row(b)).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
  });

  test("re-quoting one configuration rewrites only its own lines", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B");
    const { posted } = await s.quote([a, b]);
    const bLines = structuredClone(linesOf(s.quotation(posted.docEntry)).filter((l) => l[CONFIG_UDF] === b));

    await call(router.configs.move, { id: a, to: "draft" }, s.staff);
    await call(router.configs.calculate, { id: a, set: { coated: true } }, s.staff);
    const { draft, posted: again } = await s.quote([a]);
    expect(draft.replaces).toMatchObject({ docEntry: posted.docEntry });
    expect(again).toMatchObject({ mode: "updated", docEntry: posted.docEntry });
    const lines = linesOf(s.quotation(posted.docEntry));
    expect(lines.filter((l) => l[CONFIG_UDF] === b)).toEqual(bLines);
    expect(lines.filter((l) => l[CONFIG_UDF] === a).map((l) => l.LineNum)).toEqual([4, 5]);
    expect(await s.row(b)).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
    expect(await s.row(a)).toMatchObject({ step: "quoted", b1DocEntry: posted.docEntry });
  });

  test("an order of A's lines moves A to ordered; B, quoted beside it, stays quoted", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B");
    const { posted } = await s.quote([a, b]);
    agent.store.Orders = [{
      DocEntry: 7001, DocNum: 7001, DocDate: "2026-11-16", CardCode: "C1",
      DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: posted.docEntry, BaseLine: 0 }],
    }];
    try {
      expect(await call(router.configs.progress, { id: a }, s.staff)).toEqual({ changed: true });
      expect(await call(router.configs.progress, { id: b }, s.staff)).toEqual({ changed: false });
      expect((await s.row(a)).step).toBe("ordered");
      expect((await s.row(b)).step).toBe("quoted");
      // the timeline draws the order on A's chain only
      const chain = async (id: string) => (await call(router.timeline.documents, { configId: id }, s.staff)).quotations[0]!.chain.map((d) => d.docEntry);
      expect(await chain(a)).toEqual([7001]);
      expect(await chain(b)).toEqual([]);
    } finally {
      delete agent.store.Orders;
    }
  });

  test("the timeline's documents follow the reader's SAP access: Orders none hides the order, Quotations none all", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const { posted } = await s.quote([a]);
    agent.store.Orders = [{
      DocEntry: 7003, DocNum: 7003, DocDate: "2026-11-16", CardCode: "C1",
      DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: posted.docEntry, BaseLine: 0 }],
    }];
    try {
      const m = await makeUser("member", s.tenantId);
      const member = { context: { headers: tenantHeaders(s.slug, m.cookie) } };
      const docs = () => call(router.timeline.documents, { configId: a }, member);
      expect((await docs()).quotations[0]!.chain.map((d) => d.entity)).toEqual(["Orders"]);
      await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Orders: "none" } });
      const [q] = (await docs()).quotations;
      expect(q!.quotation.docEntry).toBe(posted.docEntry);
      expect(q!.chain).toEqual([]);
      await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });
      expect((await docs()).quotations).toEqual([]);
    } finally {
      delete agent.store.Orders;
    }
  });

  test("progressMany: the board's one SAP walk over its cards", async () => {
    const s = await setup();
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B");
    const { posted } = await s.quote([a, b]);
    const bLine = Number(linesOf(s.quotation(posted.docEntry)).find((l) => l[CONFIG_UDF] === b)!.LineNum);
    agent.store.Orders = [{
      DocEntry: 7002, DocNum: 7002, DocDate: "2026-11-16", CardCode: "C1",
      DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: posted.docEntry, BaseLine: bLine, ShipDate: "2026-12-03" }],
    }];
    try {
      // B ordered is due on its order line's ShipDate; A, still quoted, has no date.
      expect(await call(router.configs.progressMany, { ids: [a, b] }, s.staff)).toEqual({ changed: true, due: { [b]: "2026-12-03" } });
      expect([(await s.row(a)).step, (await s.row(b)).step]).toEqual(["quoted", "ordered"]);
      expect(await call(router.configs.progressMany, { ids: [a, b] }, s.staff)).toEqual({ changed: false, due: { [b]: "2026-12-03" } });
    } finally {
      delete agent.store.Orders;
    }
  });

  test("an order of A's lines, mailed to the client: the order and its PDF are A's, never B's", async () => {
    const s = await setup();
    (agent.store.BusinessPartners ??= []).push({ CardCode: "C1", EmailAddress: "ap@kunde.example", LanguageCode: 23, ContactEmployees: [] });
    // the items row is a SAP item, so the order copy has no part to make first
    (agent.store.Items ??= []).push({ ItemCode: "CABLE", ItemName: "Cable", "@odata.etag": 'W/"c"' });
    await db.insert(documentMail).values({
      tenantId: s.tenantId, account: "sales@supplier.example", refreshToken: encryptSecret("refresh"), connectedBy: s.admin.userId, connectedAt: new Date(),
    });
    const a = await s.config("Kabel A");
    const b = await s.config("Kabel B");
    const { posted } = await s.quote([a, b]);
    const order = await call(router.entities.copy, {
      sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [posted.docEntry], notify: true,
      lines: [{ baseEntry: posted.docEntry, baseLine: 0, quantity: 100 }, { baseEntry: posted.docEntry, baseLine: 1, quantity: 500 }],
    }, s.staff);
    await notificationsSettled();
    const sent = async (id: string) => (await db.select().from(configurationEvent)
      .where(and(eq(configurationEvent.configurationId, id), eq(configurationEvent.kind, "document_sent")))).map((e) => (e.payload as { docEntry: number }).docEntry);
    expect(await sent(a)).toEqual([order.docEntry]);
    expect(await sent(b)).toEqual([]);
    expect((await s.row(a)).step).toBe("ordered");
    expect((await s.row(b)).step).toBe("quoted");
  });
});
