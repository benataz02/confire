import type { LineRow } from "./model";
import type { Outputs } from "./output";
import { lineSplit } from "./tables";

// The configuration's money, in one place: what one (candidate, batch quantity) pair costs and sells
// for, line by line, and the per-quantity breakdown the process page draws. The quotation's prices
// (priceLines) and the page's Cost elements pane both go through pairMoney, so they cannot disagree.

/** One line's share at one batch quantity. Per unit; `lineCost` is the line's whole cost. */
export type RowMoney = {
  unitCost: number;
  unitPrice: number;
  /** pieces this line ships at the quantity */
  quantity: number;
  lineCost: number;
};
/** One element of what the cost is made of: a BOM line under its description, an operation under
 *  its resource, a priced parameter under its label. Batch totals, so they add up to the same cost
 *  the lines split. Which of the three it is, is which list it is in. */
export type CostLine = { label: string; amount: number };

/** What the process page shows for one batch quantity. */
export type CostBreakdown = {
  batchQty: number;
  materials: CostLine[];
  operations: CostLine[];
  other: CostLine[];
  cost: number;
  /** cost per piece at this batch quantity */
  unitCost: number;
  /** what the quotation would total, each line in whole cents */
  price: number;
  /** share of the price that is margin; null without a price */
  margin: number | null;
  /** per quotation line, by position; null = ships nothing here */
  lines: (RowMoney | null)[];
};

/** One priced line of a pair. */
export type PairLine = {
  index: number;
  /** line pieces x batch — what rides to SAP as DocumentLine.Quantity */
  quantity: number;
  cost: number;
  unitPrice: number;
};
export type PairMoney = {
  lines: PairLine[];
  /** what the pair adds to the quotation's total */
  value: number;
  cost: number;
};

/** Whole cents, the way B1 rounds a line total. */
const round2 = (n: number) => Math.round(n * 100) / 100;

export const marginOf = (price: number, cost: number): number | null => (price === 0 ? null : (price - cost) / price);

/**
 * The money unit: a candidate's outputs at one batch quantity, split across the lines.
 *
 * `value` rounds each line to cents: B1 re-derives LineTotal as round(Quantity * UnitPrice), so
 * rounding the same way is what keeps DocTotal equal to the stored quotedValue.
 */
export function pairMoney(outputs: Pick<Outputs, "unitPrice" | "unitCost">, batchQty: number, rows: LineRow[]): PairMoney {
  const cost = outputs.unitCost * batchQty;
  const lines = lineSplit(rows, batchQty, { cost, price: outputs.unitPrice * batchQty }).map((l): PairLine => ({
    index: l.index, quantity: l.quantity, cost: l.cost, unitPrice: l.quantity > 0 ? l.price / l.quantity : 0,
  }));
  if (!lines.length) return { lines, value: outputs.unitPrice * batchQty, cost };
  return { lines, value: lines.reduce((a, l) => a + round2(l.unitPrice * l.quantity), 0), cost };
}

type Candidate = { perBatch: { batchQty: number; outputs: Outputs }[] };

/** The same description twice — two BOM lines of the same part, or one line across two candidates
 *  picked at the same quantity — is one row: this reads as a cost breakdown, not a line dump. */
function addLine(m: Map<string, CostLine>, label: string, amount: number) {
  const cur = m.get(label);
  if (cur) cur.amount += amount;
  else m.set(label, { label, amount });
}

/**
 * Every batch quantity's breakdown at once, so switching the shown quantity needs no call.
 *
 * Priced on the picked design, or the first while the user is still choosing, so the page shows
 * money before a pick. Reads the candidates' stored outputs: nothing is recomputed per read.
 */
export function costBreakdown(candidates: Candidate[], pick: number | null, batches: number[], rows: LineRow[]): CostBreakdown[] {
  const cand = candidates[pick ?? 0];
  if (!cand) return [];
  return batches.map((batchQty) => {
    const materials = new Map<string, CostLine>();
    const operations = new Map<string, CostLine>();
    const other = new Map<string, CostLine>();
    const outputs = cand.perBatch.find((b) => b.batchQty === batchQty)?.outputs;
    const pm = outputs ? pairMoney(outputs, batchQty, rows) : { lines: [], value: 0, cost: 0 };
    for (const b of outputs?.bom ?? []) addLine(materials, b.desc.trim() || b.itemCode, b.lineTotal);
    for (const o of outputs?.ops ?? []) addLine(operations, o.resource, o.cost);
    for (const o of outputs?.other ?? []) addLine(other, o.label, o.amount * batchQty);
    const { cost, value: price } = pm;
    return {
      batchQty,
      materials: [...materials.values()],
      operations: [...operations.values()],
      other: [...other.values()],
      cost, unitCost: cost / batchQty, price, margin: marginOf(price, cost),
      lines: rows.map((_, i) => {
        const l = pm.lines[i];
        return l && l.quantity > 0 ? { unitCost: l.cost / l.quantity, unitPrice: l.unitPrice, quantity: l.quantity, lineCost: l.cost } : null;
      }),
    };
  });
}
