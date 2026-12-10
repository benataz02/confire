import { canonicalJson, pairMoney, type LineRow, type Val } from "@confire/config-engine";
import type { DocLine } from "./schema/quotation.ts";

// The one rule that puts a configuration's prices and alternative lines on quotation lines (spec
// 2026-12-07-configure-lines-design.md §5.5). Pure: the staff form runs it to show, the server to post, the
// portal on read for an indicative model, so the three cannot disagree.

/** What a customer may write on a portal draft's line (the portal grid's columns), plus the checked tag. */
export const PORTAL_LINE_FIELDS: ReadonlySet<string> = new Set(["ItemCode", "ItemDescription", "Quantity", "Width1", "Lengh1", "WarehouseCode", "U_CF_Config"]);

/** Line fields the engine never reads: a price never feeds its own calculation, SAP derives the rest, and the
 *  tag and line type say which configuration and batch a line is, not what it is. */
export const ENGINE_EXCLUDED: ReadonlySet<string> = new Set([
  "LineNum", "UnitPrice", "U_CF_CalcPrice", "LineTotal", "VisualOrder", "LineStatus", "RemainingOpenQuantity",
  "Price", "GrossTotal", "OpenAmount", "U_CF_Config", "LineType",
]);

/** A SAP document line that has moved on to another document (spec 2026-12-08-document-lines-edit-design.md §4):
 *  closed, or partly copied. SAP lets it be changed or deleted; Confire never does. */
export const movedOn = (l: Record<string, unknown>): boolean =>
  l.LineStatus === "bost_Close" ||
  (typeof l.RemainingOpenQuantity === "number" && typeof l.Quantity === "number" && l.RemainingOpenQuantity < l.Quantity);

const ALTERNATIVE = "dlt_Alternative";
const isAlternative = (l: DocLine) => l.LineType === ALTERNATIVE;

/** A configuration's regular lines, in order. */
export const regularOf = <L extends DocLine>(lines: L[], configId: string): L[] =>
  lines.filter((l) => l.U_CF_Config === configId && !isAlternative(l));

const isVal = (v: unknown): v is Val => v === null || ["string", "number", "boolean"].includes(typeof v);

/** Each line's engine fields: what a configuration keeps as its copy (`tables.lines`) and is calculated on. */
export const engineRows = (lines: DocLine[]): LineRow[] =>
  lines.map((l) => Object.fromEntries(Object.entries(l).filter(([k, v]) => !ENGINE_EXCLUDED.has(k) && isVal(v))) as LineRow);

/** Whether two copies of a configuration's lines are the same, whatever their keys' order: a stored copy comes back
 *  with jsonb's, a form's line with the grid's. */
export const sameRows = (a: LineRow[], b: LineRow[]): boolean => canonicalJson(a) === canonicalJson(b);

/** The engine's batch quantities: one line's Quantity is the regular batch (absolute extras); several lines
 *  take multipliers, the regular one 1. An extra equal to the regular batch is not an alternative. */
export function engineBatches(rows: LineRow[], extras: number[]): number[] {
  if (!rows.length) return extras;
  const q = rows[0]!.Quantity;
  const regular = rows.length === 1 ? (typeof q === "number" && q > 0 ? q : 1) : 1;
  return [regular, ...extras.filter((b) => b !== regular)];
}

/** A configuration's extras seeded from its model's batch defaults. */
export const seedExtras = (defaults: number[], regularBatch: number): number[] =>
  [...new Set(defaults.filter((b) => b !== regularBatch))].sort((a, b) => a - b);

/** What `priceLines` needs of a configuration: its candidates' per-batch prices, the pick, the extras. */
export type PricedConfig = {
  id: string;
  candidates: { perBatch: { batchQty: number; unitPrice: number; unitCost: number }[] }[];
  pick: number | null;
  batches: number[];
};

/** The picked design, or the only one. */
export const pickOf = (c: Pick<PricedConfig, "candidates" | "pick">): number | null =>
  c.pick ?? (c.candidates.length === 1 ? 0 : null);

/**
 * The lines with configuration `c`'s prices on its regular lines and its alternative lines rebuilt right after
 * the last of them. A `UnitPrice` that differs from the line's previous `U_CF_CalcPrice` is the user's and stays;
 * a price on an alternative line does not (they are replaced). No design picked among several, or not
 * calculated: the calculated prices, a not-typed `UnitPrice` and the alternatives go.
 * shortcut: alternatives keep no override; match them by line and batch if staff ask.
 */
export function priceLines<L extends DocLine>(lines: L[], c: PricedConfig): L[] {
  const regular = regularOf(lines, c.id);
  const rows = engineRows(regular);
  const [regularBatch, ...extras] = engineBatches(rows, c.batches);
  const pick = pickOf(c);
  const cand = pick === null ? undefined : c.candidates[pick];
  const at = (batchQty: number | undefined) => {
    const b = cand?.perBatch.find((x) => x.batchQty === batchQty);
    return b ? pairMoney(b, b.batchQty, rows).lines : undefined;
  };
  const now = at(regularBatch);
  const typed = (l: L) => l.UnitPrice !== undefined && l.UnitPrice !== null && l.UnitPrice !== l.U_CF_CalcPrice;
  const priced = new Map<L, L>(regular.map((l, i) => {
    const { U_CF_CalcPrice: _calc, UnitPrice: _price, ...rest } = l;
    const price = now?.[i]?.unitPrice;
    if (price === undefined) return [l, (typed(l) ? { ...rest, UnitPrice: l.UnitPrice } : rest) as L];
    return [l, { ...rest, UnitPrice: typed(l) ? l.UnitPrice : price, U_CF_CalcPrice: price } as L];
  }));
  const alternatives = !now ? [] : extras.flatMap((b) => {
    const split = at(b);
    return !split ? [] : regular.map((l, i) => {
      const { LineNum: _n, VisualOrder: _v, ...copy } = l;
      const p = split[i]!;
      return { ...copy, Quantity: p.quantity, UnitPrice: p.unitPrice, U_CF_CalcPrice: p.unitPrice, LineType: ALTERNATIVE } as L;
    });
  });
  const last = regular.at(-1);
  return lines.flatMap((l) => {
    if (l.U_CF_Config !== c.id) return [l];
    if (isAlternative(l)) return [];
    const out = priced.get(l)!;
    return l === last ? [out, ...alternatives] : [out];
  });
}
