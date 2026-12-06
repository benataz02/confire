import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import { db, OWNER_ACCESS, quotation, quotationEvent, sapConnection } from "@confire/db";
import { advanceSapSteps, sideFor } from "./walk.ts";
import { postWrite, prepareWrite } from "../entities/entity-write.ts";
import { tenantConnector } from "../sap/b1.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeQuotation, makeTenant, makeUser } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The walk from a quotation (quotations spec §5.6) and the lazy Confire side of a SAP-made one (§5.1, §5.4): through
// the mock agent's B1 and Beas, enterFixed and its events.

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });
beforeEach(() => {
  for (const k of ["Quotations", "Orders", "DeliveryNotes", "Invoices", "beas:WorkorderPos", "beas:Workorder", "beas:Reclamation"]) delete agent.store[k];
});

async function world(beas = false) {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await db.update(sapConnection).set({ beas }).where(eq(sapConnection.tenantId, t.tenantId));
  agent.health.beas = beas;
  const user = await makeUser("member", t.tenantId);
  const row = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
  const events = async (id: string, kind: "created" | "moved") => db.select().from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, id), eq(quotationEvent.kind, kind))).orderBy(asc(quotationEvent.at));
  const moves = async (id: string) => (await events(id, "moved")).map((e) => {
    const p = e.payload as { to: string; from: string; by: string };
    return `${p.from}>${p.to}:${p.by}`;
  });
  return { ...t, user, row, events, moves };
}

const line = (LineNum: number, base?: [number, number, number]) =>
  base ? { LineNum, BaseType: base[0], BaseEntry: base[1], BaseLine: base[2] } : { LineNum };
const sapDoc = (DocEntry: number, DocDate: string, DocumentLines: Record<string, unknown>[], more: Record<string, unknown> = {}) =>
  ({ DocEntry, DocNum: DocEntry + 1000, DocDate, CardCode: "C1", DocTotal: 0, DocumentStatus: "bost_Open", DocumentLines, ...more });

test("an order of any line moves the whole quotation", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 7, cardCode: "C1" });
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [0, 1, 2, 3].map((n) => line(n)))];
  agent.store.Orders = [sapDoc(70, "2026-11-05", [line(0, [23, 7, 3])])]; // line 3 only
  const r = await advanceSapSteps(w.tenantId, [id], { userId: w.user.userId, entity: "Orders" });
  expect(r.changed).toBe(1);
  expect((await w.row(id)).step).toBe("ordered");
  // The copier made the order through Confire: the move is theirs.
  const [moved] = await w.events(id, "moved");
  expect([moved!.actorUserId, (moved!.payload as { docEntry: number }).docEntry]).toEqual([w.user.userId, 70]);
  expect((await advanceSapSteps(w.tenantId, [id])).changed).toBe(0);
});

test("a copy made through Confire walks the sides behind its sources, as its maker's move", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 7, cardCode: "C1" });
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [0, 1].map((n) => ({ ...line(n), ItemCode: "BI-120", Quantity: 1 })))];
  agent.store.Orders = [];
  const conn = await tenantConnector(w.tenantId);
  const ctx = { tenantId: w.tenantId, b1: conn.b1, companyDb: conn.companyDb, userId: w.user.userId, access: OWNER_ACCESS };
  const p = await prepareWrite(ctx, "profile", { op: "copy", input: { sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [7] } });
  await postWrite(ctx, p);
  await notificationsSettled();
  expect((await w.row(id)).step).toBe("ordered");
  expect((await w.events(id, "moved"))[0]!.actorUserId).toBe(w.user.userId);
});

test("the walk never follows a side posted in another SAP company, nor a quotation it was not asked about", async () => {
  const w = await world();
  const other = await makeQuotation(w.tenantId, { b1DocEntry: 7, b1Company: "OTHERCO" });
  const unasked = await makeQuotation(w.tenantId, { b1DocEntry: 8 });
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [line(0)]), sapDoc(8, "2026-11-01", [line(0)])];
  agent.store.Orders = [sapDoc(70, "2026-11-05", [line(0, [23, 7, 0]), line(1, [23, 8, 0])])];
  expect((await advanceSapSteps(w.tenantId, [other.id])).changed).toBe(0);
  expect([(await w.row(other.id)).step, (await w.row(unasked.id)).step]).toEqual(["quoted", "quoted"]);
});

test("a SAP-made quotation's side starts where its documents are", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(41, "2026-10-01", [line(0), line(1)], { CardName: "Fagor", SalesPersonCode: 4, DocTotal: 120.5, DocCurrency: "EUR" })];
  agent.store.Orders = [sapDoc(410, "2026-10-05", [line(0, [23, 41, 1])])];
  agent.store.DeliveryNotes = [sapDoc(420, "2026-10-09", [line(0, [17, 410, 0])])];
  const id = await sideFor(w.tenantId, 41, w.user.userId);
  const q = await w.row(id);
  expect([q.step, q.b1DocEntry, q.b1Company, q.sapStepAt]).toEqual(["delivered", 41, agent.company.db, "2026-10-09"]);
  // The list fields off the one read of the SAP quotation.
  expect([q.cardCode, q.cardName, q.salesPersonCode, q.docNum, q.currency, Number(q.docTotal)]).toEqual(["C1", "Fagor", 4, 1041, "EUR", 120.5]);
  expect(await w.moves(id)).toEqual(["quoted>delivered:sap"]);
  // A second call finds the side: no new row, no new event, no SAP read of the quotation.
  const reads = agent.calls.length;
  expect(await sideFor(w.tenantId, 41, w.user.userId)).toBe(id);
  expect(agent.calls.slice(reads).some((c) => c.route === "/entity")).toBe(false);
  expect((await w.events(id, "created")).length).toBe(1);
});

test("a walk refreshes the list fields from SAP: a sales employee changed in the SAP client shows on the side", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 45, cardCode: "C1", salesPersonCode: 3 });
  agent.store.Quotations = [sapDoc(45, "2026-10-01", [line(0)], { CardName: "Fagor", SalesPersonCode: 7, DocTotal: 99.5, DocCurrency: "EUR" })];
  expect((await advanceSapSteps(w.tenantId, [id])).changed).toBe(0); // nothing descends: no move, still a refresh
  const q = await w.row(id);
  expect([q.cardCode, q.cardName, q.salesPersonCode, q.docNum, Number(q.docTotal), q.currency]).toEqual(["C1", "Fagor", 7, 1045, 99.5, "EUR"]);
  // SAP's -1 is no sales employee.
  agent.store.Quotations[0]!.SalesPersonCode = -1;
  await advanceSapSteps(w.tenantId, [id]);
  expect((await w.row(id)).salesPersonCode).toBeNull();
});

test("a side whose first walk failed is walked again on the next write that needs it", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(46, "2026-10-01", [line(0)])];
  const id = await sideFor(w.tenantId, 46, null);
  expect((await w.row(id)).step).toBe("quoted");
  agent.store.Orders = [sapDoc(460, "2026-10-05", [line(0, [23, 46, 0])])]; // as if the first walk had missed it
  expect(await sideFor(w.tenantId, 46, w.user.userId)).toBe(id);
  expect((await w.row(id)).step).toBe("ordered");
});

test("SAP down: an existing side is answered without its walk", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(47, "2026-10-01", [line(0)])];
  const id = await sideFor(w.tenantId, 47, null);
  await db.update(sapConnection).set({ agentUrl: "http://127.0.0.1:1" }).where(eq(sapConnection.tenantId, w.tenantId)); // nothing listens
  expect(await sideFor(w.tenantId, 47, w.user.userId)).toBe(id);
});

test("a SAP-made quotation nothing descends from starts at quoted", async () => {
  const w = await world();
  agent.store.Quotations = [sapDoc(43, "2026-10-01", [line(0)])];
  const id = await sideFor(w.tenantId, 43, null);
  expect((await w.row(id)).step).toBe("quoted");
  expect(await w.moves(id)).toEqual([]);
});

test("two first writes, one side", async () => {
  const w = await world();
  const b = await makeUser("member", w.tenantId);
  agent.store.Quotations = [sapDoc(41, "2026-10-01", [line(0)])];
  agent.store.Orders = [sapDoc(410, "2026-10-05", [line(0, [23, 41, 0])])];
  const [x, y] = await Promise.all([sideFor(w.tenantId, 41, w.user.userId), sideFor(w.tenantId, 41, b.userId)]);
  expect(x).toBe(y);
  expect((await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length).toBe(1);
  expect((await w.events(x, "created")).length).toBe(1);
  expect(await w.moves(x)).toEqual(["quoted>ordered:sap"]);
});

test("a DocEntry SAP does not have gets no side", async () => {
  const w = await world();
  agent.store.Quotations = [];
  await expect(sideFor(w.tenantId, 44, w.user.userId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await db.select().from(quotation).where(eq(quotation.tenantId, w.tenantId))).length).toBe(0);
});

// The fixed steps follow Beas too (lifecycle spec 2026-11-29; pipelines spec 2026-11-23 §5.2, §5.3).
describe("advanceSapSteps with Beas: the reclamation overlay", () => {
  async function beasWorld(beas = true) {
    const w = await world(beas);
    const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 900 });
    agent.store.Quotations = [sapDoc(900, "2026-10-20", [line(0), line(1)])];
    agent.store.Orders = [{ ...sapDoc(70, "2026-11-01", [line(0, [23, 900, 0]), line(1, [23, 900, 1])]), DocNum: 7070 }];
    agent.store["beas:WorkorderPos"] = [];
    agent.store["beas:Reclamation"] = [];
    const recl = (rid: number, l: number, finishDate = "") =>
      ({ id: rid, documentNo: String(rid), status: 1, baseObjType: "O", baseDocEntry: 70, baseLineNum: l, cardCode: "C1", reclamationDate: "2026-11-10T00:00Z", finishDate });
    return { ...w, id, recl, step: async () => (await w.row(id)).step, walk: () => advanceSapSteps(w.tenantId, [id]) };
  }

  test("an open reclamation on any order line puts it on reclamation; an invoice meanwhile waits; closed, it drops back", async () => {
    const w = await beasWorld();
    agent.store["beas:Reclamation"] = [w.recl(7, 1)];
    await w.walk();
    expect(await w.step()).toBe("reclamation");
    agent.store.Invoices = [sapDoc(80, "2026-11-12", [line(0, [17, 70, 0])])];
    await w.walk();
    expect(await w.step()).toBe("reclamation");
    agent.store["beas:Reclamation"] = [w.recl(7, 1, "2026-11-20T00:00Z")];
    await w.walk();
    expect(await w.step()).toBe("invoiced");
    expect(await w.moves(w.id)).toEqual(["quoted>ordered:sap", "ordered>reclamation:sap", "reclamation>invoiced:sap"]);
  });

  test("without Beas no Beas read, and the reclamation stays off", async () => {
    const w = await beasWorld(false);
    agent.store["beas:Reclamation"] = [w.recl(7, 0)];
    const before = agent.calls.filter((c) => c.route.startsWith("/beas")).length;
    await w.walk();
    expect(agent.calls.filter((c) => c.route.startsWith("/beas")).length).toBe(before);
    expect(await w.step()).toBe("ordered");
  });

  test("SAP wins: an order on a declined quotation still makes it ordered", async () => {
    const w = await beasWorld(false);
    await db.update(quotation).set({ step: "declined" }).where(eq(quotation.id, w.id));
    await w.walk();
    expect(await w.step()).toBe("ordered");
  });

  test("a work order on an order line puts it in production, due by its position", async () => {
    const w = await beasWorld();
    agent.store["beas:WorkorderPos"] = [{ DocEntry: 501, LineNumber: 10, BaseType: "K", BaseDocEntry: 7070, BaseLineNumber2: 1, DeliveryDate: "2026-12-01T00:00:00Z" }];
    agent.store["beas:Workorder"] = [{ DocEntry: 501, DocNum: "001501", DocDate: "2026-11-05T00:00Z", CardCode: "C1", Closed: 0 }];
    const r = await w.walk();
    expect(await w.step()).toBe("in_production");
    expect(r.due).toEqual({ [w.id]: "2026-12-01" });
  });
});
