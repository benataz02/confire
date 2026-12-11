import { describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import { db, configuration, quotationEvent, request, type QuotationEventKind } from "@confire/db";
import {
  addComment, addFile, answer, assertRequestWritable, createRequest, decline, enterFixed, lockRequest, markPosted,
  quotationFileFor, revisionDiff, submit, withdraw, type Actor,
} from "./lifecycle.ts";
import { t } from "../platform/i18n/index.ts";
import { makeConfiguration, makeRequest, makeTenant, TEST_COMPANY } from "../../test/harness.ts";

// The request's lifecycle (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md §4.2):
// lifecycle.ts locks, fences, checks the pure rules and writes the status and the timeline in one transaction.

const req = async (id: string) => (await db.select().from(request).where(eq(request.id, id)))[0];
const requestEvents = (id: string, kind?: QuotationEventKind) => db.select().from(quotationEvent)
  .where(and(eq(quotationEvent.requestId, id), kind ? eq(quotationEvent.kind, kind) : undefined))
  .orderBy(asc(quotationEvent.at));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const messageOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { message?: string }) => e.message);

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

describe("the request", () => {
  test("a request is a draft until submitted, then staff's: its configurations theirs, never its header", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    expect(await req(id)).toMatchObject({ status: "draft", cardCode: "C1", createdBy: "u1" });
    expect(await requestEvents(id, "created")).toHaveLength(1);
    expect((await assertRequestWritable(tenantId, id, client)).status).toBe("draft");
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
    const lock = (status: "draft" | "submitted") => codeOf(db.transaction((tx) => lockRequest(tx, tenantId, id, status)));
    const byClient = await assertRequestWritable(tenantId, id, client);
    await submitNow(tenantId, id);
    expect(await lock(byClient.status)).toBe("CONFLICT"); // sent: its inputs are frozen
    const byStaff = await assertRequestWritable(tenantId, id, staff);
    await withdraw(tenantId, id, client);
    expect(await lock(byStaff.status)).toBe("CONFLICT"); // a draft again: not staff's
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
    expect((await req(id))!.status).toBe("draft");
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
    expect((await req(id))!.status).toBe("draft");
    const prices = { [configId]: [{ batchQty: 10, unitPrice: 2, total: 20, from: false }] };
    await submit(tenantId, id, client, { expectUpdatedAt: updatedAt, prices });
    expect((await requestEvents(id, "submitted"))[0]!.payload).toEqual({
      inputs: { [configId]: { entries: { a: 1 }, batches: [10], tables: { lines: [{ ItemCode: "CFG", Quantity: 1 }] } } }, prices,
    });
  });

  test("staff decline a sent request, once; never a draft", async () => {
    const { tenantId } = await makeTenant();
    const mine = await makeRequest(tenantId, { cardCode: "C1", status: "draft" });
    expect(await codeOf(decline(tenantId, mine.id, staff))).toBe("NOT_FOUND");
    const sent = await makeRequest(tenantId, { cardCode: "C1" });
    expect(await codeOf(decline(tenantId, sent.id, client))).toBe("CONFLICT");
    await decline(tenantId, sent.id, staff, "We don't make these");
    expect((await req(sent.id))!.status).toBe("declined");
    const [moved] = await requestEvents(sent.id, "moved");
    expect([moved!.payload, moved!.note]).toEqual([{ to: "declined", from: "submitted", by: "staff" }, "We don't make these"]);
    expect(await codeOf(decline(tenantId, sent.id, staff))).toBe("CONFLICT");
  });

  test("posting moves a submitted request to quoted and keeps it, its events and files", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const a = await makeConfiguration(tenantId, MODEL, { requestId: id, entries: { len: 1 } });
    const file = await addFile(tenantId, { requestId: id }, client, { name: "plan.pdf", mime: "application/pdf", data: Buffer.from("p") }, false);
    const posted = (inputs: Record<string, never> | Record<string, unknown>) =>
      ({ company: TEST_COMPANY, docEntry: 7, docNum: 410, value: 100, inputs: inputs as never, salesPersonCode: 3 });
    expect(await codeOf(db.transaction((tx) => markPosted(tx, tenantId, id, posted({}), "s1")))).toBe("CONFLICT"); // still a draft
    await submitNow(tenantId, id);
    await db.update(configuration).set({ entries: { len: 5 } }).where(eq(configuration.id, a.configId));
    const inputs = Object.fromEntries((await db.select().from(configuration).where(eq(configuration.requestId, id)))
      .map((c) => [c.id, { entries: c.entries, batches: c.batches, tables: c.tables }]));
    await db.transaction((tx) => markPosted(tx, tenantId, id, posted(inputs), "s1"));
    expect(await req(id)).toMatchObject({ status: "quoted", b1DocEntry: 7, b1Company: TEST_COMPANY, salesPersonCode: 3, createdBy: "u1" });
    expect((await req(id))!.quotedAt).not.toBeNull();
    expect((await requestEvents(id)).map((e) => e.kind)).toEqual(["created", "file", "submitted", "revised", "moved"]);
    const [moved] = await requestEvents(id, "moved");
    expect(moved!.payload).toMatchObject({ to: "quoted", from: "submitted", by: "staff", docEntry: 7, company: TEST_COMPANY });
    expect((await requestEvents(id, "revised")).map((e) => [e.configurationId, e.payload])).toEqual([[a.configId, { entries: { len: [1, 5] }, tables: {} }]]);
    // The customer's file stays the customer's to read.
    expect((await quotationFileFor(tenantId, file.id, client)).name).toBe("plan.pdf");
    // Quoted: frozen as sent, and posted once.
    expect(await codeOf(assertRequestWritable(tenantId, id, staff))).toBe("CONFLICT");
    expect(await messageOf(db.transaction((tx) => markPosted(tx, tenantId, id, posted(inputs), "s1")))).toBe(t("REQUEST_POSTED"));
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

describe("after posting", () => {
  const doc = (entity: string, docDate: string) => ({ entity, docEntry: 1, docNum: 1, docDate, company: TEST_COMPANY });

  test("the customer answers a quoted request once", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await makeRequest(tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 41 });
    expect(await codeOf(answer(tenantId, id, "accepted", { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
    await answer(tenantId, id, "accepted", client);
    expect((await req(id))!.status).toBe("accepted");
    // A second answer from a stale page: accepting is final.
    expect(await messageOf(answer(tenantId, id, "declined", staff))).toBe(t("QUOTE_ALREADY_ANSWERED"));
    expect(await messageOf(answer(tenantId, id, "declined", client))).toBe(t("QUOTE_ALREADY_ANSWERED"));

    const other = await makeRequest(tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 42 });
    await answer(tenantId, other.id, "declined", staff, "Too dear");
    const [moved] = await requestEvents(other.id, "moved");
    expect([moved!.payload, moved!.note]).toEqual([{ to: "declined", from: "quoted", by: "staff" }, "Too dear"]);

    // Not quoted yet: nothing to answer.
    const sent = await makeRequest(tenantId, { cardCode: "C1" });
    expect(await codeOf(answer(tenantId, sent.id, "accepted", client))).toBe("CONFLICT");
  });

  test("a document moves a posted request forward only", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await makeRequest(tenantId, { cardCode: "C1", status: "accepted", b1DocEntry: 44 });
    expect(await enterFixed(tenantId, id, "ordered", doc("Orders", "2026-11-01"), null)).toBe(true);
    expect(await req(id)).toMatchObject({ status: "ordered", sapStatusAt: "2026-11-01" });
    expect(await enterFixed(tenantId, id, "ordered", doc("Orders", "2026-11-01"), null)).toBe(false);
    expect(await enterFixed(tenantId, id, "delivered", doc("DeliveryNotes", "2026-11-02"), null)).toBe(true);
    // Beas is off in this workspace: its steps are not active.
    expect(await enterFixed(tenantId, id, "reclamation", doc("Reclamation", "2026-11-05"), null)).toBe(false);
    expect(await req(id)).toMatchObject({ status: "delivered", sapStatusAt: "2026-11-02" });
    expect((await requestEvents(id, "moved")).map((e) => e.payload)).toEqual([
      expect.objectContaining({ to: "ordered", from: "accepted", by: "sap", entity: "Orders" }),
      expect.objectContaining({ to: "delivered", from: "ordered", by: "sap" }),
    ]);
    // Never before posting.
    const sent = await makeRequest(tenantId, { cardCode: "C1" });
    expect(await enterFixed(tenantId, sent.id, "ordered", doc("Orders", "2026-11-01"), null)).toBe(false);
  });
});
