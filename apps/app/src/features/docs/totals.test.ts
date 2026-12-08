import { expect, test } from "bun:test";
import { documentTotals } from "./totals.ts";

const keys = (t: ReturnType<typeof documentTotals>) => Object.fromEntries(t.rows.map((r) => [r.key, r.amount]));

test("a quotation in the local currency: SAP's footer rows, alternative lines left out, unused rows hidden", () => {
  const t = documentTotals("Quotations", {
    DocCurrency: "EUR", DocTotal: 1210, VatSum: 210, TotalDiscount: 100, DiscountPercent: 10, RoundingDiffAmount: 0,
    DocumentLines: [{ LineTotal: 600 }, { LineTotal: 400 }, { LineTotal: 999, LineType: "dlt_Alternative" }],
    DocumentAdditionalExpenses: [{ LineTotal: 100 }],
  }, "EUR");
  expect(t.currency).toBe("EUR");
  expect(t.rows.map((r) => r.key)).toEqual(["ADMIN_TOTAL_BEFORE_DISCOUNT", "ADMIN_DISCOUNT", "ADMIN_FREIGHT", "ADMIN_TAX", "ADMIN_TOTAL"]);
  expect(keys(t)).toEqual({ ADMIN_TOTAL_BEFORE_DISCOUNT: 1000, ADMIN_DISCOUNT: 100, ADMIN_FREIGHT: 100, ADMIN_TAX: 210, ADMIN_TOTAL: 1210 });
  expect(t.rows[1]!.percent).toBe(10);
});

test("an invoice in a foreign currency reads SAP's FC fields and adds applied amount and balance due", () => {
  const t = documentTotals("Invoices", {
    DocCurrency: "USD", DocTotal: 900, DocTotalFc: 1000, VatSum: 90, VatSumFc: 100, PaidToDate: 450, PaidToDateFC: 400,
    TotalDiscount: 0, TotalDiscountFC: 0, WTAmount: 0, WTAmountFC: 15,
    DocumentLines: [{ LineTotal: 810, RowTotalFC: 900 }],
    DownPaymentsToDraw: [{ AmountToDraw: 9, AmountToDrawFC: 10 }],
  }, "EUR");
  expect(t.currency).toBe("USD");
  expect(keys(t)).toEqual({
    ADMIN_TOTAL_BEFORE_DISCOUNT: 900, ADMIN_DISCOUNT: 0, ADMIN_TOTAL_DOWN_PAYMENT: 10, ADMIN_WITHHOLDING: 15,
    ADMIN_TAX: 100, ADMIN_TOTAL: 1000, ADMIN_APPLIED_AMOUNT: 400, ADMIN_BALANCE_DUE: 600,
  });
});
