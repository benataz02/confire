import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configuration } from "@confire/db";
import { duplicateQuotation } from "./duplicate.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeConfiguration, makeQuotation, makeTenant, makeUser, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent } from "../../test/mock-agent.ts";

// Duplicate (configure-lines spec §5.10): the create form filled from a SAP quotation.

const today = () => new Date().toISOString().slice(0, 10);
const testModel = async (tenantId: string) =>
  (await db.insert(configModel).values({ tenantId, name: "Cable", definition: TEST_MODEL, portal: true }).returning({ id: configModel.id }))[0]!.id;

afterAll(() => notificationsSettled());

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
