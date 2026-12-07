import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { storedQueryRows } from "@confire/b1";
import { db, configModel } from "@confire/db";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { newItemCodeOf } from "../sap/new-item.ts";
import { isoDay } from "../lifecycle/doc-chain.ts";

// What a portal customer may quote as an existing item (quotations spec §5.7): what its own company ordered
// before. One stored SQL query (doc-chain.ts' CHAIN_SQL pattern: created in the company on first use, its code
// derived from its text), the company and the window as its parameters, so one entry serves every company. Read
// live on every call: the list is the submit's trust boundary too (portal/orpc/quotations.ts). No price leaves.
//
// The Service Layer's SQL limits (verified on hera for CHAIN_SQL, doc-chain.ts): no BETWEEN (`>=` / `<=` pass), no
// parameter inside `IN (…)`; a date comes back as `20151002`. ORDR.CANCELED 'N' leaves out cancelled orders and
// their cancellation twins ('C'). The item must be sold (SellItem), not frozen (frozenFor 'N'), and active today:
// B1's ordinary active item has validFor 'N' ("active" with no period); validFor 'Y' is active only between
// validFrom and validTo, an open end being null. Each parameter appears once (`:from` and `:to` are both today).
// ponytail: an item frozen only for a period (frozenFor 'Y' with frozenFrom/frozenTo) counts as frozen all the
// time; read those dates too if customers miss such items.
// ponytail: unverified live (no SQLQueries create on a real company without the founder's OK): that OITM passes
// b1s_sqltable.conf and that a date parameter sent as 'YYYYMMDD' compares as a date on MSSQL and HANA.
export const ORDERED_BEFORE_SQL =
  "SELECT L.ItemCode, L.Dscription, L.Quantity, H.DocDate FROM RDR1 L " +
  "INNER JOIN ORDR H ON H.DocEntry = L.DocEntry INNER JOIN OITM I ON I.ItemCode = L.ItemCode " +
  "WHERE H.CardCode = :card AND H.CANCELED = 'N' AND H.DocDate >= :since " +
  "AND I.SellItem = 'Y' AND I.frozenFor = 'N' " +
  "AND (I.validFor = 'N' OR ((I.validFrom IS NULL OR I.validFrom <= :from) AND (I.validTo IS NULL OR I.validTo >= :to))) " +
  "ORDER BY H.DocDate DESC, H.DocEntry DESC";
export const ORDERED_BEFORE_CODE = `CF_OB_${createHash("sha1").update(ORDERED_BEFORE_SQL).digest("hex").slice(0, 8)}`;

// ponytail: the newest 1,000 order lines of the window (2 pages of 500); a company ordering more lines than that
// in 24 months loses its oldest items from the list — group in SQL (GROUP BY ItemCode) once one does.
const PAGE = 500;
const PAGES = 2;

export type OrderedItem = { ItemCode: string; ItemDescription: string; lastDate: string; lastQuantity: number };

/** The query's order lines (newest first) as one row per item: its last order's date and quantity, newest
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

/** Every generic item of the workspace: each model's quote item and the generic new item. Ordering one says
 *  nothing about what the customer may reorder. */
async function genericItems(tenantId: string): Promise<Set<string>> {
  const [models, newItem] = await Promise.all([
    db.select({ code: sql<string | null>`${configModel.definition}->'pricing'->>'quoteItemCode'` }).from(configModel)
      .where(eq(configModel.tenantId, tenantId)),
    newItemCodeOf(tenantId),
  ]);
  return new Set([...models.map((m) => m.code), newItem].filter((c): c is string => !!c));
}

/** The items `cardCode` ordered in the last 24 months, by item, newest first. */
export async function orderedBefore(tenantId: string, cardCode: string): Promise<OrderedItem[]> {
  const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const today = new Date();
  const since = new Date(today);
  since.setUTCMonth(since.getUTCMonth() - 24);
  const { b1 } = await tenantConnector(tenantId);
  const [rows, generic] = await Promise.all([
    viaB1(() => storedQueryRows(b1, { code: ORDERED_BEFORE_CODE, name: "Confire: ordered before", text: ORDERED_BEFORE_SQL }, {
      maxPageSize: PAGE, maxPages: PAGES, params: { card: cardCode, since: day(since), from: day(today), to: day(today) },
    })),
    genericItems(tenantId),
  ]);
  return groupOrdered(rows, generic);
}
