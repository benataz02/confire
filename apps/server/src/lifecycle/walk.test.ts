import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import { db, OWNER_ACCESS, quotationEvent, request, sapConnection } from "@confire/db";
import { advanceRequests, requestsPostedAs } from "./walk.ts";
import { postWrite, prepareWrite } from "../entities/entity-write.ts";
import { tenantConnector } from "../sap/b1.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeRequest, makeTenant, makeUser, TEST_COMPANY } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The walk of a posted request (spec 2026-12-11-no-quotation-table-design.md §4.3): through the mock agent's B1 and
// Beas, enterFixed and its events. Only the request's customer's documents count.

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
  const row = async (id: string) => (await db.select().from(request).where(eq(request.id, id)))[0]!;
  const events = async (id: string, kind: "created" | "moved") => db.select().from(quotationEvent)
    .where(and(eq(quotationEvent.requestId, id), eq(quotationEvent.kind, kind))).orderBy(asc(quotationEvent.at));
  const moves = async (id: string) => (await events(id, "moved")).map((e) => {
    const p = e.payload as { to: string; from: string; by: string };
    return `${p.from}>${p.to}:${p.by}`;
  });
  return { ...t, user, row, events, moves };
}

const line = (LineNum: number, base?: [number, number, number]) =>
  base ? { LineNum, BaseType: base[0], BaseEntry: base[1], BaseLine: base[2] } : { LineNum };
const posted = (tenantId: string, docEntry: number, o: { cardCode?: string; status?: "quoted" | "accepted" | "declined"; b1Company?: string } = {}) =>
  makeRequest(tenantId, { cardCode: o.cardCode ?? "C1", status: o.status ?? "quoted", b1DocEntry: docEntry, ...(o.b1Company ? { b1Company: o.b1Company } : {}) });
const sapDoc = (DocEntry: number, DocDate: string, DocumentLines: Record<string, unknown>[], more: Record<string, unknown> = {}) =>
  ({ DocEntry, DocNum: DocEntry + 1000, DocDate, CardCode: "C1", DocTotal: 0, DocumentStatus: "bost_Open", DocumentLines, ...more });

test("an order of any line moves the whole request", async () => {
  const w = await world();
  const { id } = await posted(w.tenantId, 7);
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [0, 1, 2, 3].map((n) => line(n)))];
  agent.store.Orders = [sapDoc(70, "2026-11-05", [line(0, [23, 7, 3])])]; // line 3 only
  const r = await advanceRequests(w.tenantId, [id], { userId: w.user.userId, entity: "Orders" });
  expect(r.changed).toBe(1);
  expect(await w.row(id)).toMatchObject({ status: "ordered", sapStatusAt: "2026-11-05" });
  // The copier made the order through Confire: the move is theirs.
  const [moved] = await w.events(id, "moved");
  expect([moved!.actorUserId, (moved!.payload as { docEntry: number }).docEntry]).toEqual([w.user.userId, 70]);
  expect((await advanceRequests(w.tenantId, [id])).changed).toBe(0);
});

test("a copy advances the request it came from, by its maker", async () => {
  const w = await world();
  const { id } = await posted(w.tenantId, 7);
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [0, 1].map((n) => ({ ...line(n), ItemCode: "BI-120", Quantity: 1 })))];
  agent.store.Orders = [];
  const conn = await tenantConnector(w.tenantId);
  const ctx = { tenantId: w.tenantId, b1: conn.b1, companyDb: conn.companyDb, userId: w.user.userId, access: OWNER_ACCESS };
  const p = await prepareWrite(ctx, "profile", { op: "copy", input: { sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [7] } });
  await postWrite(ctx, p);
  await notificationsSettled();
  expect((await w.row(id)).status).toBe("ordered");
  expect((await w.events(id, "moved"))[0]!.actorUserId).toBe(w.user.userId);
});

test("the walk never follows a request posted in another SAP company, nor one it was not asked about, nor one unposted", async () => {
  const w = await world();
  const other = await posted(w.tenantId, 7, { b1Company: "OTHERCO" });
  const unasked = await posted(w.tenantId, 8);
  const sent = await makeRequest(w.tenantId, { cardCode: "C1" });
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [line(0)]), sapDoc(8, "2026-11-01", [line(0)])];
  agent.store.Orders = [sapDoc(70, "2026-11-05", [line(0, [23, 7, 0]), line(1, [23, 8, 0])])];
  expect((await advanceRequests(w.tenantId, [other.id, sent.id])).changed).toBe(0);
  expect([(await w.row(other.id)).status, (await w.row(unasked.id)).status, (await w.row(sent.id)).status]).toEqual(["quoted", "quoted", "submitted"]);
});

test("a walk credits only the request's customer's documents", async () => {
  const w = await world();
  const { id } = await posted(w.tenantId, 7);
  // The SAP quotation was moved to another customer in the SAP client: nothing of SAP's reaches C1's request.
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [line(0)], { CardCode: "C2" })];
  agent.store.Orders = [sapDoc(70, "2026-11-05", [line(0, [23, 7, 0])], { CardCode: "C2" })];
  expect((await advanceRequests(w.tenantId, [id])).changed).toBe(0);
  expect((await w.row(id)).status).toBe("quoted");
  expect(await w.events(id, "moved")).toEqual([]);
  // Its own quotation, another customer's order of it: still not C1's progress.
  agent.store.Quotations = [sapDoc(7, "2026-11-01", [line(0)])];
  expect((await advanceRequests(w.tenantId, [id])).changed).toBe(0);
  expect(await w.events(id, "moved")).toEqual([]);
});

test("requestsPostedAs: the requests posted as these DocEntries, in that company", async () => {
  const w = await world();
  const a = await posted(w.tenantId, 7);
  await posted(w.tenantId, 8, { b1Company: "OTHERCO" });
  await makeRequest(w.tenantId, { cardCode: "C1" });
  expect(await requestsPostedAs(w.tenantId, TEST_COMPANY, [7, 8])).toEqual([a.id]);
  expect(await requestsPostedAs(w.tenantId, TEST_COMPANY, [])).toEqual([]);
});

// The fixed steps follow Beas too (lifecycle spec 2026-11-29; pipelines spec 2026-11-23 §5.2, §5.3).
describe("advanceRequests with Beas: the reclamation overlay", () => {
  async function beasWorld(beas = true) {
    const w = await world(beas);
    const { id } = await posted(w.tenantId, 900);
    agent.store.Quotations = [sapDoc(900, "2026-10-20", [line(0), line(1)])];
    agent.store.Orders = [{ ...sapDoc(70, "2026-11-01", [line(0, [23, 900, 0]), line(1, [23, 900, 1])]), DocNum: 7070 }];
    agent.store["beas:WorkorderPos"] = [];
    agent.store["beas:Reclamation"] = [];
    const recl = (rid: number, l: number, finishDate = "") =>
      ({ id: rid, documentNo: String(rid), status: 1, baseObjType: "O", baseDocEntry: 70, baseLineNum: l, cardCode: "C1", reclamationDate: "2026-11-10T00:00Z", finishDate });
    return { ...w, id, recl, step: async () => (await w.row(id)).status, walk: () => advanceRequests(w.tenantId, [id]) };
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

  test("SAP wins: an order on a declined request still makes it ordered", async () => {
    const w = await beasWorld(false);
    await db.update(request).set({ status: "declined" }).where(eq(request.id, w.id));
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
