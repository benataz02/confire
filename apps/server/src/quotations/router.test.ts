import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { db, configModel, configuration, DEFAULT_PRESETS, request } from "@confire/db";
import { quotationsRouter } from "./router.ts";
import { requestsRouter } from "../requests/router.ts";
import { router } from "../orpc/router.ts";
import { fileRoutes } from "../files/files.ts";
import { storePreset } from "../access/sap-access.ts";
import { calculateProject } from "../configurator/config-project.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { t } from "../platform/i18n/index.ts";
import { call, makeConfiguration, makeRequest, makeTenant, makeUser, seedCache, tenantHeaders, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The staff API of SAP's quotations (spec 2026-12-11-no-quotation-table-design.md §4.4: SAP's, by DocEntry, nothing
// joined) and of the customers' requests (spec 2026-12-08-requests-design.md: every status but a draft, the
// lifecycle once posted), the licenses.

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
const sapDoc = (DocEntry: number, more: Record<string, unknown> = {}) => ({
  DocEntry, DocNum: DocEntry + 1000, DocDate: "2026-11-01", CardCode: "C1", CardName: "Fagor", DocTotal: 10, DocumentStatus: "bost_Open",
  DocumentLines: [{ LineNum: 0, ItemCode: "BI-120", Quantity: 1 }], U_CF_Key: null, ...more,
});
const failure = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: unknown; message?: string }) => ({ code: e.code, data: e.data, message: e.message }));

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });
beforeEach(() => { delete agent.store.Quotations; delete agent.store.Orders; });

async function world(lic: Parameters<typeof makeTenant>[0] = {}) {
  const t = await makeTenant(lic);
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  const owner = await makeUser("owner", t.tenantId);
  const ctx = { context: { headers: tenantHeaders(t.slug, owner.cookie) } };
  /** A calculated configuration posted on SAP quotation `docEntry` (of `requestId` when given), on a model that does
   *  not show the portal indicative prices. */
  const block = async (docEntry: number, requestId?: string) => {
    const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL, portalPricing: "request" }).returning();
    const { configId } = await makeConfiguration(t.tenantId, model!.id, { b1DocEntry: docEntry, b1Company: TEST_COMPANY, requestId, entries: { material: "steel" } });
    await calculateProject(t.tenantId, configId);
    return { configId, modelId: model!.id };
  };
  return { ...t, owner, ctx, block };
}

test("rows: SAP's quotations, keyed by DocEntry, nothing of Confire's joined", async () => {
  const w = await world();
  await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 41 });
  agent.store.Quotations = [sapDoc(42), sapDoc(41)];
  const page = await call(quotationsRouter.rows, Q, w.ctx);
  expect(page.rows.map((r) => [r.Key, r.DocEntry])).toEqual([["42", 42], ["41", 41]]);
  expect(page.rows.every((r) => !("QuotationId" in r) && !("Step" in r))).toBe(true);
  expect(page.keys).toEqual(["Key"]);
  // Confire's old fields are no longer list fields.
  expect(await failure(call(quotationsRouter.rows, { query: { ...Q.query, filter: [{ field: "Step", op: "eq", value: "accepted" }] } }, w.ctx)))
    .toMatchObject({ code: "BAD_REQUEST" });
});

test("documents: what a SAP quotation became, live, the sets the user may read", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(50, { DocumentLines: [{ LineNum: 0 }] })];
  agent.store.Orders = [{ ...sapDoc(500), DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: 50, BaseLine: 0 }] }];
  const docs = await call(quotationsRouter.documents, { docEntry: 50 }, w.ctx);
  expect(docs.quotations.map((q) => [q.quotation.docEntry, q.chain.map((d) => `${d.entity}:${d.docEntry}`)])).toEqual([[50, ["Orders:500"]]]);
  const rep = await makeUser("member", w.tenantId);
  await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Orders: "none" } });
  const docsRep = await call(quotationsRouter.documents, { docEntry: 50 }, { context: { headers: tenantHeaders(w.slug, rep.cookie) } });
  expect(docsRep.quotations[0]!.chain).toEqual([]);
});

test("configurations need the Configurator, quotations do not", async () => {
  const w = await world({ configuratorSince: null });
  const posted = await call(quotationsRouter.post, { commandId: crypto.randomUUID(), header: { CardCode: "C1" }, lines: [ITEM] }, w.ctx);
  expect(posted.docEntry).toBeGreaterThan(0);
  expect(posted).not.toHaveProperty("id");
  const refused = { code: "FORBIDDEN", data: { license: "configurator" } };
  expect(await failure(call(router.configs.create, { modelId: crypto.randomUUID() }, w.ctx))).toMatchObject(refused);
});

test("without Read on Quotations a posted request's blocks, files and block chat are refused too (fails closed)", async () => {
  const w = await world();
  const rep = await makeUser("member", w.tenantId);
  const on = { context: { headers: tenantHeaders(w.slug, rep.cookie) } };
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 80 });
  const { configId } = await w.block(80, id);
  const files = fileRoutes("internal");
  const upload = (cookie: string) => files.request(`/files/${w.slug}/requests/${id}?name=a.pdf`, { method: "POST", body: "%PDF", headers: { cookie } });
  const shared = (await (await upload(w.owner.cookie)).json()) as { id: string };
  // With the default preset the member reads them.
  expect((await call(router.configs.get, { id: configId }, on)).project.id).toBe(configId);
  // A posted configuration is written from its quotation's edit: Read on Quotations alone is refused.
  await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "read" } });
  expect(await failure(call(router.configs.calculate, { id: configId, set: { material: "alu" } }, on))).toMatchObject({ code: "CONFLICT" });
  await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });

  const refused = { code: "FORBIDDEN", data: undefined };
  expect(await failure(call(router.configs.get, { id: configId }, on))).toMatchObject(refused);
  expect(await failure(call(router.configs.calculate, { id: configId, set: { material: "alu" } }, on))).toMatchObject(refused);
  expect(await failure(call(router.configs.select, { configId, candidateIdx: null }, on))).toMatchObject(refused);
  expect(await failure(call(router.configs.similar, { id: configId, entries: {} }, on))).toMatchObject(refused);
  expect(await failure(call(router.assistant.thread, { configId }, on))).toMatchObject(refused);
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
  expect(await db.select().from(configuration).where(eq(configuration.tenantId, off.tenantId))).toEqual([]);
});

test("staff never read a draft; a sent one reads without SAP, staff's to post or decline", async () => {
  const w = await world();
  const hidden = await makeRequest(w.tenantId, { cardCode: "C1", status: "draft" });
  expect(await failure(call(requestsRouter.get, { id: hidden.id }, w.ctx))).toMatchObject({ code: "NOT_FOUND" });
  const sent = await makeRequest(w.tenantId, { cardCode: "C1", lines: [ITEM] });
  const reads = agent.calls.length;
  const view = await call(requestsRouter.get, { id: sent.id }, w.ctx);
  expect(agent.calls.length).toBe(reads);
  expect(view).toMatchObject({ id: sent.id, status: "submitted", docEntry: null, answers: [], lines: [ITEM], canDecline: true, canEdit: true });
  expect((await call(requestsRouter.rows, Q, w.ctx)).rows.map((r) => r.Key)).toEqual([sent.id]);
  await call(requestsRouter.decline, { id: sent.id, note: "Not ours" }, w.ctx);
  expect(await call(requestsRouter.get, { id: sent.id }, w.ctx)).toMatchObject({ status: "declined", canDecline: false, canEdit: false });
});

test("a quoted request: listed with every status, its DocEntry, staff record the customer's answer once", async () => {
  const w = await world();
  const quoted = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 43 });
  const ordered = await makeRequest(w.tenantId, { cardCode: "C1", status: "ordered", b1DocEntry: 44 });
  const rows = await call(requestsRouter.rows, Q, w.ctx);
  expect(rows.rows.map((r) => r.Key).sort()).toEqual([quoted.id, ordered.id].sort());
  const byStatus = await call(requestsRouter.rows, { query: { ...Q.query, filter: [{ field: "Status", op: "eq", value: "ordered" }] } }, w.ctx);
  expect(byStatus.rows.map((r) => r.Key)).toEqual([ordered.id]);

  const view = await call(requestsRouter.get, { id: quoted.id }, w.ctx);
  expect(view).toMatchObject({ status: "quoted", docEntry: 43, answers: ["accepted", "declined"], canEdit: false, canDecline: false });
  expect(await call(requestsRouter.answer, { id: quoted.id, to: "accepted", note: "By phone" }, w.ctx)).toMatchObject({ status: "accepted", answers: [] });
  expect(await failure(call(requestsRouter.answer, { id: quoted.id, to: "declined" }, w.ctx))).toMatchObject({ code: "CONFLICT", message: t("QUOTE_ALREADY_ANSWERED") });
});

test("a request posted in another SAP company names no DocEntry here and reads no SAP documents", async () => {
  const w = await world();
  const r = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 70, b1Company: "OTHERDB" });
  expect(await call(requestsRouter.get, { id: r.id }, w.ctx)).toMatchObject({ status: "quoted", docEntry: null });
  expect(await call(requestsRouter.documents, { id: r.id }, w.ctx)).toEqual({ quotations: [] });
});

test("progress on open: a request's walk; the agent down answers, the status stays", async () => {
  const w = await world();
  const r = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 90 });
  agent.store.Quotations = [sapDoc(90)];
  agent.store.Orders = [{ ...sapDoc(900), DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: 90, BaseLine: 0 }] }];
  expect(await call(requestsRouter.progress, { id: r.id }, w.ctx)).toEqual({ changed: true });
  const r2 = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 91 });
  await db.execute(sql`update sap_connection set agent_url = 'http://127.0.0.1:9' where tenant_id = ${w.tenantId}`);
  expect((await call(requestsRouter.get, { id: r2.id }, w.ctx)).status).toBe("quoted");
  const down = await failure(call(requestsRouter.progress, { id: r2.id }, w.ctx));
  expect(["SERVICE_UNAVAILABLE", "BAD_GATEWAY"]).toContain((down as { code: string }).code);
  expect((await db.select().from(request).where(eq(request.id, r2.id)))[0]!.status).toBe("quoted");
});
