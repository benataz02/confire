import { afterAll, beforeAll, expect, test } from "bun:test";
import { db, configModel } from "@confire/db";
import { eq } from "drizzle-orm";
import { groupOrdered, ORDERED_BEFORE_CODE, ORDERED_BEFORE_SQL, orderedBefore } from "./ordered-before.ts";
import { makeTenant, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// What a portal customer may quote as an existing item (quotations spec §5.7): the items its own company was
// quoted, ordered, delivered or invoiced in the last 24 months, read live from SAP by one stored SQL query, minus
// the generic items.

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
  // One UNION ALL branch per document, each with every parameter (repeated across branches, as CHAIN_SQL's are).
  const branches = ORDERED_BEFORE_SQL.split(" UNION ALL ");
  expect(branches.map((b) => b.match(/FROM (\w+) L INNER JOIN (\w+) H/)!.slice(1).join("/"))).toEqual(["QUT1/OQUT", "RDR1/ORDR", "DLN1/ODLN", "INV1/OINV"]);
  for (const b of branches) for (const param of [":card", ":since", ":validfrom", ":validto"]) expect(b.split(param).length).toBe(2);
  // hera refused these joined branches with an unqualified ORDER BY ("Invalid SQL syntax", 2026-12-10); it takes
  // joined branches without one (CF_DC) and an ORDER BY over unjoined ones (CF_LD).
  expect(ORDERED_BEFORE_SQL).not.toMatch(/ORDER BY/i);
  // B1's ordinary active item is validFor 'N'; 'Y' is active for a period only.
  expect(ORDERED_BEFORE_SQL).toContain("I.frozenFor = 'N'");
  expect(ORDERED_BEFORE_SQL).toContain("I.validFor = 'N' OR");
  expect(ORDERED_BEFORE_SQL).not.toContain("validFor = 'Y'");
});

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

let agent: MockAgent;
beforeAll(() => {
  agent = startMockAgent({
    Orders: [
      { DocEntry: 1, CardCode: "C1", DocDate: ago(60), Cancelled: "tNO", DocumentLines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 }, { ItemCode: "CFG", ItemDescription: "Configured", Quantity: 1 }] },
      { DocEntry: 2, CardCode: "C2", DocDate: ago(59), Cancelled: "tNO", DocumentLines: [{ ItemCode: "XZ-9", ItemDescription: "Other's", Quantity: 3 }] },
      { DocEntry: 3, CardCode: "C1", DocDate: ago(58), Cancelled: "tYES", DocumentLines: [{ ItemCode: "CX-1", ItemDescription: "Cancelled", Quantity: 3 }] },
      { DocEntry: 4, CardCode: "C1", DocDate: ago(57), Cancelled: "tNO", DocumentLines: [
        { ItemCode: "FR-1", ItemDescription: "Frozen", Quantity: 3 },
        { ItemCode: "EX-1", ItemDescription: "Active until last month", Quantity: 3 },
        { ItemCode: "PE-1", ItemDescription: "Active this season", Quantity: 4 },
      ] },
      // Past the 24-month window.
      { DocEntry: 5, CardCode: "C1", DocDate: ago(800), Cancelled: "tNO", DocumentLines: [{ ItemCode: "OLD-1", ItemDescription: "Long ago", Quantity: 1 }] },
    ],
    // Quoted only, invoiced without an order, and an order's delivery: every sales document counts, the newest wins.
    Quotations: [{ DocEntry: 1, CardCode: "C1", DocDate: ago(10), Cancelled: "tNO", DocumentLines: [{ ItemCode: "QU-1", ItemDescription: "Quoted", Quantity: 7 }] }],
    Invoices: [{ DocEntry: 1, CardCode: "C1", DocDate: ago(20), Cancelled: "tNO", DocumentLines: [{ ItemCode: "IN-1", ItemDescription: "Invoiced", Quantity: 2 }] }],
    DeliveryNotes: [
      { DocEntry: 1, CardCode: "C1", DocDate: ago(30), Cancelled: "tNO", DocumentLines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 150 }] },
      { DocEntry: 2, CardCode: "C1", DocDate: ago(5), Cancelled: "tYES", DocumentLines: [{ ItemCode: "CX-2", ItemDescription: "Cancelled", Quantity: 1 }] },
    ],
    Items: [
      { ItemCode: "BI-120", Valid: "tNO", Frozen: "tNO" },
      { ItemCode: "FR-1", Valid: "tNO", Frozen: "tYES" },
      { ItemCode: "EX-1", Valid: "tYES", ValidTo: ago(30) },
      { ItemCode: "PE-1", Valid: "tYES", ValidFrom: ago(90), ValidTo: null },
    ],
  });
});
afterAll(() => agent.stop());

test("orderedBefore: the company's own items from every sales document, live, without the models' quote items", async () => {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: { ...TEST_MODEL, pricing: { ...TEST_MODEL.pricing, quoteItemCode: "CFG" } } });
  expect(await orderedBefore(t.tenantId, "C1")).toEqual([
    { ItemCode: "QU-1", ItemDescription: "Quoted", lastDate: ago(10), lastQuantity: 7 },
    { ItemCode: "IN-1", ItemDescription: "Invoiced", lastDate: ago(20), lastQuantity: 2 },
    { ItemCode: "BI-120", ItemDescription: "Bisagra inox", lastDate: ago(30), lastQuantity: 150 },
    { ItemCode: "PE-1", ItemDescription: "Active this season", lastDate: ago(57), lastQuantity: 4 },
  ]);
  const run = agent.calls.filter((c) => c.route === "/sql").at(-1)!;
  expect(run.body.key).toBe(ORDERED_BEFORE_CODE);
  // The company and the window ride as parameters: the query is one entry for every company.
  const qs = new URLSearchParams(String(run.body.qs));
  expect(qs.get("card")).toBe("'C1'");
  expect(qs.get("since")).toMatch(/^'\d{8}'$/);
  expect(qs.get("validfrom")).toBe(`'${ago(0).replace(/-/g, "")}'`);
  expect(qs.get("validto")).toBe(qs.get("validfrom"));
});
