import type { Row } from "@confire/ui/types.ts";

// A saved SAP document's totals, in the order of SAP's document footer (B1 help, "General Area" of the sales
// quotation, order and A/R invoice). Every figure is SAP's, stored on the document; the one sum made here is the one
// SAP shows as Total before discount (its lines' totals). A row SAP shows only while its feature is in use (down
// payments, freight, withholding, rounding) is here only with an amount; freight with an expense line.

type TotalRow ={ key: string; amount: number; percent?: number };

const num = (v: unknown) => (typeof v === "number" ? v : 0);
const rowsOf = (v: unknown) => (Array.isArray(v) ? (v as Row[]) : []);

/** `local` is the company's currency: a document in another keeps its own figures in SAP's FC fields. */
export function documentTotals(entity: string, doc: Row, local: string | undefined): { currency?: string; rows: TotalRow[] } {
  const currency = typeof doc.DocCurrency === "string" && doc.DocCurrency ? doc.DocCurrency : local;
  const fc = !!local && !!currency && currency !== local;
  const at = (r: Row, lc: string, foreign: string) => num(r[fc ? foreign : lc]);
  const sum = (rs: Row[], lc: string, foreign: string) => rs.reduce((s, r) => s + at(r, lc, foreign), 0);
  const optional = (key: string, amount: number): TotalRow[] => (amount ? [{ key, amount }] : []);
  const expenses = rowsOf(doc.DocumentAdditionalExpenses);
  const total = at(doc, "DocTotal", "DocTotalFc");
  const paid = at(doc, "PaidToDate", "PaidToDateFC");
  return {
    currency,
    rows: [
      // A quotation's alternative lines are its options: SAP counts them in no total.
      { key: "ADMIN_TOTAL_BEFORE_DISCOUNT", amount: sum(rowsOf(doc.DocumentLines).filter((l) => l.LineType !== "dlt_Alternative"), "LineTotal", "RowTotalFC") },
      { key: "ADMIN_DISCOUNT", amount: at(doc, "TotalDiscount", "TotalDiscountFC"), percent: num(doc.DiscountPercent) },
      ...optional("ADMIN_TOTAL_DOWN_PAYMENT", sum(rowsOf(doc.DownPaymentsToDraw), "AmountToDraw", "AmountToDrawFC")),
      ...(expenses.length ? [{ key: "ADMIN_FREIGHT", amount: sum(expenses, "LineTotal", "LineTotalFC") }] : []),
      ...optional("ADMIN_WITHHOLDING", at(doc, "WTAmount", "WTAmountFC")),
      ...optional("ADMIN_ROUNDING", at(doc, "RoundingDiffAmount", "RoundingDiffAmountFC")),
      { key: "ADMIN_TAX", amount: at(doc, "VatSum", "VatSumFc") },
      { key: "ADMIN_TOTAL", amount: total },
      ...(entity === "Invoices" ? [{ key: "ADMIN_APPLIED_AMOUNT", amount: paid }, { key: "ADMIN_BALANCE_DUE", amount: total - paid }] : []),
    ],
  };
}
