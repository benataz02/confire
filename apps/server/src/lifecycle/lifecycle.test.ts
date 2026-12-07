import { describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import { db, configuration, quotation, quotationEvent, type FrozenInputs, type QuotationEventKind } from "@confire/db";
import {
  addComment, addFile, adoptPosted, assertWritable, createQuotation, enterFixed, listFieldsOf, move, quotationFileFor,
  revisionDiff, stillWritable, submit, withdraw, type Actor,
} from "./lifecycle.ts";
import { t } from "../platform/i18n/index.ts";
import { makeConfiguration, makeQuotation, makeTenant, TEST_COMPANY } from "../../test/harness.ts";

// The quotation's lifecycle (spec 2026-12-06-quotations-design.md §5.4, §5.7): lifecycle.ts locks, fences,
// checks the pure rules and writes the step, client_private and the timeline in one transaction.

const row = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
const eventsOf = (id: string, kind?: QuotationEventKind) => db.select().from(quotationEvent)
  .where(and(eq(quotationEvent.quotationId, id), kind ? eq(quotationEvent.kind, kind) : undefined))
  .orderBy(asc(quotationEvent.at));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const messageOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { message?: string }) => e.message);
const LIST = listFieldsOf({ CardCode: "C1", CardName: "Acme", SalesPersonCode: -1, DocNum: 410, DocTotal: 99.5, DocCurrency: "EUR" });

const client: Actor = { userId: "u1", side: "external", cardCode: "C1" };
const staff: Actor = { userId: "s1", side: "internal" };
const MODEL = crypto.randomUUID();

async function portalDraft(tenantId: string) {
  return createQuotation(tenantId, client, { draft: { header: { CardCode: "C1" }, lines: [] }, cardCode: "C1" });
}
const submitNow = async (tenantId: string, id: string) =>
  submit(tenantId, id, client, { expectUpdatedAt: (await row(id)).updatedAt });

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
  test("reads a draft header or a SAP row; SAP's -1 is no sales employee", () => {
    expect(LIST).toEqual({ cardCode: "C1", cardName: "Acme", salesPersonCode: null, docNum: 410, docTotal: "99.5", currency: "EUR" });
    expect(listFieldsOf({ SalesPersonCode: 5 })).toEqual({
      cardCode: null, cardName: null, salesPersonCode: 5, docNum: null, docTotal: null, currency: null,
    });
  });
});

describe("the quotation lifecycle", () => {
  test("a portal draft is private until submitted, then staff's", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    const r = await row(id);
    expect(r).toMatchObject({ clientPrivate: true, fromPortal: true, step: "draft", cardCode: "C1", createdBy: "u1" });
    expect(await eventsOf(id, "created")).toHaveLength(1);
    expect((await assertWritable(tenantId, id, client)).step).toBe("draft");
    expect(await codeOf(assertWritable(tenantId, id, staff))).toBe("NOT_FOUND");
    await submit(tenantId, id, client, { expectUpdatedAt: r.updatedAt });
    expect((await row(id)).clientPrivate).toBe(false);
    expect(await assertWritable(tenantId, id, staff)).toEqual({ step: "draft", clientPrivate: false, fromPortal: true });
    // Sent: the customer's to read, staff's to edit.
    expect(await codeOf(assertWritable(tenantId, id, client))).toBe("CONFLICT");
    expect(await codeOf(submitNow(tenantId, id))).toBe("CONFLICT");
  });

  test("a staff draft is staff's from the start and never the portal's", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await createQuotation(tenantId, staff, {
      draft: { header: { CardCode: "C1", SalesPersonCode: 4 }, lines: [] },
    }, "assistant");
    expect(await row(id)).toMatchObject({ clientPrivate: false, fromPortal: false, cardCode: "C1", salesPersonCode: 4 });
    expect((await eventsOf(id, "created"))[0]!.payload).toEqual({ via: "assistant" });
    expect(await codeOf(assertWritable(tenantId, id, client))).toBe("NOT_FOUND");
    expect(await codeOf(addComment(tenantId, id, client, "hi", false))).toBe("NOT_FOUND");
  });

  test("a customer's draft is its seat's company's: never another CardCode", async () => {
    const { tenantId } = await makeTenant();
    const draft = (CardCode?: string) => ({ header: CardCode ? { CardCode } : {}, lines: [] });
    expect(await codeOf(createQuotation(tenantId, client, { draft: draft("C2") }))).toBe("FORBIDDEN");
    expect(await codeOf(createQuotation(tenantId, client, { draft: draft(), cardCode: "C2" }))).toBe("FORBIDDEN");
    expect(await codeOf(createQuotation(tenantId, { ...client, cardCode: undefined }, { draft: draft() }))).toBe("FORBIDDEN");
    const { id } = await createQuotation(tenantId, client, { draft: draft() });
    expect(await row(id)).toMatchObject({ fromPortal: true, clientPrivate: true, cardCode: "C1", draft: draft("C1") });
  });

  test("a write checked before a submit or a withdraw lands nowhere after it", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    const write = (w: { step: string; clientPrivate: boolean }) => db.update(quotation).set({ updatedAt: new Date() })
      .where(and(eq(quotation.id, id), stillWritable(w))).returning({ id: quotation.id });
    const byClient = await assertWritable(tenantId, id, client);
    await submitNow(tenantId, id);
    expect(await write(byClient)).toEqual([]); // sent: its inputs are frozen
    const byStaff = await assertWritable(tenantId, id, staff);
    await withdraw(tenantId, id, client);
    expect(await write(byStaff)).toEqual([]); // private again: not staff's
    expect(await write(await assertWritable(tenantId, id, client))).toEqual([{ id }]);
  });

  test("another company's draft is not found", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    expect(await codeOf(assertWritable(tenantId, id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
    await submitNow(tenantId, id);
    expect(await codeOf(withdraw(tenantId, id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
  });

  test("withdraw only right after the submit", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    await submitNow(tenantId, id);
    await withdraw(tenantId, id, client);
    expect((await row(id)).clientPrivate).toBe(true);
    expect(await codeOf(assertWritable(tenantId, id, staff))).toBe("NOT_FOUND");
    await submitNow(tenantId, id);
    await addComment(tenantId, id, staff, "Looking at it", false);
    expect(await codeOf(withdraw(tenantId, id, client))).toBe("CONFLICT");
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["created", "submitted", "withdrawn", "submitted", "comment"]);
  });

  test("submit refuses a stale page, and freezes every block's inputs", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    const { configId } = await makeConfiguration(tenantId, MODEL, { quotationId: id, entries: { a: 1 }, batches: [10] });
    const { updatedAt } = await row(id);
    const stale = submit(tenantId, id, client, { expectUpdatedAt: new Date(updatedAt.getTime() - 1000) });
    expect(await messageOf(stale)).toBe(t("QUOTATION_CHANGED_WHILE_CHECKING"));
    expect((await row(id)).clientPrivate).toBe(true);
    const prices = { [configId]: [{ batchQty: 10, unitPrice: 2, total: 20, from: false }] };
    await submit(tenantId, id, client, { expectUpdatedAt: updatedAt, prices });
    expect((await eventsOf(id, "submitted"))[0]!.payload).toEqual({
      inputs: { [configId]: { entries: { a: 1 }, batches: [10], tables: { lines: [{ ItemCode: "CFG", Quantity: 1 }] } } }, prices,
    });
  });

  test("the customer answers its own quotation: accepted or declined, final either way", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await makeQuotation(tenantId, { b1DocEntry: 41, fromPortal: true });
    // A posted quotation is the customer's only through the caller's live SAP check.
    expect(await codeOf(move(tenantId, id, "accepted", client))).toBe("NOT_FOUND");
    expect(await codeOf(move(tenantId, id, "accepted", client, { proven: "C2" }))).toBe("NOT_FOUND");
    expect(await codeOf(move(tenantId, id, "draft", client, { proven: "C1" }))).toBe("CONFLICT"); // nothing goes back to draft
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

  test("staff record a portal customer's answer, decline its sent draft, and move nothing else", async () => {
    const { tenantId } = await makeTenant();
    const own = await makeQuotation(tenantId, { b1DocEntry: 43 });
    for (const to of ["ordered", "draft", "accepted", "declined"]) expect(await codeOf(move(tenantId, own.id, to, staff))).toBe("CONFLICT");
    // A posted quotation is never a draft to edit again.
    expect(await codeOf(assertWritable(tenantId, own.id, staff))).toBe("CONFLICT");

    const answered = await makeQuotation(tenantId, { b1DocEntry: 45, fromPortal: true });
    await move(tenantId, answered.id, "accepted", staff);
    expect(await codeOf(move(tenantId, answered.id, "declined", staff))).toBe("CONFLICT");

    const sent = await makeQuotation(tenantId, { fromPortal: true, cardCode: "C1" });
    await move(tenantId, sent.id, "declined", staff, { note: "We don't make these" });
    expect((await row(sent.id)).step).toBe("declined");
    expect(await codeOf(assertWritable(tenantId, sent.id, staff))).toBe("CONFLICT");
  });

  test("enterFixed(quoted) freezes every block's inputs, clears the draft, and diffs each block", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    const a = await makeConfiguration(tenantId, MODEL, { quotationId: id, entries: { len: 1 } });
    const b = await makeConfiguration(tenantId, MODEL, { quotationId: id, entries: { len: 2 } });
    await submitNow(tenantId, id);
    await db.update(configuration).set({ entries: { len: 5 } }).where(eq(configuration.id, a.configId));
    const quotedAt = new Date();
    expect(await enterFixed(tenantId, id, "quoted", { docEntry: 7, docNum: 70, value: 100, company: TEST_COMPANY }, "s1",
      { draft: null, b1DocEntry: 7, b1Company: TEST_COMPANY, quotedAt, ...listFieldsOf({ CardCode: "C1", DocNum: 70, DocTotal: 100 }) })).toBe(true);
    const r = await row(id);
    expect(r).toMatchObject({ draft: null, step: "quoted", b1DocEntry: 7, docNum: 70, docTotal: "100.0000", sapStepAt: null });
    const [moved] = await eventsOf(id, "moved");
    expect(Object.keys((moved!.payload as FrozenInputs).inputs!).sort()).toEqual([a.configId, b.configId].sort());
    expect(moved!.payload).toMatchObject({ to: "quoted", from: "draft", by: "staff", docEntry: 7 });
    const revised = await eventsOf(id, "revised");
    expect(revised.map((e) => [e.configurationId, e.payload])).toEqual([[a.configId, { entries: { len: [1, 5] }, tables: {} }]]);
    // The client cannot edit a posted quotation, nor see it without the SAP check.
    expect(await codeOf(assertWritable(tenantId, id, client))).toBe("NOT_FOUND");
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
    expect(await row(a)).toMatchObject({ step: "quoted", b1Company: "SBO_A", b1DocEntry: 41, cardCode: "C1", docNum: 410, draft: null });
    // Another company's DocEntry 41 is another quotation.
    expect(await adoptPosted(tenantId, "SBO_B", 41, LIST, "s1")).not.toBe(a);
  });

  test("files: staff's internal ones never reach the portal; the portal sees its own", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await portalDraft(tenantId);
    await submitNow(tenantId, id);
    const note = await addFile(tenantId, id, staff, { name: "cost.xlsx", mime: "text/plain", data: Buffer.from("x") }, true);
    const shared = await addFile(tenantId, id, staff, { name: "drawing.pdf", mime: "application/pdf", data: Buffer.from("y") }, false);
    expect(await codeOf(quotationFileFor(tenantId, note.id, client))).toBe("NOT_FOUND");
    expect((await quotationFileFor(tenantId, shared.id, client)).name).toBe("drawing.pdf");
    expect((await quotationFileFor(tenantId, note.id, staff)).name).toBe("cost.xlsx");
    expect(await codeOf(quotationFileFor(tenantId, shared.id, { ...client, cardCode: "C2" }))).toBe("NOT_FOUND");
  });
});
