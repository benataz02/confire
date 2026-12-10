import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { storedQueryRows } from "@confire/b1";
import { db, configModel } from "@confire/db";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { isoDay } from "../lifecycle/doc-chain.ts";

// What a portal customer may quote as an existing item (quotations spec §5.7): what its own company was quoted,
// ordered, delivered or invoiced before. One stored SQL query (doc-chain.ts' CHAIN_SQL pattern: created in the
// company on first use, its code derived from its text), a UNION ALL branch per document, the company and the
// window as its parameters, so one entry serves every company. Read live on every call: the list is the submit's
// trust boundary too (portal/orpc/requests.ts). No price leaves.
//
// The Service Layer's SQL limits (verified on hera for CHAIN_SQL, doc-chain.ts): no BETWEEN (`>=` / `<=` pass), no
// parameter inside `IN (…)`; a parameter repeated across UNION branches passes; a date comes back as `20151002`.
// No ORDER BY: hera refused these joined branches with an unqualified `ORDER BY DocDate DESC` ("Invalid SQL syntax",
// 2026-12-10; likely ambiguous, line and header both have DocDate), where it takes joined branches without one (CF_DC)
// and an ORDER BY over unjoined ones (home.ts' CF_LD).
// CANCELED 'N' leaves out cancelled documents and their cancellation twins ('C'). The item must be sold (SellItem),
// not frozen (frozenFor 'N'), and active today: B1's ordinary active item has validFor 'N' ("active" with no
// period); validFor 'Y' is active only between validFrom and validTo, an open end being null. `:validfrom` and
// `:validto` are both today; a parameter named after a keyword (`:to`, `:from`) fails to parse (hera, 2026-12-08).
// ponytail: an item frozen only for a period (frozenFor 'Y' with frozenFrom/frozenTo) counts as frozen all the
// time; read those dates too if customers miss such items.
// OITM passes b1s_sqltable.conf (the one-branch CF_OB_5aabf4e2 exists on hera). ponytail: unverified live, that a
// date parameter sent as 'YYYYMMDD' compares as a date on HANA too.
const DOCS = [["OQUT", "QUT1"], ["ORDR", "RDR1"], ["ODLN", "DLN1"], ["OINV", "INV1"]];
export const ORDERED_BEFORE_SQL = DOCS.map(([head, lines]) =>
  `SELECT L.ItemCode, L.Dscription, L.Quantity, H.DocDate FROM ${lines} L ` +
  `INNER JOIN ${head} H ON H.DocEntry = L.DocEntry INNER JOIN OITM I ON I.ItemCode = L.ItemCode ` +
  "WHERE H.CardCode = :card AND H.CANCELED = 'N' AND H.DocDate >= :since " +
  "AND I.SellItem = 'Y' AND I.frozenFor = 'N' " +
  "AND (I.validFor = 'N' OR ((I.validFrom IS NULL OR I.validFrom <= :validfrom) AND (I.validTo IS NULL OR I.validTo >= :validto)))",
).join(" UNION ALL ");
export const ORDERED_BEFORE_CODE = `CF_OB_${createHash("sha1").update(ORDERED_BEFORE_SQL).digest("hex").slice(0, 8)}`;

// ponytail: 3,000 document lines of the window (6 pages of 500), one sale being up to four (quoted, ordered,
// delivered, invoiced), in SAP's order (unsorted); a company with more lines than that in 24 months loses arbitrary
// items from the list — group in SQL (GROUP BY ItemCode) once one does.
const PAGE = 500;
const PAGES = 6;

export type OrderedItem = { ItemCode: string; ItemDescription: string; lastDate: string; lastQuantity: number };

/** The query's document lines, in any order, as one row per item: its last document's date and quantity, newest
 *  first, the generic items left out. Columns are matched case-insensitively: HANA may upper-case them. */
export function groupOrdered(rows: Record<string, unknown>[], generic: Set<string>): OrderedItem[] {
  const out = new Map<string, OrderedItem>();
  for (const r of rows) {
    const col = (name: string) => r[Object.keys(r).find((k) => k.toLowerCase() === name) ?? name];
    const code = String(col("itemcode") ?? "").trim();
    if (!code || generic.has(code)) continue;
    const lastDate = isoDay(col("docdate"));
    const had = out.get(code);
    if (had && had.lastDate >= lastDate) continue;
    out.set(code, { ItemCode: code, ItemDescription: String(col("dscription") ?? ""), lastDate, lastQuantity: Number(col("quantity") ?? 0) });
  }
  return [...out.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.ItemCode.localeCompare(b.ItemCode));
}

/** Every model's quote item: a configured line's item. Buying one says nothing about what the customer may
 *  reorder (configuring it again is Configure's). */
async function genericItems(tenantId: string): Promise<Set<string>> {
  const models = await db.select({ code: sql<string | null>`${configModel.definition}->'pricing'->>'quoteItemCode'` }).from(configModel)
    .where(eq(configModel.tenantId, tenantId));
  return new Set(models.map((m) => m.code).filter((c): c is string => !!c));
}

/** The items `cardCode` was quoted, ordered, delivered or invoiced in the last 24 months, by item, newest first. */
export async function orderedBefore(tenantId: string, cardCode: string): Promise<OrderedItem[]> {
  const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const today = new Date();
  const since = new Date(today);
  since.setUTCMonth(since.getUTCMonth() - 24);
  const { b1 } = await tenantConnector(tenantId);
  const [rows, generic] = await Promise.all([
    viaB1(() => storedQueryRows(b1, { code: ORDERED_BEFORE_CODE, name: "Confire: ordered before", text: ORDERED_BEFORE_SQL }, {
      maxPageSize: PAGE, maxPages: PAGES, params: { card: cardCode, since: day(since), validfrom: day(today), validto: day(today) },
    })),
    genericItems(tenantId),
  ]);
  return groupOrdered(rows, generic);
}
