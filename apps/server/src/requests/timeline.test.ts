import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { configModel, db, quotationEvent, request } from "@confire/db";
import { requestDocuments, requestProgress, timelineEvents } from "./timeline.ts";
import { addComment, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeConfiguration, makeRequest, makeTenant, makeUser, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A request's timeline (spec 2026-12-11-no-quotation-table-design.md §4.3–4.4): its events, fenced by its locked
// CardCode, and — once posted — the SAP quotation and what SAP made of it, live, the customer's own only.

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });

const sapDoc = (DocEntry: number, DocDate: string, CardCode: string, DocumentLines: Record<string, unknown>[]) =>
  ({ DocEntry, DocNum: DocEntry + 1000, DocDate, CardCode, DocTotal: 10, DocumentStatus: "bost_Open", DocumentLines });
const failure = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

async function world() {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  const owner = await makeUser("owner", t.tenantId);
  const staff: Actor = { userId: owner.userId, side: "internal" };
  const customer = (cardCode: string): Actor => ({ userId: "portal-user", side: "external", cardCode });
  return { ...t, staff, customer };
}

test("documents: the SAP quotation a request was posted as, and what SAP made of it — the customer's own only", async () => {
  const w = await world();
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 7 });
  agent.store.Quotations = [sapDoc(7, "2026-10-02", "C1", [{ LineNum: 0 }, { LineNum: 1 }])];
  agent.store.Orders = [
    sapDoc(70, "2026-10-05", "C1", [{ LineNum: 0, BaseType: 23, BaseEntry: 7, BaseLine: 1 }]),
    sapDoc(71, "2026-10-06", "C9", [{ LineNum: 0, BaseType: 23, BaseEntry: 7, BaseLine: 0 }]),
  ];
  const chain = (d: Awaited<ReturnType<typeof requestDocuments>>) =>
    d.quotations.map((q) => [q.quotation.docEntry, q.current, q.chain.map((x) => `${x.entity}:${x.docEntry}`)]);
  expect(chain(await requestDocuments(w.tenantId, id, w.staff))).toEqual([[7, true, ["Orders:71", "Orders:70"]]]);
  expect(chain(await requestDocuments(w.tenantId, id, w.customer("C1")))).toEqual([[7, true, ["Orders:70"]]]);
  // Another company's customer: the request's locked CardCode answers, before any SAP read.
  const before = agent.calls.length;
  expect(await failure(requestDocuments(w.tenantId, id, w.customer("C2")))).toBe("NOT_FOUND");
  expect(agent.calls.length).toBe(before);
  // Not posted, or posted in another SAP company: nothing of SAP's.
  const sent = await makeRequest(w.tenantId, { cardCode: "C1" });
  expect(await requestDocuments(w.tenantId, sent.id, w.staff)).toEqual({ quotations: [] });
  const elsewhere = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 7, b1Company: "OTHERCO" });
  expect(await requestDocuments(w.tenantId, elsewhere.id, w.staff)).toEqual({ quotations: [] });
});

test("documents: a quotation SAP now names another customer's is not the request's customer's to read", async () => {
  const w = await world();
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 8 });
  agent.store.Quotations = [sapDoc(8, "2026-10-02", "C2", [{ LineNum: 0 }])];
  expect(await failure(requestDocuments(w.tenantId, id, w.customer("C1")))).toBe("NOT_FOUND");
  expect(await failure(requestDocuments(w.tenantId, id, w.customer("C2")))).toBe("NOT_FOUND");
  expect((await requestDocuments(w.tenantId, id, w.staff)).quotations.map((q) => q.quotation.cardCode)).toEqual(["C2"]);
});

test("events: the portal reads its external ones; labels per block", async () => {
  const w = await world();
  const [m] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning();
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 9 });
  const { configId } = await makeConfiguration(w.tenantId, m!.id, { requestId: id, b1DocEntry: 9, b1Company: TEST_COMPANY });
  await addComment(w.tenantId, { requestId: id }, w.staff, "between us", true);
  await addComment(w.tenantId, { requestId: id }, w.staff, "for the client", false);
  await db.insert(quotationEvent).values({
    tenantId: w.tenantId, requestId: id, kind: "submitted", actorSide: "external",
    payload: { inputs: { [configId]: { entries: {}, batches: [1], tables: {} } } },
  });
  const staff = await timelineEvents(w.tenantId, { requestId: id }, w.staff);
  expect(staff.events.map((e) => e.note ?? e.kind)).toEqual(["between us", "for the client", "submitted"]);
  expect(Object.keys(staff.labels)).toEqual([configId]);
  const client = await timelineEvents(w.tenantId, { requestId: id }, w.customer("C1"));
  expect(client.events.map((e) => e.note ?? e.kind)).toEqual(["for the client", "submitted"]);
  expect(client.events[1]!.payload).toEqual({}); // the frozen inputs stay home
  expect(await failure(timelineEvents(w.tenantId, { requestId: id }, w.customer("C2")))).toBe("NOT_FOUND");
});

test("events: a customer's payloads name no SAP company, carry no block keys nor a mail's error", async () => {
  const w = await world();
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "ordered", b1DocEntry: 11 });
  const fileId = crypto.randomUUID();
  await db.insert(quotationEvent).values([
    { kind: "moved" as const, payload: { to: "quoted", from: "submitted", by: "staff", docEntry: 11, docNum: 1011, value: 240, inputs: {}, company: TEST_COMPANY, blockKeys: { b: "k" } } },
    { kind: "moved" as const, payload: { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 70, docNum: 1070, docDate: "2026-12-01", company: TEST_COMPANY } },
    { kind: "document_sent" as const, payload: { entity: "Orders", docEntry: 70, docNum: 1070, company: TEST_COMPANY, fileId, to: [], error: "mailbox full" } },
  ].map((e) => ({ ...e, tenantId: w.tenantId, requestId: id, actorSide: "internal" as const, payload: e.payload as never })));
  const client = await timelineEvents(w.tenantId, { requestId: id }, w.customer("C1"));
  expect(client.events.map((e) => e.payload)).toEqual([
    { to: "quoted", from: "submitted", by: "staff", docEntry: 11, docNum: 1011, value: 240 },
    { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 70, docNum: 1070, docDate: "2026-12-01" },
    { entity: "Orders", docEntry: 70, docNum: 1070, fileId, to: [] },
  ]);
  const staff = await timelineEvents(w.tenantId, { requestId: id }, w.staff);
  expect(staff.events.every((e) => (e.payload as { company?: string }).company === TEST_COMPANY)).toBe(true);
});

test("progress: the page's walk answers whether it moved", async () => {
  const w = await world();
  const { id } = await makeRequest(w.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 12 });
  agent.store.Quotations = [sapDoc(12, "2026-10-01", "C1", [{ LineNum: 0 }])];
  agent.store.Orders = [sapDoc(120, "2026-10-05", "C1", [{ LineNum: 0, BaseType: 23, BaseEntry: 12, BaseLine: 0 }])];
  expect(await failure(requestProgress(w.tenantId, id, w.customer("C2")))).toBe("NOT_FOUND");
  expect(await requestProgress(w.tenantId, id, w.customer("C1"))).toEqual({ changed: true });
  expect((await db.select().from(request).where(eq(request.id, id)))[0]!.status).toBe("ordered");
  expect(await requestProgress(w.tenantId, id, w.staff)).toEqual({ changed: false });
});
