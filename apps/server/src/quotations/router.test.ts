import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, configModel, configuration, DEFAULT_PRESETS, quotation, sapConnection } from "@confire/db";
import { quotationsRouter } from "./router.ts";
import { router } from "../orpc/router.ts";
import { fileRoutes } from "../files/files.ts";
import { storePreset } from "../access/sap-access.ts";
import { quotationView } from "./view.ts";
import { calculateProject } from "../configurator/config-project.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { call, makeBlock, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders, TEST_ITEMS, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The staff API of the quotation (spec 2026-12-06-quotations-design.md §5.8, §5.9): one list over SAP's quotations
// and Confire's drafts, the one view a draft and a posted quotation share, and the licenses per line kind.

const SCHEMA = {
  name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
  fields: [
    { name: "DocEntry", kind: "number", edmType: "Edm.Int32" }, { name: "DocNum", kind: "number", edmType: "Edm.Int32" },
    { name: "CardCode", kind: "string", edmType: "Edm.String" }, { name: "CardName", kind: "string", edmType: "Edm.String" },
  ],
} as never;
const Q = { query: { select: [], filter: [], orderby: [] } };
const ITEM = { kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 } as const;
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
  /** A calculated block of `quotationId` on a model that does not show the portal indicative prices. */
  const block = async (quotationId: string) => {
    const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL, portalPricing: "request" }).returning();
    const { configId } = await makeBlock(t.tenantId, quotationId, model!.id, { name: "Fagor", batches: [100], entries: { material: "steel" }, tables: TEST_ITEMS });
    await calculateProject(t.tenantId, configId);
    return { configId, modelId: model!.id };
  };
  return { ...t, owner, ctx, block };
}
const blockOf = (lines: { kind: string }[]) => lines.find((l) => l.kind === "block") as
  { lines: { UnitPrice: number | null }[]; issue: string | null; calculated: boolean } | undefined;

test("rows: drafts first, then SAP's quotations with their step", async () => {
  const w = await world();
  const draft = await makeQuotation(w.tenantId, { cardCode: "C1" });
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

test("the default Open view keeps posted sides beside the drafts, on the list's side filters and the board", async () => {
  const w = await world();
  const draft = await makeQuotation(w.tenantId, { cardCode: "C1" });
  const quoted = await makeQuotation(w.tenantId, { b1DocEntry: 43, step: "quoted", cardCode: "C1" });
  const ordered = await makeQuotation(w.tenantId, { b1DocEntry: 44, step: "ordered", cardCode: "C1" });
  // The seeded Open view (ui-views.ts DOCUMENTS) beside a side-only filter.
  const open = { field: "DocumentStatus", op: "in" as const, value: ["bost_Open"] };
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
  const fagor = await makeQuotation(w.tenantId, { cardCode: "FAG1" });
  await makeQuotation(w.tenantId, { cardCode: "ORO2" });
  expect((await call(quotationsRouter.board, { search: "fag" }, w.ctx)).rows.map((r) => r.QuotationId)).toEqual([fagor.id]);
});

test("a comment on a SAP-made quotation creates its side", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(42)];
  await call(quotationsRouter.timeline.comment, { docEntry: 42, note: "Called the buyer", internal: true }, w.ctx);
  const [side] = await db.select().from(quotation).where(and(eq(quotation.tenantId, w.tenantId), eq(quotation.b1DocEntry, 42)));
  expect(side).toMatchObject({ step: "quoted", cardCode: "C1", createdBy: w.owner.userId });
  const { events } = await call(quotationsRouter.timeline.list, { id: side!.id }, w.ctx);
  expect(events.map((e) => [e.kind, e.note, e.visibility])).toEqual([["created", null, "external"], ["comment", "Called the buyer", "internal"]]);
});

test("blocks need the Configurator, quotations do not", async () => {
  const w = await world({ configuratorSince: null });
  const { id } = await call(quotationsRouter.create, {}, w.ctx);
  const first = await call(quotationsRouter.get, { id }, w.ctx);
  await call(quotationsRouter.patch, { id, header: { CardCode: "C1" }, lines: [ITEM], expectUpdatedAt: new Date(first.updatedAt!) }, w.ctx);
  const draft = await call(quotationsRouter.get, { id }, w.ctx);
  expect(draft.lines).toEqual([{ kind: "item", lineNum: null, ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200, UnitPrice: null, LineTotal: null, code: null }]);
  const posted = await call(quotationsRouter.post, { id, commandId: draft.commandId! }, w.ctx);
  expect(posted.docEntry).toBeGreaterThan(0);
  const refused = { code: "FORBIDDEN", data: { license: "configurator" } };
  expect(await failure(call(quotationsRouter.addBlock, { id, modelId: crypto.randomUUID(), name: "Fagor" }, w.ctx))).toEqual(refused);
  expect(await failure(call(quotationsRouter.removeBlock, { id, configId: crypto.randomUUID() }, w.ctx))).toEqual(refused);
  expect(await failure(call(quotationsRouter.duplicateBlock, { id, configId: crypto.randomUUID() }, w.ctx))).toEqual(refused);
  // A draft started with a block is refused whole: no empty draft left behind.
  const before = (await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length;
  expect(await failure(call(quotationsRouter.create, { block: { modelId: crypto.randomUUID(), name: "Fagor" } }, w.ctx))).toEqual(refused);
  expect((await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length).toBe(before);
});

test("without Read on Quotations a quotation's blocks, files and block chat are refused too (fails closed)", async () => {
  const w = await world();
  const rep = await makeUser("member", w.tenantId);
  const on = { context: { headers: tenantHeaders(w.slug, rep.cookie) } };
  const { id } = await makeQuotation(w.tenantId, { cardCode: "C1" });
  const { configId, modelId } = await w.block(id);
  const files = fileRoutes("internal");
  const upload = (cookie: string) => files.request(`/files/${w.slug}/${id}?name=a.pdf`, { method: "POST", body: "%PDF", headers: { cookie } });
  const shared = (await (await upload(w.owner.cookie)).json()) as { id: string };
  // With the default preset the member reads them.
  expect((await call(router.configs.get, { id: configId }, on)).project.id).toBe(configId);
  await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });

  const refused = { code: "FORBIDDEN", data: undefined };
  expect(await failure(call(router.configs.get, { id: configId }, on))).toEqual(refused);
  expect(await failure(call(router.configs.calculate, { id: configId, set: { material: "alu" } }, on))).toEqual(refused);
  expect(await failure(call(router.configs.select, { configId, selection: [] }, on))).toEqual(refused);
  expect(await failure(call(router.configs.similar, { id: configId, entries: {} }, on))).toEqual(refused);
  expect(await failure(call(router.configs.update, { id: configId, modelId }, on))).toEqual(refused);
  expect(await failure(call(router.assistant.thread, { configId }, on))).toEqual(refused);
  expect((await upload(rep.cookie)).status).toBe(403);
  expect((await files.request(`/files/${w.slug}/${shared.id}`, { headers: { cookie: rep.cookie } })).status).toBe(403);
  // Nothing was written by the refused edit.
  const [b] = await db.select({ entries: configuration.entries }).from(configuration).where(eq(configuration.id, configId));
  expect(b!.entries).toEqual({ material: "steel" });
});

test("a write by docEntry that is refused anyway leaves no side behind", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(43)];
  const { modelId } = await w.block((await makeQuotation(w.tenantId)).id);
  expect((await failure(call(quotationsRouter.addBlock, { docEntry: 43, modelId, name: "Fagor" }, w.ctx))).code).toBe("CONFLICT");
  expect((await failure(call(quotationsRouter.move, { docEntry: 43, to: "quoted" }, w.ctx))).code).toBe("CONFLICT");
  expect(await db.select().from(quotation).where(and(eq(quotation.tenantId, w.tenantId), eq(quotation.b1DocEntry, 43)))).toEqual([]);
  // An allowed one makes it.
  await call(quotationsRouter.move, { docEntry: 43, to: "accepted" }, w.ctx);
  expect(await db.select().from(quotation).where(and(eq(quotation.tenantId, w.tenantId), eq(quotation.b1DocEntry, 43)))).toHaveLength(1);
});

test("duplicate without the Configurator copies the plain lines only", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { cardCode: "C1", lines: [ITEM] });
  await w.block(id);
  const full = await call(quotationsRouter.duplicate, { id }, w.ctx);
  expect((await db.select().from(configuration).where(eq(configuration.quotationId, full.id)))).toHaveLength(1);
  const off = await world({ configuratorSince: null });
  const { id: src } = await makeQuotation(off.tenantId, { cardCode: "C1", lines: [ITEM] });
  await off.block(src);
  const copy = await call(quotationsRouter.duplicate, { id: src }, off.ctx);
  const [row] = await db.select().from(quotation).where(eq(quotation.id, copy.id));
  expect(row!.draft!.lines).toEqual([ITEM]);
  expect(await db.select().from(configuration).where(eq(configuration.quotationId, copy.id))).toEqual([]);
});

test("create with a block: the draft's one line is its configuration, made together", async () => {
  const w = await world();
  const [model] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning();
  const { id, configId } = await call(quotationsRouter.create, { block: { modelId: model!.id, name: "Fagor" } }, w.ctx);
  const [q] = await db.select().from(quotation).where(eq(quotation.id, id));
  expect(q!.draft!.lines).toEqual([{ kind: "block", configId }]);
  const [c] = await db.select().from(configuration).where(eq(configuration.id, configId!));
  expect(c).toMatchObject({ quotationId: id, modelId: model!.id, name: "Fagor", batches: TEST_MODEL.batchDefaults });
  // an unknown model creates nothing
  const before = (await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length;
  expect((await failure(call(quotationsRouter.create, { block: { modelId: crypto.randomUUID(), name: "x" } }, w.ctx)) as { code: string }).code).toBe("NOT_FOUND");
  expect((await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length).toBe(before);
});

test("staff never read a private portal draft; a draft reads without SAP", async () => {
  const w = await world();
  const hidden = await makeQuotation(w.tenantId, { fromPortal: true, clientPrivate: true, cardCode: "C1" });
  expect(await failure(call(quotationsRouter.get, { id: hidden.id }, w.ctx))).toMatchObject({ code: "NOT_FOUND" });
  const mine = await makeQuotation(w.tenantId, { cardCode: "C1", lines: [ITEM] });
  const reads = agent.calls.length;
  const view = await call(quotationsRouter.get, { id: mine.id }, w.ctx);
  expect(agent.calls.length).toBe(reads);
  expect(view).toMatchObject({ id: mine.id, posted: false, open: true, step: "draft", docEntry: null, etag: null });
  expect(view.moves.length).toBeGreaterThan(0);
});

test("a posted quotation reads from SAP, its lines grouped into blocks by their tag", async () => {
  const w = await world();
  const side = await makeQuotation(w.tenantId, { b1DocEntry: 50, cardCode: "C1" });
  const [model] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning();
  const { configId } = await makeBlock(w.tenantId, side.id, model!.id, { name: "Fagor" });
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
  const view = await call(quotationsRouter.get, { docEntry: 50 }, w.ctx);
  expect(view).toMatchObject({ id: side.id, docEntry: 50, docNum: 1050, posted: true, open: true, step: "quoted", etag: 'W/"7"' });
  expect(view.header).toMatchObject({ CardCode: "C1", SalesPersonCode: 4, DocTotal: 10, DocumentStatus: "bost_Open" });
  expect(view.lines.map((l) => (l.kind === "block" ? [l.kind, l.configId, l.lines.map((x) => [x.Quantity, x.alternative])] : [l.kind, l.lineNum, l.code])))
    .toEqual([["item", 0, null], ["block", configId, [[1, false], [10, true]]], ["new", 3, "SOP-1"]]);
  // The list fields are SAP's after the read.
  expect((await db.select().from(quotation).where(eq(quotation.id, side.id)))[0]!.salesPersonCode).toBe(4);
});

test("SAP down: page 1 still lists the drafts, and says why SAP's rows are missing", async () => {
  const w = await world();
  const draft = await makeQuotation(w.tenantId, { cardCode: "C1" });
  await db.update(sapConnection).set({ agentUrl: "http://127.0.0.1:1" }).where(eq(sapConnection.tenantId, w.tenantId)); // nothing listens
  const page = await call(quotationsRouter.rows, Q, w.ctx);
  expect(page.rows.map((r) => r.QuotationId)).toEqual([draft.id]);
  expect(page.sapError).toBeString();
});

test("a customer never reads the parts of a block a reopened quotation added; staff read them priced", async () => {
  const w = await world();
  const side = await makeQuotation(w.tenantId, { b1DocEntry: 60, step: "draft", cardCode: "C1" });
  const { modelId } = await w.block(side.id);
  agent.store.Quotations = [sapDoc(60, { DocumentLines: [{ LineNum: 0, ItemCode: "BI-120", Quantity: 1, UnitPrice: 2, LineTotal: 2 }] })];
  const customer = { userId: "c1", side: "external" as const, cardCode: "C1" };
  const asCustomer = await quotationView(w.tenantId, customer, { docEntry: 60 }, { prices: "indicative" });
  // SAP's own lines are the quotation as sent: their prices show.
  expect(asCustomer.lines[0]).toMatchObject({ kind: "item", UnitPrice: 2 });
  // A block not in SAP yet would post as its parts: a customer reads its per-batch figures only (portal/projection.ts),
  // whatever the model shows.
  expect(blockOf(asCustomer.lines)!.lines).toEqual([]);
  await db.update(configModel).set({ portalPricing: "indicative" }).where(eq(configModel.id, modelId));
  expect(blockOf((await quotationView(w.tenantId, customer, { docEntry: 60 }, { prices: "indicative" })).lines)!.lines).toEqual([]);
  const staff = blockOf((await call(quotationsRouter.get, { docEntry: 60 }, w.ctx)).lines)!;
  expect(staff.lines.length).toBeGreaterThan(0);
  expect(staff.lines.every((l) => l.UnitPrice !== null)).toBe(true);
});

test("a draft's block whose price list was never read says so, without calling SAP", async () => {
  const w = await world();
  const draft = await makeQuotation(w.tenantId, { cardCode: "C1" });
  const { modelId } = await w.block(draft.id);
  // A BOM makes the model priced off price list 1, which sap_cache has never held.
  await db.update(configModel).set({ definition: { ...TEST_MODEL, bom: [{ itemCode: '"X"', qty: "1" }] } as never }).where(eq(configModel.id, modelId));
  const reads = agent.calls.length;
  const b = blockOf((await call(quotationsRouter.get, { id: draft.id }, w.ctx)).lines)!;
  expect(agent.calls.length).toBe(reads);
  expect(b).toMatchObject({ calculated: true, lines: [] });
  expect(b.issue).toContain("Price list 1");
});

test("a draft line naming no block is left out, not a 500", async () => {
  const w = await world();
  const draft = await makeQuotation(w.tenantId, { cardCode: "C1", lines: [ITEM, { kind: "block", configId: crypto.randomUUID() }] });
  expect((await call(quotationsRouter.get, { id: draft.id }, w.ctx)).lines.map((l) => l.kind)).toEqual(["item"]);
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
