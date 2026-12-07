import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configuration, portalCompany, quotation } from "@confire/db";
import { addBlock, createDraft, deleteDraft, duplicateBlock, duplicateQuotation, patchDraft, removeBlock } from "./drafts.ts";
import { submit, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { SALES_PERSON_KEY, setUserState } from "../views/ui-views.ts";
import { makeQuotation, makeTenant, makeUser, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A quotation's draft and its blocks (spec 2026-12-06-quotations-design.md §5.1, §5.2, §5.5): Postgres only,
// so a down SAP agent never stops drafting (§2).

const quotationRow = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
const blocksOf = (id: string) => db.select().from(configuration).where(eq(configuration.quotationId, id));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const testModel = async (tenantId: string, portal = false) =>
  (await db.insert(configModel).values({ tenantId, name: "Cable", definition: TEST_MODEL, portal }).returning({ id: configModel.id }))[0]!.id;
const staffOf = async (tenantId: string): Promise<Actor> => ({ userId: (await makeUser("member", tenantId)).userId, side: "internal" });
const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
const ITEM = { kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 } as const;
const today = () => new Date().toISOString().slice(0, 10);

afterAll(() => notificationsSettled());

describe("drafts", () => {
  test("SAP down: a draft is made, edited and given a block", async () => {
    const { tenantId } = await makeTenant(); // no agent connected
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff);
    const { configId } = await addBlock(tenantId, id, staff, { modelId: await testModel(tenantId), name: "Fagor" });
    const { updatedAt } = await quotationRow(id);
    const r = await patchDraft(tenantId, id, staff, { lines: [ITEM, { kind: "block", configId }], expectUpdatedAt: updatedAt });
    const after = await quotationRow(id);
    expect(after.draft!.lines.map((l) => l.kind)).toEqual(["item", "block"]);
    expect(after.updatedAt.getTime()).toBe(r.updatedAt.getTime());
    expect(after.updatedAt > updatedAt).toBe(true);
    expect((await blocksOf(id)).map((b) => [b.name, b.batches])).toEqual([["Fagor", TEST_MODEL.batchDefaults]]);
  });

  test("a new draft is dated today, valid 30 days, with the creator's sales employee", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    await setUserState(tenantId, staff.userId, SALES_PERSON_KEY, { code: 7 });
    const { id } = await createDraft(tenantId, staff);
    const r = await quotationRow(id);
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(r.draft!.header).toEqual({ DocDate: today(), DocDueDate: due, SalesPersonCode: 7 });
    expect([r.salesPersonCode, r.fromPortal, r.clientPrivate, r.step]).toEqual([7, false, false, "draft"]);
  });

  test("a portal draft is the seat's company's, with the customer's sales employee from SAP; SAP down leaves it unset", async () => {
    const { tenantId } = await makeTenant();
    await db.insert(portalCompany).values({ tenantId, cardCode: "C1", cardName: "Acme", cardType: "cCustomer" });
    const agent = startMockAgent({ BusinessPartners: [{ CardCode: "C1", CardName: "Acme SAP", SalesPersonCode: 4 }] });
    await connectTenant(tenantId, agent);
    const { id } = await createDraft(tenantId, client);
    expect(await quotationRow(id)).toMatchObject({
      fromPortal: true, clientPrivate: true, cardCode: "C1", cardName: "Acme", salesPersonCode: 4,
    });
    agent.stop();
    const down = await quotationRow((await createDraft(tenantId, client)).id);
    expect([down.cardCode, down.cardName, down.salesPersonCode]).toEqual(["C1", "Acme", null]);
    expect(await codeOf(createDraft(tenantId, client, { cardCode: "C2" }))).toBe("FORBIDDEN");
  });

  test("a hung agent costs New quotation a few seconds, never the agent's whole timeout", async () => {
    const { tenantId } = await makeTenant();
    await db.insert(portalCompany).values({ tenantId, cardCode: "C1", cardName: "Acme", cardType: "cCustomer" });
    // Answers nothing, ever: a tunnel up with the agent behind it stuck.
    const hung = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
    await connectTenant(tenantId, { url: hung.url.origin, company: { db: "SBODEMO" } } as MockAgent);
    const started = Date.now();
    const r = await quotationRow((await createDraft(tenantId, client)).id);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect([r.cardName, r.salesPersonCode]).toEqual(["Acme", null]);
    hung.stop(true);
  }, 15_000);

  test("a patch cannot drop or invent a block", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const modelId = await testModel(tenantId);
    const { id } = await createDraft(tenantId, staff);
    const { configId } = await addBlock(tenantId, id, staff, { modelId, name: "A" });
    const other = await createDraft(tenantId, staff);
    const { configId: foreign } = await addBlock(tenantId, other.id, staff, { modelId, name: "B" });
    const at = (await quotationRow(id)).updatedAt;
    expect(await codeOf(patchDraft(tenantId, id, staff, { lines: [ITEM], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    expect(await codeOf(patchDraft(tenantId, id, staff, {
      lines: [{ kind: "block", configId }, { kind: "block", configId: foreign }], expectUpdatedAt: at,
    }))).toBe("BAD_REQUEST");
    expect(await codeOf(patchDraft(tenantId, id, staff, {
      lines: [{ kind: "block", configId }, { kind: "block", configId }], expectUpdatedAt: at,
    }))).toBe("BAD_REQUEST");
    expect((await quotationRow(id)).draft!.lines).toEqual([{ kind: "block", configId }]);
  });

  test("a portal patch cannot change the customer nor set a price", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await createDraft(tenantId, client);
    const at = (await quotationRow(id)).updatedAt;
    expect(await codeOf(patchDraft(tenantId, id, client, { header: { CardCode: "C2" }, expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    expect(await codeOf(patchDraft(tenantId, id, client, { lines: [{ ...ITEM, UnitPrice: 1 }], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    await patchDraft(tenantId, id, client, { header: { NumAtCard: "PO-8812" }, lines: [ITEM], expectUpdatedAt: at });
    expect((await quotationRow(id)).draft).toMatchObject({ header: { CardCode: "C1", NumAtCard: "PO-8812" }, lines: [ITEM] });
  });

  test("staff's header patch rewrites the list fields; a portal quotation's customer stays the client's", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff);
    await patchDraft(tenantId, id, staff, {
      header: { CardCode: "C9", CardName: "Nine", SalesPersonCode: 3, DocCurrency: "EUR" }, expectUpdatedAt: (await quotationRow(id)).updatedAt,
    });
    expect(await quotationRow(id)).toMatchObject({ cardCode: "C9", cardName: "Nine", salesPersonCode: 3, currency: "EUR" });
    // A new customer without its name drops the old one's.
    await patchDraft(tenantId, id, staff, { header: { CardCode: "C8" }, expectUpdatedAt: (await quotationRow(id)).updatedAt });
    expect(await quotationRow(id)).toMatchObject({ cardCode: "C8", cardName: null });

    const portal = await createDraft(tenantId, client);
    await submit(tenantId, portal.id, client, { expectUpdatedAt: (await quotationRow(portal.id)).updatedAt });
    const at = (await quotationRow(portal.id)).updatedAt;
    expect(await codeOf(patchDraft(tenantId, portal.id, staff, { header: { CardCode: "C2" }, expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    await patchDraft(tenantId, portal.id, staff, { header: { CardCode: "C1", SalesPersonCode: 5 }, expectUpdatedAt: at });
    expect(await quotationRow(portal.id)).toMatchObject({ cardCode: "C1", salesPersonCode: 5 });
  });

  test("a staff draft's customer, dates and sales employee are cleared by null; a portal draft's customer stays", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff, { cardCode: "C9", cardName: "Nine" });
    await patchDraft(tenantId, id, staff, {
      header: { CardCode: null, DocDueDate: null, SalesPersonCode: null }, expectUpdatedAt: (await quotationRow(id)).updatedAt,
    });
    const row = await quotationRow(id);
    expect(row).toMatchObject({ cardCode: null, cardName: null, salesPersonCode: null });
    expect(row.draft!.header).not.toContainKeys(["CardCode", "CardName", "DocDueDate", "SalesPersonCode"]);
    expect(row.draft!.header.DocDate).toBe(today());

    const portal = await createDraft(tenantId, client);
    await submit(tenantId, portal.id, client, { expectUpdatedAt: (await quotationRow(portal.id)).updatedAt });
    expect(await codeOf(patchDraft(tenantId, portal.id, staff, { header: { CardCode: null }, expectUpdatedAt: (await quotationRow(portal.id)).updatedAt })))
      .toBe("BAD_REQUEST");
    // A customer clears nothing: its header edit is NumAtCard and Comments only.
    const own = await createDraft(tenantId, client);
    expect(await codeOf(patchDraft(tenantId, own.id, client, { header: { DocDate: null }, expectUpdatedAt: (await quotationRow(own.id)).updatedAt })))
      .toBe("BAD_REQUEST");
  });

  test("a stale patch is a conflict", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff);
    const at = (await quotationRow(id)).updatedAt;
    await patchDraft(tenantId, id, staff, { header: { Comments: "one" }, expectUpdatedAt: at });
    expect(await codeOf(patchDraft(tenantId, id, staff, { header: { Comments: "two" }, expectUpdatedAt: at }))).toBe("CONFLICT");
    expect((await quotationRow(id)).draft!.header.Comments).toBe("one");
  });

  test("whose turn it is: staff never touch a private draft, the customer nothing once submitted", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const modelId = await testModel(tenantId, true);
    const { id } = await createDraft(tenantId, client);
    expect(await codeOf(addBlock(tenantId, id, staff, { modelId, name: "X" }))).toBe("NOT_FOUND");
    await addBlock(tenantId, id, client, { modelId, name: "X" });
    await submit(tenantId, id, client, { expectUpdatedAt: (await quotationRow(id)).updatedAt });
    expect(await codeOf(addBlock(tenantId, id, client, { modelId, name: "Y" }))).toBe("CONFLICT");
    expect(await codeOf(deleteDraft(tenantId, id, client))).toBe("CONFLICT");
  });

  test("a customer adds only a published model", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await createDraft(tenantId, client);
    expect(await codeOf(addBlock(tenantId, id, client, { modelId: await testModel(tenantId), name: "X" }))).toBe("NOT_FOUND");
  });

  test("block writes answer the quotation's new updated_at: the next patch needs no re-read", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff);
    const a = await addBlock(tenantId, id, staff, { modelId: await testModel(tenantId), name: "A" });
    const d = await duplicateBlock(tenantId, id, staff, a.configId);
    expect(d.updatedAt > a.updatedAt).toBe(true);
    const r = await removeBlock(tenantId, id, staff, d.configId);
    expect(r.updatedAt.getTime()).toBe((await quotationRow(id)).updatedAt.getTime());
    await patchDraft(tenantId, id, staff, { header: { Comments: "ok" }, expectUpdatedAt: r.updatedAt });
  });

  test("a block is duplicated beside itself and removed with its line", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, staff);
    const { configId } = await addBlock(tenantId, id, staff, { modelId: await testModel(tenantId), name: "Fagor" });
    await patchDraft(tenantId, id, staff, { lines: [{ kind: "block", configId }, ITEM], expectUpdatedAt: (await quotationRow(id)).updatedAt });
    await db.update(configuration).set({ entries: { material: "alu" }, quotedValue: "10" }).where(eq(configuration.id, configId));
    const { configId: copy } = await duplicateBlock(tenantId, id, staff, configId);
    expect((await quotationRow(id)).draft!.lines).toEqual([{ kind: "block", configId }, { kind: "block", configId: copy }, ITEM]);
    const c = (await blocksOf(id)).find((b) => b.id === copy)!;
    expect([c.name, c.entries, c.quotedValue]).toEqual(["Fagor (copy)", { material: "alu" }, null]);

    const before = (await quotationRow(id)).updatedAt;
    await removeBlock(tenantId, id, staff, configId);
    const after = await quotationRow(id);
    expect(after.draft!.lines).toEqual([{ kind: "block", configId: copy }, ITEM]);
    expect(after.updatedAt > before).toBe(true);
    expect((await blocksOf(id)).map((b) => b.id)).toEqual([copy]);
    expect(await codeOf(removeBlock(tenantId, id, staff, configId))).toBe("NOT_FOUND");
  });

  test("a posted quotation is not deleted; a draft goes with its blocks", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const posted = await makeQuotation(tenantId, { b1DocEntry: 7, step: "draft" });
    expect(await codeOf(deleteDraft(tenantId, posted.id, staff))).toBe("BAD_REQUEST");

    const { id } = await createDraft(tenantId, staff);
    await addBlock(tenantId, id, staff, { modelId: await testModel(tenantId), name: "A" });
    await deleteDraft(tenantId, id, staff);
    expect([await db.select().from(quotation).where(eq(quotation.id, id)), await blocksOf(id)]).toEqual([[], []]);

    // A client's quotation is declined, not deleted by staff; the client deletes its own private one.
    const portal = await createDraft(tenantId, client);
    await deleteDraft(tenantId, portal.id, client);
    expect(await db.select().from(quotation).where(eq(quotation.id, portal.id))).toEqual([]);
    const sent = await createDraft(tenantId, client);
    await submit(tenantId, sent.id, client, { expectUpdatedAt: (await quotationRow(sent.id)).updatedAt });
    expect(await codeOf(deleteDraft(tenantId, sent.id, staff))).toBe("BAD_REQUEST");
  });

  test("a quotation duplicates into a fresh staff draft with copies of its blocks", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const { id } = await createDraft(tenantId, client);
    const { configId } = await addBlock(tenantId, id, client, { modelId: await testModel(tenantId, true), name: "A" });
    await patchDraft(tenantId, id, client, { lines: [ITEM, { kind: "block", configId }], header: { NumAtCard: "PO-1" }, expectUpdatedAt: (await quotationRow(id)).updatedAt });
    expect(await codeOf(duplicateQuotation(tenantId, id, staff, { blocks: true }))).toBe("NOT_FOUND"); // still private
    await submit(tenantId, id, client, { expectUpdatedAt: (await quotationRow(id)).updatedAt });

    const copy = await quotationRow((await duplicateQuotation(tenantId, id, staff, { blocks: true })).id);
    const [block] = await blocksOf(copy.id);
    expect([copy.fromPortal, copy.clientPrivate, copy.step, copy.cardCode, copy.createdBy]).toEqual([false, false, "draft", "C1", staff.userId]);
    expect(copy.draft!.header).toMatchObject({ CardCode: "C1", NumAtCard: "PO-1", DocDate: today() });
    expect(copy.draft!.lines).toEqual([ITEM, { kind: "block", configId: block!.id }]);
    expect(block!.name).toBe("A");
    expect(await codeOf(duplicateQuotation(tenantId, id, client, { blocks: true }))).toBe("FORBIDDEN");
  });

  test("a posted quotation duplicates from SAP's header and plain lines, its blocks where their lines were", async () => {
    const { tenantId } = await makeTenant();
    const staff = await staffOf(tenantId);
    const agent = startMockAgent();
    await connectTenant(tenantId, agent);
    const posted = await makeQuotation(tenantId, { b1DocEntry: 41 });
    const [cfg] = await db.insert(configuration).values({ tenantId, quotationId: posted.id, modelId: await testModel(tenantId), name: "A", createdBy: "t" })
      .returning({ id: configuration.id });
    agent.store.Quotations = [{
      DocEntry: 41, DocNum: 941, CardCode: "C1", CardName: "Acme", DocDate: "2026-01-01", DocDueDate: "2026-02-01",
      Comments: "hi", SalesPersonCode: -1, DocCurrency: "EUR", DocTotal: 100,
      DocumentLines: [
        { LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, UnitPrice: 1.2, U_CF_Config: null },
        { LineNum: 1, ItemCode: "CFG", ItemDescription: "Cable", Quantity: 100, UnitPrice: 5, U_CF_Config: cfg!.id },
        { LineNum: 2, ItemCode: "CFG", ItemDescription: "Cable", Quantity: 500, UnitPrice: 4, U_CF_Config: cfg!.id },
      ],
    }];
    const copy = await quotationRow((await duplicateQuotation(tenantId, posted.id, staff, { blocks: true })).id);
    const [block] = await blocksOf(copy.id);
    expect(copy.draft!.header).toMatchObject({ CardCode: "C1", CardName: "Acme", Comments: "hi", DocCurrency: "EUR", DocDate: today() });
    expect(copy.draft!.header.SalesPersonCode).toBeUndefined();
    expect(copy.draft!.lines).toEqual([
      { kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, UnitPrice: 1.2 },
      { kind: "block", configId: block!.id },
    ]);
    agent.stop();
  });
});
