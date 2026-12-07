import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configuration, portalCompany, quotation } from "@confire/db";
import { configureDraft, createDraft, deleteDraft, duplicateQuotation, patchDraft } from "./drafts.ts";
import { submit, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeConfiguration, makeQuotation, makeTenant, makeUser, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A portal customer's draft (spec 2026-12-07-configure-lines-design.md §5.2, §5.8): DocumentLines with the portal's
// fields, its configurations' copies kept in step; and Duplicate, the create form filled from a SAP quotation.

const quotationRow = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
const configsOf = (id: string) => db.select().from(configuration).where(eq(configuration.quotationId, id));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const testModel = async (tenantId: string, portal = true) =>
  (await db.insert(configModel).values({ tenantId, name: "Cable", definition: TEST_MODEL, portal }).returning({ id: configModel.id }))[0]!.id;
const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
const ITEM = { ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 };
const today = () => new Date().toISOString().slice(0, 10);

afterAll(() => notificationsSettled());

describe("portal drafts", () => {
  test("a portal draft is the seat's company's, with the customer's sales employee from SAP; SAP down leaves it unset", async () => {
    const { tenantId } = await makeTenant();
    await db.insert(portalCompany).values({ tenantId, cardCode: "C1", cardName: "Acme", cardType: "cCustomer" });
    const agent = startMockAgent({ BusinessPartners: [{ CardCode: "C1", CardName: "Acme SAP", SalesPersonCode: 4 }] });
    await connectTenant(tenantId, agent);
    const { id } = await createDraft(tenantId, client);
    expect(await quotationRow(id)).toMatchObject({
      fromPortal: true, clientPrivate: true, cardCode: "C1", cardName: "Acme", salesPersonCode: 4,
    });
    expect((await quotationRow(id)).draft!.header.DocDate).toBe(today());
    agent.stop();
    const down = await quotationRow((await createDraft(tenantId, client)).id);
    expect([down.cardCode, down.cardName, down.salesPersonCode]).toEqual(["C1", "Acme", null]);
  });

  test("staff make no draft", async () => {
    const { tenantId } = await makeTenant();
    const staff: Actor = { userId: (await makeUser("member", tenantId)).userId, side: "internal" };
    expect(await codeOf(createDraft(tenantId, staff))).toBe("FORBIDDEN");
    const { id } = await makeQuotation(tenantId, { fromPortal: true, cardCode: "C1" });
    expect(await codeOf(patchDraft(tenantId, id, staff, { lines: [ITEM], expectUpdatedAt: (await quotationRow(id)).updatedAt }))).toBe("FORBIDDEN");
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

  test("a customer writes the portal's line fields only: no price, no customer change", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await createDraft(tenantId, client);
    const at = (await quotationRow(id)).updatedAt;
    expect(await codeOf(patchDraft(tenantId, id, client, { header: { CardCode: "C2" }, expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    for (const bad of [{ ...ITEM, UnitPrice: 1 }, { ...ITEM, U_CF_CalcPrice: 1 }, { ...ITEM, Quantity: 0 }, { ...ITEM, ItemCode: "" }, { ...ITEM, TaxCode: "X" }])
      expect(await codeOf(patchDraft(tenantId, id, client, { lines: [bad], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    await patchDraft(tenantId, id, client, { header: { NumAtCard: "PO-8812" }, lines: [{ ...ITEM, Lengh1: 12 }], expectUpdatedAt: at });
    expect((await quotationRow(id)).draft).toMatchObject({ header: { CardCode: "C1", NumAtCard: "PO-8812" }, lines: [{ ...ITEM, Lengh1: 12 }] });
  });

  test("a stale patch is a conflict", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await createDraft(tenantId, client);
    const at = (await quotationRow(id)).updatedAt;
    await patchDraft(tenantId, id, client, { header: { Comments: "one" }, expectUpdatedAt: at });
    expect(await codeOf(patchDraft(tenantId, id, client, { header: { Comments: "two" }, expectUpdatedAt: at }))).toBe("CONFLICT");
    expect((await quotationRow(id)).draft!.header.Comments).toBe("one");
  });

  test("Configure: a new line of a published model's item, then its quantity edited empties the calculation", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const unpublished = await testModel(tenantId, false);
    const { id } = await createDraft(tenantId, client);
    let at = (await quotationRow(id)).updatedAt;
    expect(await codeOf(configureDraft(tenantId, id, client, { expectUpdatedAt: at, modelId: unpublished }))).toBe("NOT_FOUND");
    const r = await configureDraft(tenantId, id, client, { expectUpdatedAt: at, modelId });
    const lines = (await quotationRow(id)).draft!.lines;
    expect(lines).toEqual([{ ItemCode: "CFG", Quantity: 1, U_CF_Config: r.configId }]);
    const [c] = await configsOf(id);
    expect(c!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 1 }]);
    await db.update(configuration).set({ candidates: [{ assignment: {}, perBatch: [] }], calculatedAt: new Date() }).where(eq(configuration.id, c!.id));

    at = r.updatedAt;
    const u = await patchDraft(tenantId, id, client, { lines: [{ ...lines[0]!, Quantity: 3 }, ITEM], expectUpdatedAt: at });
    const [after] = await configsOf(id);
    expect(after!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 3 }]);
    expect([after!.candidates, after!.calculatedAt]).toEqual([[], null]);

    // the line gone, its configuration goes with it
    await patchDraft(tenantId, id, client, { lines: [ITEM], expectUpdatedAt: u.updatedAt });
    expect(await configsOf(id)).toEqual([]);
  });

  test("Configure joins lines of one model's item into one configuration; anything else is refused", async () => {
    const { tenantId } = await makeTenant();
    await testModel(tenantId);
    const { id } = await createDraft(tenantId, client);
    let { updatedAt } = await patchDraft(tenantId, id, client, {
      lines: [{ ItemCode: "CFG", Quantity: 2 }, ITEM, { ItemCode: "cfg", Quantity: 1 }], expectUpdatedAt: (await quotationRow(id)).updatedAt,
    });
    expect(await codeOf(configureDraft(tenantId, id, client, { expectUpdatedAt: updatedAt, lines: [0, 1] }))).toBe("BAD_REQUEST");
    const r = await configureDraft(tenantId, id, client, { expectUpdatedAt: updatedAt, lines: [0, 2] });
    const [c] = await configsOf(id);
    expect(c!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 2 }, { ItemCode: "cfg", Quantity: 1 }]);
    // two lines: the extras are multipliers, seeded from the model's defaults
    expect(c!.batches).toEqual([100, 500]);
    updatedAt = r.updatedAt;
    const lines = (await quotationRow(id)).draft!.lines;
    expect(lines.map((l) => l.U_CF_Config ?? null)).toEqual([r.configId, null, r.configId]);
  });

  test("a customer cannot name another quotation's configuration, nor move a configured line off its item", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await createDraft(tenantId, client);
    const other = await makeQuotation(tenantId, { b1DocEntry: 7 });
    const { configId: foreign } = await makeConfiguration(tenantId, modelId, { quotationId: other.id });
    const { configId: loose } = await makeConfiguration(tenantId, modelId);
    const at = (await quotationRow(id)).updatedAt;
    for (const c of [foreign, loose])
      expect(await codeOf(patchDraft(tenantId, id, client, { lines: [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: c }], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    const r = await configureDraft(tenantId, id, client, { expectUpdatedAt: at, modelId });
    expect(await codeOf(patchDraft(tenantId, id, client, { lines: [{ ...ITEM, U_CF_Config: r.configId }], expectUpdatedAt: r.updatedAt }))).toBe("BAD_REQUEST");
  });

  test("whose turn it is: the customer nothing once submitted, and no delete", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await createDraft(tenantId, client);
    const r = await configureDraft(tenantId, id, client, { expectUpdatedAt: (await quotationRow(id)).updatedAt, modelId });
    await submit(tenantId, id, client, { expectUpdatedAt: r.updatedAt });
    expect(await codeOf(configureDraft(tenantId, id, client, { expectUpdatedAt: (await quotationRow(id)).updatedAt, modelId }))).toBe("CONFLICT");
    expect(await codeOf(deleteDraft(tenantId, id, client))).toBe("CONFLICT");
  });

  test("a private draft goes with its configurations", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await createDraft(tenantId, client);
    const { configId } = await configureDraft(tenantId, id, client, { expectUpdatedAt: (await quotationRow(id)).updatedAt, modelId });
    await deleteDraft(tenantId, id, client);
    expect(await db.select().from(configuration).where(eq(configuration.id, configId))).toEqual([]);
  });
});

describe("duplicate", () => {
  test("the create form filled from a SAP quotation, its configurations copied as new ones", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const posted = await makeQuotation(tenantId, { b1DocEntry: 4711, b1Company: TEST_COMPANY });
    const { configId } = await makeConfiguration(tenantId, modelId, { quotationId: posted.id, entries: { material: "alu" }, quotedValue: "10" });
    const agent = startMockAgent({
      Quotations: [{
        DocEntry: 4711, DocNum: 9, CardCode: "C1", CardName: "Acme", DocDate: "2026-01-01", DocumentLines: [
          { LineNum: 0, ItemCode: "BI-120", Quantity: 2, UnitPrice: 7, LineTotal: 14, LineStatus: "bost_Open" },
          { LineNum: 1, ItemCode: "CFG", Quantity: 1, UnitPrice: 5, U_CF_Config: configId, U_CF_CalcPrice: 5, U_CF_ItemCode: "P-1" },
          { LineNum: 2, ItemCode: "CFG", Quantity: 1, U_CF_Config: crypto.randomUUID(), U_CF_CalcPrice: 4 },
        ],
      }],
    });
    try {
      await connectTenant(tenantId, agent);
      const userId = (await makeUser("member", tenantId)).userId;
      const d = await duplicateQuotation(tenantId, userId, 4711, { configurator: true });
      expect(d.header).toMatchObject({ CardCode: "C1", DocDate: today() });
      expect(d.lines[0]).toEqual({ ItemCode: "BI-120", Quantity: 2, UnitPrice: 7 });
      const copy = d.lines[1]!.U_CF_Config!;
      expect(copy).not.toBe(configId);
      expect(d.lines[1]).toMatchObject({ ItemCode: "CFG", U_CF_ItemCode: "P-1", U_CF_CalcPrice: 5 });
      // a tag naming no configuration of this quotation is dropped, with its calculated price
      expect(d.lines[2]).toEqual({ ItemCode: "CFG", Quantity: 1 });
      const [c] = await db.select().from(configuration).where(eq(configuration.id, copy));
      expect(c).toMatchObject({ quotationId: null, entries: { material: "alu" }, quotedValue: null, createdBy: userId });

      const plain = await duplicateQuotation(tenantId, userId, 4711, { configurator: false });
      // every tagged line is a configured one: left out without the Configurator
      expect(plain.lines.map((l) => l.ItemCode)).toEqual(["BI-120"]);
    } finally {
      agent.stop();
    }
  });
});
