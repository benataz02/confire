import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, configModel, configuration, DEFAULT_PRESETS, portalCompany, quotation, sapConnection } from "@confire/db";
import { quotationsRouter } from "./router.ts";
import { router } from "../orpc/router.ts";
import { fileRoutes } from "../files/files.ts";
import { storePreset } from "../access/sap-access.ts";
import { quotationView } from "./view.ts";
import { calculateProject } from "../configurator/config-project.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { call, makeConfiguration, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The staff API of the quotation (spec 2026-12-07-configure-lines-design.md §5.2, §5.6): one list over SAP's
// quotations and the portal customers' drafts, the one view a draft and a posted quotation share, the licenses.

const SCHEMA = {
  name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
  fields: [
    { name: "DocEntry", kind: "number", edmType: "Edm.Int32" }, { name: "DocNum", kind: "number", edmType: "Edm.Int32" },
    { name: "CardCode", kind: "string", edmType: "Edm.String" }, { name: "CardName", kind: "string", edmType: "Edm.String" },
    { name: "DocumentStatus", kind: "enum", edmType: "SAPB1.BoStatus", options: [{ value: "O", label: "bost_Open" }, { value: "C", label: "bost_Close" }] },
  ],
} as never;
const Q = { query: { select: [], filter: [], orderby: [] } };
const ITEM = { ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 };
/** A portal customer's draft, submitted (staff's to read and post). */
const portalDraft = (tenantId: string, o: Parameters<typeof makeQuotation>[1] = {}) => makeQuotation(tenantId, { fromPortal: true, cardCode: "C1", ...o });
const sapDoc = (DocEntry: number, more: Record<string, unknown> = {}) => ({
  DocEntry, DocNum: DocEntry + 1000, DocDate: "2026-11-01", CardCode: "C1", CardName: "Fagor", DocTotal: 10, DocumentStatus: "bost_Open",
  DocumentLines: [{ LineNum: 0, ItemCode: "BI-120", Quantity: 1 }], U_CF_Key: null, ...more,
});
const failure = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: unknown }) => ({ code: e.code, data: e.data }));

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });
beforeEach(() => { delete agent.store.Quotations; });

async function world(lic: Parameters<typeof makeTenant>[0] = {}) {
  const t = await makeTenant(lic);
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  const owner = await makeUser("owner", t.tenantId);
  const ctx = { context: { headers: tenantHeaders(t.slug, owner.cookie) } };
  /** A calculated configuration of `quotationId` on a model that does not show the portal indicative prices. */
  const block = async (quotationId: string) => {
    const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL, portalPricing: "request" }).returning();
    const { configId } = await makeConfiguration(t.tenantId, model!.id, { quotationId, entries: { material: "steel" } });
    await calculateProject(t.tenantId, configId);
    return { configId, modelId: model!.id };
  };
  return { ...t, owner, ctx, block };
}

test("rows: drafts first, then SAP's quotations with their step", async () => {
  const w = await world();
  const draft = await portalDraft(w.tenantId);
  await makeQuotation(w.tenantId, { fromPortal: true, clientPrivate: true, cardCode: "C2" });
  const side = await makeQuotation(w.tenantId, { b1DocEntry: 41, step: "accepted", cardCode: "C1" });
  agent.store.Quotations = [sapDoc(42), sapDoc(41)];

  const page = await call(quotationsRouter.rows, Q, w.ctx);
  expect(page.rows.map((r) => [r.Key, r.QuotationId, r.DocEntry ?? null, r.Step])).toEqual([
    [draft.id, draft.id, null, "draft"], ["42", null, 42, null], ["41", side.id, 41, "accepted"],
  ]);
  expect(page.keys).toEqual(["Key"]);
  // A step filter reads Confire's sides only: no SAP call, no side-less SAP quotation.
  const reads = agent.calls.length;
  const accepted = await call(quotationsRouter.rows, { query: { ...Q.query, filter: [{ field: "Step", op: "eq", value: "accepted" }] } }, w.ctx);
  expect(accepted.rows.map((r) => [r.QuotationId, r.DocEntry])).toEqual([[side.id, 41]]);
  expect(agent.calls.length).toBe(reads);
});

test("a draft's DocumentStatus is draft; the default Open view keeps drafts and posted sides, on the list and the board", async () => {
  const w = await world();
  const draft = await portalDraft(w.tenantId);
  const quoted = await makeQuotation(w.tenantId, { b1DocEntry: 43, step: "quoted", cardCode: "C1" });
  const ordered = await makeQuotation(w.tenantId, { b1DocEntry: 44, step: "ordered", cardCode: "C1" });
  agent.store.Quotations = [sapDoc(45)];
  // The seeded Open view (ui-views.ts SEEDED_VIEWS): SAP is asked for bost_Open alone, the drafts answer `draft`.
  const open = { field: "DocumentStatus", op: "in" as const, value: ["draft", "bost_Open"] };
  const list = await call(quotationsRouter.rows, { query: { ...Q.query, filter: [open] } }, w.ctx);
  expect(list.sapError).toBeUndefined();
  expect(list.rows.map((r) => [r.Key, r.DocumentStatus])).toEqual([[draft.id, "draft"], ["45", "bost_Open"]]);
  // Drafts alone (the home tiles' link): no SAP call.
  const reads = agent.calls.length;
  const drafts = await call(quotationsRouter.rows, { query: { ...Q.query, filter: [{ field: "DocumentStatus", op: "eq", value: "draft" }] } }, w.ctx);
  expect(drafts.rows.map((r) => r.QuotationId)).toEqual([draft.id]);
  expect(agent.calls.length).toBe(reads);
  // Beside a side-only filter.
  const page = await call(quotationsRouter.rows, { query: { ...Q.query, filter: [open, { field: "Step", op: "in", value: ["draft", "quoted", "ordered"] }] } }, w.ctx);
  expect(page.rows.map((r) => r.QuotationId).sort()).toEqual([draft.id, quoted.id].sort());
  const board = await call(quotationsRouter.board, { filter: [open] }, w.ctx);
  expect(board.rows.map((r) => r.QuotationId).sort()).toEqual([draft.id, quoted.id].sort());
  // An order closes the SAP quotation: a closed filter finds it.
  const closed = await call(quotationsRouter.board, { filter: [{ field: "DocumentStatus", op: "eq", value: "bost_Close" }] }, w.ctx);
  expect(closed.rows.map((r) => r.QuotationId)).toEqual([ordered.id]);
});

test("the board takes the list's search", async () => {
  const w = await world();
  const fagor = await portalDraft(w.tenantId, { cardCode: "FAG1" });
  await portalDraft(w.tenantId, { cardCode: "ORO2" });
  expect((await call(quotationsRouter.board, { search: "fag" }, w.ctx)).rows.map((r) => r.QuotationId)).toEqual([fagor.id]);
});

test("a SAP quotation's page reads its answers by DocEntry, a portal customer's only, writing nothing", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(42)];
  expect(await call(quotationsRouter.moves, { docEntry: 42 }, w.ctx)).toEqual({ id: null, moves: [] });
  expect(await db.select().from(quotation).where(and(eq(quotation.tenantId, w.tenantId), eq(quotation.b1DocEntry, 42)))).toEqual([]);
  const own = await makeQuotation(w.tenantId, { b1DocEntry: 43, cardCode: "C1" });
  expect(await call(quotationsRouter.moves, { docEntry: 43 }, w.ctx)).toEqual({ id: own.id, moves: [] });
  const portal = await makeQuotation(w.tenantId, { b1DocEntry: 44, cardCode: "C1", fromPortal: true });
  expect(await call(quotationsRouter.moves, { docEntry: 44 }, w.ctx)).toEqual({ id: portal.id, moves: ["accepted", "declined"] });
  await call(quotationsRouter.move, { id: portal.id, to: "accepted" }, w.ctx);
  expect(await call(quotationsRouter.moves, { docEntry: 44 }, w.ctx)).toEqual({ id: portal.id, moves: [] });
});

test("onPortal: the timeline's flag, a portal draft's or a customer's with a portal company", async () => {
  const w = await world();
  const draft = await portalDraft(w.tenantId, { cardCode: "C2" });
  const posted = await makeQuotation(w.tenantId, { b1DocEntry: 42, cardCode: "C1" });
  agent.store.Quotations = [sapDoc(42)];
  expect((await call(quotationsRouter.get, { id: posted.id }, w.ctx)).onPortal).toBe(false);
  expect((await call(quotationsRouter.get, { id: draft.id }, w.ctx)).onPortal).toBe(true);
  await db.insert(portalCompany).values({ tenantId: w.tenantId, cardCode: "C1", cardName: "Fagor", cardType: "cCustomer" });
  expect((await call(quotationsRouter.get, { id: posted.id }, w.ctx)).onPortal).toBe(true);
});

test("configurations need the Configurator, quotations do not", async () => {
  const w = await world({ configuratorSince: null });
  const posted = await call(quotationsRouter.post, { commandId: crypto.randomUUID(), header: { CardCode: "C1" }, lines: [ITEM] }, w.ctx);
  expect(posted.docEntry).toBeGreaterThan(0);
  const refused = { code: "FORBIDDEN", data: { license: "configurator" } };
  expect(await failure(call(router.configs.create, { modelId: crypto.randomUUID() }, w.ctx))).toEqual(refused);
});

test("without Read on Quotations a quotation's blocks, files and block chat are refused too (fails closed)", async () => {
  const w = await world();
  const rep = await makeUser("member", w.tenantId);
  const on = { context: { headers: tenantHeaders(w.slug, rep.cookie) } };
  const { id } = await portalDraft(w.tenantId);
  const { configId } = await w.block(id);
  const files = fileRoutes("internal");
  const upload = (cookie: string) => files.request(`/files/${w.slug}/${id}?name=a.pdf`, { method: "POST", body: "%PDF", headers: { cookie } });
  const shared = (await (await upload(w.owner.cookie)).json()) as { id: string };
  // With the default preset the member reads them.
  expect((await call(router.configs.get, { id: configId }, on)).project.id).toBe(configId);
  await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });

  const refused = { code: "FORBIDDEN", data: undefined };
  expect(await failure(call(router.configs.get, { id: configId }, on))).toEqual(refused);
  expect(await failure(call(router.configs.calculate, { id: configId, set: { material: "alu" } }, on))).toEqual(refused);
  expect(await failure(call(router.configs.select, { configId, candidateIdx: null }, on))).toEqual(refused);
  expect(await failure(call(router.configs.similar, { id: configId, entries: {} }, on))).toEqual(refused);
  expect(await failure(call(router.assistant.thread, { configId }, on))).toEqual(refused);
  expect((await upload(rep.cookie)).status).toBe(403);
  expect((await files.request(`/files/${w.slug}/${shared.id}`, { headers: { cookie: rep.cookie } })).status).toBe(403);
  // Nothing was written by the refused edit.
  const [b] = await db.select({ entries: configuration.entries }).from(configuration).where(eq(configuration.id, configId));
  expect(b!.entries).toEqual({ material: "steel" });
});

test("duplicate is the form filled from SAP; without the Configurator the configured lines stay behind", async () => {
  const off = await world({ configuratorSince: null });
  agent.store.Quotations = [sapDoc(60, { DocumentLines: [{ LineNum: 0, ...ITEM }, { LineNum: 1, ItemCode: "CFG", Quantity: 1, U_CF_Config: crypto.randomUUID() }] })];
  const copy = await call(quotationsRouter.duplicate, { docEntry: 60 }, off.ctx);
  expect(copy.lines).toEqual([ITEM]);
  expect(copy.header).toMatchObject({ CardCode: "C1" });
  // nothing is stored: the form holds it until Save
  expect(await db.select().from(quotation).where(eq(quotation.tenantId, off.tenantId))).toEqual([]);
});

test("staff never read a private portal draft; a draft reads without SAP", async () => {
  const w = await world();
  const hidden = await makeQuotation(w.tenantId, { fromPortal: true, clientPrivate: true, cardCode: "C1" });
  expect(await failure(call(quotationsRouter.get, { id: hidden.id }, w.ctx))).toMatchObject({ code: "NOT_FOUND" });
  const mine = await portalDraft(w.tenantId, { lines: [ITEM] });
  const reads = agent.calls.length;
  const view = await call(quotationsRouter.get, { id: mine.id }, w.ctx);
  expect(agent.calls.length).toBe(reads);
  expect(view).toMatchObject({ id: mine.id, posted: false, step: "draft", docEntry: null, lines: [ITEM] });
  expect(view.moves).toEqual(["declined"]); // a customer's sent draft: staff post it, or decline it
});

test("a posted quotation reads from SAP, its lines SAP's", async () => {
  const w = await world();
  const side = await makeQuotation(w.tenantId, { b1DocEntry: 50, cardCode: "C1" });
  const configId = crypto.randomUUID();
  const stranger = crypto.randomUUID();
  agent.store.Quotations = [sapDoc(50, {
    SalesPersonCode: 4, "@odata.etag": 'W/"7"',
    DocumentLines: [
      { LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, UnitPrice: 1.2, LineTotal: 240 },
      { LineNum: 1, ItemCode: "GEN", ItemDescription: "Cable", Quantity: 1, UnitPrice: 120, LineTotal: 120, U_CF_Config: configId },
      { LineNum: 2, ItemCode: "GEN", ItemDescription: "Cable", Quantity: 10, UnitPrice: 84, LineTotal: 840, U_CF_Config: configId, LineType: "dlt_Alternative" },
      { LineNum: 3, ItemCode: "GEN-NEW", ItemDescription: "Soporte", Quantity: 5, UnitPrice: 3, LineTotal: 15, U_CF_Config: stranger, U_CF_ItemCode: "SOP-1" },
    ],
  })];
  const view = await call(quotationsRouter.get, { id: side.id }, w.ctx);
  expect(view).toMatchObject({ id: side.id, docEntry: 50, docNum: 1050, posted: true, step: "quoted" });
  expect(view.header).toMatchObject({ CardCode: "C1", SalesPersonCode: 4, DocTotal: 10, DocumentStatus: "bost_Open" });
  expect(view.lines.map((l) => [l.LineNum, l.Quantity, l.LineType ?? null, l.U_CF_Config ?? null]))
    .toEqual([[0, 200, null, null], [1, 1, null, configId], [2, 10, "dlt_Alternative", configId], [3, 5, null, stranger]]);
  // The list fields are SAP's after the read.
  expect((await db.select().from(quotation).where(eq(quotation.id, side.id)))[0]!.salesPersonCode).toBe(4);
});

test("SAP down: page 1 still lists the drafts, and says why SAP's rows are missing", async () => {
  const w = await world();
  const draft = await portalDraft(w.tenantId);
  await db.update(sapConnection).set({ agentUrl: "http://127.0.0.1:1" }).where(eq(sapConnection.tenantId, w.tenantId)); // nothing listens
  const page = await call(quotationsRouter.rows, Q, w.ctx);
  expect(page.rows.map((r) => r.QuotationId)).toEqual([draft.id]);
  expect(page.sapError).toBeString();
});

test("a quotation in another SAP company: a customer learns nothing, staff are told which company", async () => {
  const w = await world();
  const side = await makeQuotation(w.tenantId, { b1DocEntry: 70, b1Company: "OTHERDB", cardCode: "C1" });
  const customer = { userId: "c1", side: "external" as const, cardCode: "C1" };
  const asCustomer = await failure(quotationView(w.tenantId, customer, { id: side.id }, { prices: "indicative" }));
  expect(asCustomer).toMatchObject({ code: "NOT_FOUND" });
  expect(await call(quotationsRouter.get, { id: side.id }, w.ctx).catch((e: Error & { code: string }) => [e.code, e.message.includes("OTHERDB")]))
    .toEqual(["CONFLICT", true]);
});
