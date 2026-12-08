import { expect, test } from "bun:test";
import { documentItems, openAllOf, quotationItems } from "./data.ts";

// Tool output → card rows (pure). A row links only where its reader may go, and "Open all" carries
// the filters the list can show.

const t = (k: string) => k;
const step = (key: string, state = "Information") => ({ key, state, color: 1 });

test("quotation rows: a draft by its id with its step, a SAP quotation by its DocEntry with its total", () => {
  const words = (k: string, ...a: Array<string | number>) => (k === "UI_STEP_DRAFT" ? "Draft" : k === "QUOTATION_TITLE" ? `Quotation ${a[0]}` : k);
  const d = quotationItems({ rows: [
    { Key: "q1", QuotationId: "q1", DocEntry: null, CardName: "ACME", NumAtCard: "PO-1", stepView: step("draft", "None") },
    { Key: "41", QuotationId: null, DocEntry: 41, DocNum: 1041, CardName: "Fagor", DocTotal: 120, DocCurrency: "EUR", stepView: null },
  ] as never, total: 40 }, words);
  expect(d.items[0]).toMatchObject({ description: "ACME · PO-1", info: "Draft", infoState: "None", link: { to: "/Quotations", hash: "create", search: { quotation: "q1" } } });
  expect(d.items[1]).toMatchObject({ title: "Quotation 1041", description: "Fagor", link: { to: "/Quotations/41" } });
  expect(d.items[1]!.info).toContain("120");
  expect(d.total).toBe(40);
});

test("document items link only where the reader may open them", () => {
  const out = { rows: [{ DocEntry: 7, DocNum: 1007, CardName: "ACME", DocTotal: 1200, DocCurrency: "EUR", DocumentStatus: "bost_Open" }], total: 1 };
  expect(documentItems("Orders", out, () => true, t).items[0]!.link).toEqual({ to: "/Orders/7" });
  expect(documentItems("Quotations", out, () => true, t).items[0]!.link).toEqual({ to: "/Quotations/7" });
  expect(documentItems("Quotations", out, () => false, t).items[0]!.link).toBeUndefined();
  expect(documentItems("Quotations", out, () => true, t).items[0]).toMatchObject({ title: "1007", infoState: "Information" });
  const bp = documentItems("BusinessPartners", { rows: [{ CardCode: "C 1", CardName: "ACME" }] }, () => true, t).items[0]!;
  expect(bp).toMatchObject({ title: "ACME", description: "C 1", link: { to: "/BusinessPartners/C%201" } });
});

test("open all carries eq and in filters", () => {
  expect(openAllOf("/Quotations", { filter: [
    { field: "CardCode", op: "eq", value: "C1" }, { field: "DocumentStatus", op: "in", value: ["bost_Open"] },
    { field: "CardName", op: "contains", value: "AC" },
  ], orderby: [], select: [] })).toEqual({ to: "/Quotations", search: { CardCode: "C1", DocumentStatus: "bost_Open" } });
  expect(openAllOf("/quotations", { filter: [], orderby: [], select: [], search: "acme" })).toEqual({ to: "/quotations", search: { search: "acme" } });
});
