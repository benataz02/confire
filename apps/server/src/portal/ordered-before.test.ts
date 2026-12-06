import { afterAll, beforeAll, expect, test } from "bun:test";
import { db, configModel, sapConnection } from "@confire/db";
import { eq } from "drizzle-orm";
import { groupOrdered, ORDERED_BEFORE_CODE, ORDERED_BEFORE_SQL, orderedBefore } from "./ordered-before.ts";
import { makeTenant, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// What a portal customer may quote as an existing item (quotations spec §5.7): the items its own company
// ordered in the last 24 months, read live from SAP by one stored SQL query, minus the generic items.

test("ordered-before groups per item, newest first, drops generic items", () => {
  const rows = [
    // SQLQueries answers a date as 20261101; HANA may upper-case the columns.
    { ItemCode: "BI-120", Dscription: "Bisagra inox", Quantity: 200, DocDate: "20261101" },
    { ItemCode: "GEN-NEW", Dscription: "New item", Quantity: 5, DocDate: "20261120" },
    { ITEMCODE: "TO-7", DSCRIPTION: "Tornillo", QUANTITY: 1000, DOCDATE: "20260301" },
    { ItemCode: "BI-120", Dscription: "Bisagra inox", Quantity: 50, DocDate: "20260715" },
    { ItemCode: "CFG", Dscription: "Configured", Quantity: 1, DocDate: "20261130" },
  ];
  expect(groupOrdered(rows, new Set(["GEN-NEW", "CFG"]))).toEqual([
    { ItemCode: "BI-120", ItemDescription: "Bisagra inox", lastDate: "2026-11-01", lastQuantity: 200 },
    { ItemCode: "TO-7", ItemDescription: "Tornillo", lastDate: "2026-03-01", lastQuantity: 1000 },
  ]);
});

test("the stored query keeps the Service Layer's SQL limits", () => {
  expect(ORDERED_BEFORE_CODE).toMatch(/^CF_OB_[0-9a-f]{8}$/);
  // Verified on hera for CHAIN_SQL (doc-chain.ts): BETWEEN is refused, a parameter inside IN (…) drops the connection.
  expect(ORDERED_BEFORE_SQL).not.toMatch(/BETWEEN/i);
  expect(ORDERED_BEFORE_SQL).not.toMatch(/IN\s*\([^)]*:/i);
  expect(ORDERED_BEFORE_SQL).toContain(":card");
  expect(ORDERED_BEFORE_SQL).toContain(":since");
});

let agent: MockAgent;
beforeAll(() => {
  agent = startMockAgent({
    Orders: [
      { DocEntry: 1, CardCode: "C1", DocDate: "2026-10-01", Cancelled: "tNO", DocumentLines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 }, { ItemCode: "GEN", ItemDescription: "New", Quantity: 1 }] },
      { DocEntry: 2, CardCode: "C2", DocDate: "2026-10-02", Cancelled: "tNO", DocumentLines: [{ ItemCode: "XZ-9", ItemDescription: "Other's", Quantity: 3 }] },
      { DocEntry: 3, CardCode: "C1", DocDate: "2026-10-03", Cancelled: "tYES", DocumentLines: [{ ItemCode: "CX-1", ItemDescription: "Cancelled", Quantity: 3 }] },
      { DocEntry: 4, CardCode: "C1", DocDate: "2026-10-04", Cancelled: "tNO", DocumentLines: [{ ItemCode: "FR-1", ItemDescription: "Frozen", Quantity: 3 }] },
    ],
    Items: [{ ItemCode: "FR-1", Frozen: "tYES" }],
  });
});
afterAll(() => agent.stop());

test("orderedBefore: the company's own items, live, without the workspace's generic items", async () => {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await db.update(sapConnection).set({ newItemCode: "GEN" }).where(eq(sapConnection.tenantId, t.tenantId));
  await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: { ...TEST_MODEL, pricing: { ...TEST_MODEL.pricing, quoteItemCode: "CFG" } } });
  expect(await orderedBefore(t.tenantId, "C1")).toEqual([
    { ItemCode: "BI-120", ItemDescription: "Bisagra inox", lastDate: "2026-10-01", lastQuantity: 200 },
  ]);
  const run = agent.calls.filter((c) => c.route === "/sql").at(-1)!;
  expect(run.body.key).toBe(ORDERED_BEFORE_CODE);
  // The company and the window ride as parameters: the query is one entry for every company.
  const qs = new URLSearchParams(String(run.body.qs));
  expect(qs.get("card")).toBe("'C1'");
  expect(qs.get("since")).toMatch(/^'\d{8}'$/);
});
