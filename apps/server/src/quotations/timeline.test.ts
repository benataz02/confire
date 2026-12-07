import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { configModel, db, quotation, quotationEvent } from "@confire/db";
import { quotationDocuments, quotationProgress, timelineEvents } from "./timeline.ts";
import { addComment, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeConfiguration, makeQuotation, makeTenant, makeUser, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A quotation's timeline (quotations spec §5.6, §5.7): its events, fenced per side, and the SAP documents it became.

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

test("documents: every SAP quotation it has had, newest first, each with what SAP made of it — the customer's own only", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 7, cardCode: "C1" });
  // Quoted before as 6 (closed in SAP, re-quoted as 7); a quotation of another company names a stranger here.
  await db.insert(quotationEvent).values([6, 5].map((docEntry, i) => ({
    tenantId: w.tenantId, quotationId: id, kind: "moved" as const, actorSide: "internal" as const,
    payload: { to: "quoted", from: "draft", by: "staff", docEntry, docNum: null, value: 0, mode: "created", inputs: {}, company: i ? "OTHERCO" : TEST_COMPANY } as never,
  })));
  agent.store.Quotations = [sapDoc(6, "2026-10-01", "C1", [{ LineNum: 0 }]), sapDoc(7, "2026-10-02", "C1", [{ LineNum: 0 }, { LineNum: 1 }])];
  agent.store.Orders = [sapDoc(70, "2026-10-05", "C1", [{ LineNum: 0, BaseType: 23, BaseEntry: 7, BaseLine: 1 }])];
  const docs = await quotationDocuments(w.tenantId, id, w.staff);
  expect(docs.quotations.map((q) => [q.quotation.docEntry, q.current, q.chain.map((d) => `${d.entity}:${d.docEntry}`)]))
    .toEqual([[7, true, ["Orders:70"]], [6, false, []]]);
  // The customer reads it only when SAP says the quotation is theirs.
  expect((await quotationDocuments(w.tenantId, id, w.customer("C1"))).quotations.length).toBe(2);
  // Another company's customer costs one read, of the current quotation, before NOT_FOUND.
  const before = agent.calls.length;
  expect(await failure(quotationDocuments(w.tenantId, id, w.customer("C2")))).toBe("NOT_FOUND");
  expect(agent.calls.slice(before).map((c) => `${c.route}:${c.body.key}`)).toEqual(["/entity:7"]);
});

test("documents: a draft has none, and asks SAP nothing", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { cardCode: "C1" });
  const calls = agent.calls.length;
  expect(await quotationDocuments(w.tenantId, id, w.staff)).toEqual({ quotations: [] });
  expect(agent.calls.length).toBe(calls);
});

test("events: the portal reads its external ones of a quotation SAP proved its own; labels per block", async () => {
  const w = await world();
  const [m] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 9, cardCode: "C1" });
  const { configId } = await makeConfiguration(w.tenantId, m!.id, { quotationId: id });
  await addComment(w.tenantId, id, w.staff, "between us", true);
  await addComment(w.tenantId, id, w.staff, "for the client", false);
  await db.insert(quotationEvent).values({
    tenantId: w.tenantId, quotationId: id, kind: "submitted", actorSide: "external",
    payload: { inputs: { [configId]: { entries: {}, batches: [1], tables: {} } } },
  });
  const staff = await timelineEvents(w.tenantId, id, w.staff);
  expect(staff.events.map((e) => e.note ?? e.kind)).toEqual(["between us", "for the client", "submitted"]);
  expect(Object.keys(staff.labels)).toEqual([configId]);
  const client = await timelineEvents(w.tenantId, id, w.customer("C1"), "C1");
  expect(client.events.map((e) => e.note ?? e.kind)).toEqual(["for the client", "submitted"]);
  expect(client.events[1]!.payload).toEqual({}); // the frozen inputs stay home
  expect(await failure(timelineEvents(w.tenantId, id, w.customer("C1")))).toBe("NOT_FOUND"); // posted: proof needed
  expect(await failure(timelineEvents(w.tenantId, id, w.customer("C2"), "C1"))).toBe("NOT_FOUND");
});

test("events: a customer's payloads name no SAP company, carry no block keys nor a mail's error", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 11, cardCode: "C1" });
  const fileId = crypto.randomUUID();
  await db.insert(quotationEvent).values([
    { kind: "moved" as const, payload: { to: "quoted", from: "draft", by: "staff", docEntry: 11, docNum: 1011, value: 240, mode: "created", inputs: {}, company: TEST_COMPANY, blockKeys: { b: "k" } } },
    { kind: "moved" as const, payload: { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 70, docNum: 1070, docDate: "2026-12-01", company: TEST_COMPANY } },
    { kind: "document_sent" as const, payload: { entity: "Orders", docEntry: 70, docNum: 1070, company: TEST_COMPANY, fileId, to: [], error: "mailbox full" } },
  ].map((e) => ({ ...e, tenantId: w.tenantId, quotationId: id, actorSide: "internal" as const, payload: e.payload as never })));
  const client = await timelineEvents(w.tenantId, id, w.customer("C1"), "C1");
  expect(client.events.map((e) => e.payload)).toEqual([
    { to: "quoted", from: "draft", by: "staff", docEntry: 11, docNum: 1011, value: 240, mode: "created" },
    { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 70, docNum: 1070, docDate: "2026-12-01" },
    { entity: "Orders", docEntry: 70, docNum: 1070, fileId, to: [] },
  ]);
  const staff = await timelineEvents(w.tenantId, id, w.staff);
  expect(staff.events.every((e) => (e.payload as { company?: string }).company === TEST_COMPANY)).toBe(true);
});

test("progress: the page's walk answers whether it moved", async () => {
  const w = await world();
  const { id } = await makeQuotation(w.tenantId, { b1DocEntry: 11, cardCode: "C1" });
  agent.store.Quotations = [sapDoc(11, "2026-10-01", "C1", [{ LineNum: 0 }])];
  agent.store.Orders = [sapDoc(110, "2026-10-05", "C1", [{ LineNum: 0, BaseType: 23, BaseEntry: 11, BaseLine: 0 }])];
  expect(await quotationProgress(w.tenantId, id, w.staff)).toEqual({ changed: true });
  expect((await db.select().from(quotation).where(eq(quotation.id, id)))[0]!.step).toBe("ordered");
  expect(await quotationProgress(w.tenantId, id, w.staff)).toEqual({ changed: false });
});
