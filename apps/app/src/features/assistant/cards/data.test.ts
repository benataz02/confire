import { expect, test } from "bun:test";
import { documentItems, requestItems, openAllOf, quotationItems } from "./data.ts";

// Tool output → card rows (pure). A row links only where its reader may go, and "Open all" carries
// the filters the list can show.

const t = (k: string) => k;
const step = (key: string, state = "Information") => ({ key, state, color: 1 });

test("quotation rows: a SAP quotation by its DocEntry with its step or total; a request by its id with its status", () => {
  const words = (k: string, ...a: Array<string | number>) =>
    (k === "UI_STEP_SUBMITTED" ? "Sent" : k === "UI_STEP_QUOTED" ? "Quoted" : k === "QUOTATION_TITLE" ? `Quotation ${a[0]}` : k);
  const d = quotationItems({ rows: [
    { Key: "40", QuotationId: "q1", DocEntry: 40, DocNum: 1040, CardName: "ACME", NumAtCard: "PO-1", stepView: step("quoted", "Positive") },
    { Key: "41", QuotationId: null, DocEntry: 41, DocNum: 1041, CardName: "Fagor", DocTotal: 120, DocCurrency: "EUR", stepView: null },
  ] as never, total: 40 }, words);
  expect(d.items[0]).toMatchObject({ description: "ACME · PO-1", info: "Quoted", infoState: "Positive", link: { to: "/Quotations/40" } });
  expect(d.items[1]).toMatchObject({ title: "Quotation 1041", description: "Fagor", link: { to: "/Quotations/41" } });
  expect(d.items[1]!.info).toContain("120");
  expect(d.total).toBe(40);
  const r = requestItems({ rows: [{ Key: "r1", DocDate: "2026-12-08", CardName: "ACME", NumAtCard: "PO-2", stepView: step("submitted", "Information") }] }, words);
  expect(r.items[0]).toMatchObject({ id: "r1", title: "PO-2", description: "ACME", info: "Sent", infoState: "Information", link: { to: "/Requests/r1" } });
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
  expect(openAllOf("/Quotations", { filter: [], orderby: [], select: [], search: "acme" })).toEqual({ to: "/Quotations", search: { search: "acme" } });
});
