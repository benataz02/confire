import { describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import { db, configuration, quotation, quotationEvent, request, type FrozenInputs, type QuotationEventKind } from "@confire/db";
import {
  addComment, addFile, adoptPosted, assertRequestWritable, createRequest, decline, enterFixed, listFieldsOf, lockRequest, move,
  quotationFileFor, revisionDiff, submit, withdraw, type Actor,
} from "./lifecycle.ts";
import { t } from "../platform/i18n/index.ts";
import { makeConfiguration, makeQuotation, makeRequest, makeTenant, TEST_COMPANY } from "../../test/harness.ts";

// The quotation's lifecycle (spec 2026-12-06-quotations-design.md §5.4, §5.7) and the request's (spec
// 2026-12-08-requests-design.md): lifecycle.ts locks, fences, checks the pure rules and writes the step or status
// and the timeline in one transaction.

const row = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
const req = async (id: string) => (await db.select().from(request).where(eq(request.id, id)))[0];
const eventsOf = (id: string, kind?: QuotationEventKind) => db.select().from(quotationEvent)
  .where(and(eq(quotationEvent.quotationId, id), kind ? eq(quotationEvent.kind, kind) : undefined))
  .orderBy(asc(quotationEvent.at));
const requestEvents = (id: string, kind?: QuotationEventKind) => db.select().from(quotationEvent)
  .where(and(eq(quotationEvent.requestId, id), kind ? eq(quotationEvent.kind, kind) : undefined))
  .orderBy(asc(quotationEvent.at));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const messageOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { message?: string }) => e.message);
const LIST = listFieldsOf({ CardCode: "C1", CardName: "Acme", SalesPersonCode: -1, DocNum: 410, DocTotal: 99.5, DocCurrency: "EUR" });

const client: Actor = { userId: "u1", side: "external", cardCode: "C1" };
const staff: Actor = { userId: "s1", side: "internal" };
const MODEL = crypto.randomUUID();

const newRequest = (tenantId: string) => createRequest(tenantId, client, { CardCode: "C1" });
const submitNow = async (tenantId: string, id: string) =>
  submit(tenantId, id, client, { expectUpdatedAt: (await req(id))!.updatedAt });

describe("revisionDiff", () => {
  test("names what changed, row counts for tables, nothing when nothing did", () => {
    const base = { entries: { a: 1, b: "x" }, batches: [10], tables: { t: [{ q: 1 }] } };
    expect(revisionDiff(base, { ...base, entries: { b: "x", a: 1 } })).toBeNull(); // key order is not a change
    expect(revisionDiff(base, { entries: { a: 2 }, batches: [10, 20], tables: { t: [{ q: 1 }, { q: 2 }] } })).toEqual({
      entries: { a: [1, 2], b: ["x", undefined] }, batches: [[10], [10, 20]], tables: { t: [1, 2] },
    });
  });
});

describe("listFieldsOf", () => {
  test("reads a request's header or a SAP row; SAP's -1 is no sales employee", () => {
    expect(LIST).toEqual({ cardCode: "C1", cardName: "Acme", salesPersonCode: null, docNum: 410, docTotal: "99.5", currency: "EUR" });
    expect(listFieldsOf({ SalesPersonCode: 5 })).toEqual({
      cardCode: null, cardName: null, salesPersonCode: 5, docNum: null, docTotal: null, currency: null,
    });
  });
});

describe("the request", () => {
  test("a request is private until submitted, then staff's: its configurations theirs, never its header", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    expect(await req(id)).toMatchObject({ status: "private", cardCode: "C1", createdBy: "u1" });
    expect(await requestEvents(id, "created")).toHaveLength(1);
    expect((await assertRequestWritable(tenantId, id, client)).status).toBe("private");
    expect(await codeOf(assertRequestWritable(tenantId, id, staff))).toBe("NOT_FOUND");
    await submitNow(tenantId, id);
    expect((await req(id))!.status).toBe("submitted");
    expect((await assertRequestWritable(tenantId, id, staff)).status).toBe("submitted");
    // Sent: the customer's to read.
    expect(await codeOf(assertRequestWritable(tenantId, id, client))).toBe("CONFLICT");
    expect(await codeOf(submitNow(tenantId, id))).toBe("CONFLICT");
  });

  test("a customer's request is its seat's company's: never another CardCode, never staff's", async () => {
    const { tenantId } = await makeTenant();
    expect(await codeOf(createRequest(tenantId, staff, {}))).toBe("FORBIDDEN");
    expect(await codeOf(createRequest(tenantId, { ...client, cardCode: undefined }, {}))).toBe("FORBIDDEN");
    const { id } = await createRequest(tenantId, client, { CardCode: "C2" });
    expect(await req(id)).toMatchObject({ cardCode: "C1", header: { CardCode: "C1" } });
  });

  test("a write checked before a submit or a withdraw lands nowhere after it", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const lock = (status: "private" | "submitted") => codeOf(db.transaction((tx) => lockRequest(tx, tenantId, id, status)));
    const byClient = await assertRequestWritable(tenantId, id, client);
    await submitNow(tenantId, id);
    expect(await lock(byClient.status)).toBe("CONFLICT"); // sent: its inputs are frozen
    const byStaff = await assertRequestWritable(tenantId, id, staff);
    await withdraw(tenantId, id, client);
    expect(await lock(byStaff.status)).toBe("CONFLICT"); // private again: not staff's
    expect(await lock((await assertRequestWritable(tenantId, id, client)).status)).toBe("OK");
  });

  test("another company's request is not found", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    expect(await codeOf(assertRequestWritable(tenantId, id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
    await submitNow(tenantId, id);
    expect(await codeOf(withdraw(tenantId, id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
  });

  test("withdraw only right after the submit", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    await submitNow(tenantId, id);
    await withdraw(tenantId, id, client);
    expect((await req(id))!.status).toBe("private");
    expect(await codeOf(assertRequestWritable(tenantId, id, staff))).toBe("NOT_FOUND");
    await submitNow(tenantId, id);
    await addComment(tenantId, { requestId: id }, staff, "Looking at it", false);
    expect(await codeOf(withdraw(tenantId, id, client))).toBe("CONFLICT");
    expect((await requestEvents(id)).map((e) => e.kind)).toEqual(["created", "submitted", "withdrawn", "submitted", "comment"]);
  });

  test("submit refuses a stale page, and freezes every block's inputs", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const { configId } = await makeConfiguration(tenantId, MODEL, { requestId: id, entries: { a: 1 }, batches: [10] });
    const { updatedAt } = (await req(id))!;
    const stale = submit(tenantId, id, client, { expectUpdatedAt: new Date(updatedAt.getTime() - 1000) });
    expect(await messageOf(stale)).toBe(t("QUOTATION_CHANGED_WHILE_CHECKING"));
    expect((await req(id))!.status).toBe("private");
    const prices = { [configId]: [{ batchQty: 10, unitPrice: 2, total: 20, from: false }] };
    await submit(tenantId, id, client, { expectUpdatedAt: updatedAt, prices });
    expect((await requestEvents(id, "submitted"))[0]!.payload).toEqual({
      inputs: { [configId]: { entries: { a: 1 }, batches: [10], tables: { lines: [{ ItemCode: "CFG", Quantity: 1 }] } } }, prices,
    });
  });

  test("staff decline a sent request, once; never a private one", async () => {
    const { tenantId } = await makeTenant();
    const mine = await makeRequest(tenantId, { cardCode: "C1", status: "private" });
    expect(await codeOf(decline(tenantId, mine.id, staff))).toBe("NOT_FOUND");
    const sent = await makeRequest(tenantId, { cardCode: "C1" });
    expect(await codeOf(decline(tenantId, sent.id, client))).toBe("CONFLICT");
    await decline(tenantId, sent.id, staff, "We don't make these");
    expect((await req(sent.id))!.status).toBe("declined");
    const [moved] = await requestEvents(sent.id, "moved");
    expect([moved!.payload, moved!.note]).toEqual([{ to: "declined", from: "submitted", by: "staff" }, "We don't make these"]);
    expect(await codeOf(decline(tenantId, sent.id, staff))).toBe("CONFLICT");
  });

  test("posting takes a sent request over: its history, files and blocks become the quotation's, each block diffed", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const a = await makeConfiguration(tenantId, MODEL, { requestId: id, entries: { len: 1 } });
    const b = await makeConfiguration(tenantId, MODEL, { requestId: id, entries: { len: 2 } });
    const file = await addFile(tenantId, { requestId: id }, client, { name: "plan.pdf", mime: "application/pdf", data: Buffer.from("p") }, false);
    expect(await codeOf(adoptPosted(tenantId, TEST_COMPANY, 7, LIST, "s1", { requestId: id }))).toBe("CONFLICT"); // still private
    await submitNow(tenantId, id);
    await db.update(configuration).set({ entries: { len: 5 } }).where(eq(configuration.id, a.configId));
    const inputs = Object.fromEntries((await db.select().from(configuration).where(eq(configuration.requestId, id)))
      .map((c) => [c.id, { entries: c.entries, batches: c.batches, tables: c.tables }]));
    const q = await adoptPosted(tenantId, TEST_COMPANY, 7, LIST, "s1", { quoted: { docNum: 410, value: 100, inputs }, requestId: id });
    expect(await req(id)).toBeUndefined();
    expect(await row(q)).toMatchObject({ step: "quoted", fromPortal: true, createdBy: "u1", b1DocEntry: 7, cardCode: "C1" });
    expect((await eventsOf(q)).map((e) => e.kind)).toEqual(["created", "file", "submitted", "revised", "moved"]);
    const [moved] = await eventsOf(q, "moved");
    expect(moved!.payload).toMatchObject({ to: "quoted", from: "request", by: "staff", docEntry: 7 });
    expect((await eventsOf(q, "revised")).map((e) => [e.configurationId, e.payload])).toEqual([[a.configId, { entries: { len: [1, 5] }, tables: {} }]]);
    expect((await db.select().from(configuration).where(eq(configuration.quotationId, q))).map((c) => c.id).sort()).toEqual([a.configId, b.configId].sort());
    // The customer's file follows, still the customer's to read once SAP proves the quotation is its own.
    expect((await quotationFileFor(tenantId, file.id, client, "C1")).name).toBe("plan.pdf");
  });

  test("files: staff's internal ones never reach the portal; the portal sees its own", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    await submitNow(tenantId, id);
    const on = { requestId: id };
    const note = await addFile(tenantId, on, staff, { name: "cost.xlsx", mime: "text/plain", data: Buffer.from("x") }, true);
    const shared = await addFile(tenantId, on, staff, { name: "drawing.pdf", mime: "application/pdf", data: Buffer.from("y") }, false);
    expect(await codeOf(quotationFileFor(tenantId, note.id, client))).toBe("NOT_FOUND");
    expect((await quotationFileFor(tenantId, shared.id, client)).name).toBe("drawing.pdf");
    expect((await quotationFileFor(tenantId, note.id, staff)).name).toBe("cost.xlsx");
    expect(await codeOf(quotationFileFor(tenantId, shared.id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
  });
});

describe("the quotation lifecycle", () => {
  test("the customer answers its own quotation: accepted or declined, final either way", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await makeQuotation(tenantId, { b1DocEntry: 41, fromPortal: true });
    // A posted quotation is the customer's only through the caller's live SAP check.
    expect(await codeOf(move(tenantId, id, "accepted", client))).toBe("NOT_FOUND");
    expect(await codeOf(move(tenantId, id, "accepted", client, { proven: "C2" }))).toBe("NOT_FOUND");
    expect(await codeOf(move(tenantId, id, "quoted", client, { proven: "C1" }))).toBe("CONFLICT"); // quoted is SAP's
    await move(tenantId, id, "accepted", client, { proven: "C1" });
    expect((await row(id)).step).toBe("accepted");
    expect(await messageOf(move(tenantId, id, "declined", client, { proven: "C1" }))).toBe(t("QUOTE_ALREADY_ANSWERED"));

    const other = await makeQuotation(tenantId, { b1DocEntry: 42, fromPortal: true });
    await move(tenantId, other.id, "declined", client, { proven: "C1", note: "Too dear" });
    const [moved] = await eventsOf(other.id, "moved");
    expect(moved!.payload).toEqual({ to: "declined", from: "quoted", by: "client" });
    expect(moved!.note).toBe("Too dear");

    // A quotation staff made is answered by its documents alone.
    const staffs = await makeQuotation(tenantId, { b1DocEntry: 44 });
    expect(await codeOf(move(tenantId, staffs.id, "accepted", client, { proven: "C1" }))).toBe("CONFLICT");
  });

  test("staff record a portal customer's answer, and move nothing else", async () => {
    const { tenantId } = await makeTenant();
    const own = await makeQuotation(tenantId, { b1DocEntry: 43 });
    for (const to of ["ordered", "draft", "accepted", "declined"]) expect(await codeOf(move(tenantId, own.id, to, staff))).toBe("CONFLICT");

    const answered = await makeQuotation(tenantId, { b1DocEntry: 45, fromPortal: true });
    await move(tenantId, answered.id, "accepted", staff);
    expect(await codeOf(move(tenantId, answered.id, "declined", staff))).toBe("CONFLICT");
  });

  test("enterFixed: forward only, sapStepAt from the document, a reclamation drops back keeping the later date", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await makeQuotation(tenantId, { b1DocEntry: 44 });
    const doc = (entity: string, docDate: string) => ({ entity, docEntry: 1, docNum: 1, docDate, company: TEST_COMPANY });
    expect(await enterFixed(tenantId, id, "delivered", doc("DeliveryNotes", "2026-11-02"), null)).toBe(true);
    expect(await enterFixed(tenantId, id, "ordered", doc("Orders", "2026-11-01"), null)).toBe(false);
    // Beas is off in this workspace: its steps are not active.
    expect(await enterFixed(tenantId, id, "reclamation", doc("Reclamation", "2026-11-05"), null)).toBe(false);
    expect(await row(id)).toMatchObject({ step: "delivered", sapStepAt: "2026-11-02" });
    expect((await eventsOf(id, "moved"))[0]!.payload).toMatchObject({ to: "delivered", from: "quoted", by: "sap" });
  });

  test("adoptPosted is one side per SAP quotation", async () => {
    const { tenantId } = await makeTenant();
    const [a, b] = await Promise.all([adoptPosted(tenantId, "SBO_A", 41, LIST, null), adoptPosted(tenantId, "SBO_A", 41, LIST, null)]);
    expect(a).toBe(b);
    expect(await eventsOf(a, "created")).toHaveLength(1);
    expect(await row(a)).toMatchObject({ step: "quoted", b1Company: "SBO_A", b1DocEntry: 41, cardCode: "C1", docNum: 410 });
    // Another company's DocEntry 41 is another quotation.
    expect(await adoptPosted(tenantId, "SBO_B", 41, LIST, "s1")).not.toBe(a);
  });
});
