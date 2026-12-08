import { and, eq, inArray } from "drizzle-orm";
import { db, configuration, quotation, QuotationHeaderZ, type DocLine, type QuotationHeader } from "@confire/db";
import { CALC_PRICE_UDF, CONFIG_UDF } from "../configurator/config-quote.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";

// Duplicate (configure-lines spec §5.10): SAP's create form filled from a SAP quotation. Nothing is stored but the
// configurations' copies; the form posts like any other (post.ts).

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** A new quotation's dates: today, valid 30 days. ponytail: UTC days; the tenant's time zone if a quotation made
 *  past midnight in Spain dated yesterday ever matters. */
export const freshDates = () => ({ DocDate: isoDay(new Date()), DocDueDate: isoDay(new Date(Date.now() + 30 * 86_400_000)) });

const HEADER_KEYS = QuotationHeaderZ.keyof().options;

/** A SAP quotation's header as the header's schema takes it, field by field (a date's day: B1 may send a time); one
 *  it does not (SAP's -1 "no sales employee") is left out, never stored unchecked. */
export const sapHeader = (doc: Record<string, unknown>): QuotationHeader => Object.fromEntries(HEADER_KEYS.flatMap((k) => {
  const v = doc[k] ?? undefined;
  const r = QuotationHeaderZ.shape[k].safeParse((k === "DocDate" || k === "DocDueDate") && typeof v === "string" ? v.slice(0, 10) : v);
  return r.success && r.data !== undefined && !(k === "SalesPersonCode" && (r.data as number) < 0) ? [[k, r.data]] : [];
}));

/** The line fields a duplicate carries: what the create form's grid edits, and Confire's UDFs. A field SAP derives
 *  or that ties the line to its document (LineNum, base links, statuses) stays behind. */
const COPIED = new Set(["ItemCode", "ItemDescription", "Quantity", "UnitPrice", "DiscountPercent", "WarehouseCode", "TaxCode",
  "Width1", "Lengh1", "LineType", "FreeText", "ShipDate"]);

/**
 * The create form filled from a SAP quotation (Duplicate, §5.10): its header newly dated, and its lines, each
 * configuration of the quotation copied as a new one with no quotation and its lines tagged with the copy — or,
 * `configurator: false`, its configured lines left out. A line tagged with a configuration this quotation does not
 * hold (copied in the SAP client) loses the tag.
 */
export async function duplicateQuotation(tenantId: string, userId: string, docEntry: number, o: { configurator: boolean }):
  Promise<{ header: QuotationHeader; lines: DocLine[] }> {
  const conn = await tenantConnector(tenantId);
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry))).data as Record<string, unknown>;
  const [side] = conn.companyDb ? await db.select({ id: quotation.id }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry))).limit(1) : [];
  const sapLines = (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? [];
  const tagged = [...new Set(sapLines.flatMap((l) => (typeof l[CONFIG_UDF] === "string" && l[CONFIG_UDF] ? [l[CONFIG_UDF] as string] : [])))];
  const sources = side && tagged.length && o.configurator
    ? await db.select().from(configuration).where(and(eq(configuration.quotationId, side.id), inArray(configuration.id, tagged))) : [];
  const ids = new Map(sources.map((c) => [c.id, crypto.randomUUID()]));
  const lines = sapLines.flatMap((l): DocLine[] => {
    const tag = typeof l[CONFIG_UDF] === "string" ? (l[CONFIG_UDF] as string) : "";
    if (tag && !o.configurator) return [];
    const copy = Object.fromEntries(Object.entries(l).filter(([k, v]) =>
      (COPIED.has(k) || (k.startsWith("U_") && k !== CONFIG_UDF)) && v !== null && v !== "")) as DocLine;
    const id = ids.get(tag);
    return [id ? { ...copy, [CONFIG_UDF]: id } : (({ [CALC_PRICE_UDF]: _c, ...rest }) => rest as DocLine)(copy)];
  });
  if (sources.length) await db.insert(configuration).values(sources.map((c) => ({
    id: ids.get(c.id)!, tenantId, quotationId: null, modelId: c.modelId, name: c.name, entries: c.entries, batches: c.batches,
    margin: c.margin, tables: c.tables, sources: c.sources, candidates: c.candidates, selection: c.selection,
    calculatedAt: c.calculatedAt, createdBy: userId,
  })));
  return { header: { ...sapHeader(doc), ...freshDates() }, lines };
}
