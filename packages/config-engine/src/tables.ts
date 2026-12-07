import { linesRead } from "./check";
import { evaluate } from "./dsl";
import {
  aggregateKey,
  derivedColumns,
  derivedKey,
  refKeyCols,
  refRows,
  LINES,
  type LineRow,
  type LookupRef,
  type ModelDef,
  type Option,
  type ResolvedLookups,
  type ResolvedTable,
  type TableColumn,
  type TableDef,
  type TableRows,
  type Val,
} from "./model";

/** A half-filled row still has to produce a number, or the footer totals would blank out while
 *  the salesperson types. Missing cells read as the type's zero. */
const zeroOf = (t: TableColumn["type"]): Val => (t === "number" ? 0 : t === "boolean" ? false : "");

/** What an unfilled cell reads as. A select — a manual list or a masterdata table — always has an
 *  answer, so formulas compute from its first option. A query pick and a plain input read as the
 *  type's zero: a query's first cached row is one page of a sync, not a choice. */
export const cellDefault = (c: TableColumn, tables?: Record<string, ResolvedTable>): Val => {
  if (c.cell.kind === "options" && c.cell.ref.source !== "query") {
    const first = columnOptions(c, tables ?? {})[0];
    if (first) return first.value;
  }
  return zeroOf(c.type);
};

const numOf = (v: Val | undefined): number => (typeof v === "number" ? v : 0);

/** Options for an `options` cell: a manual ref carries its own list, a table/query ref reads the
 *  resolved rows — the display tables the form already holds, so only `referencedTables` has to
 *  name the table. */
export function columnOptions(col: TableColumn, tables: Record<string, ResolvedTable>): Option[] {
  if (col.cell.kind !== "options") return [];
  const ref = col.cell.ref;
  if (ref.source === "manual")
    return ref.options.map((o) => ({ value: o.value, label: o.label ?? String(o.value) }));
  const t = tables[ref.table];
  if (!t) return [];
  const { valueCol, labelCol } = refKeyCols(ref, t.columns);
  const vi = t.columns.indexOf(valueCol);
  if (vi < 0) return [];
  const li = labelCol ? t.columns.indexOf(labelCol) : -1;
  return refRows(ref, t).map((r) => ({ value: r[vi] ?? null, label: String((li >= 0 ? r[li] : r[vi]) ?? "") }));
}

/** The picked row's other columns, bound as `<column>_<source column>` — the same rule a
 *  parameter's options domain gets (propagate.ts), scoped to the row it was picked in. A `table`
 *  source is resolved whole, so this always binds; a `query` source resolves one page, and a value
 *  off it leaves the keys absent — undecidable, exactly like an unbound parameter. That is what
 *  bindEntryValues (server) re-appends the picked row for, from the stored cell. */
function derivedCells(
  key: string,
  ref: LookupRef,
  value: Val,
  tables?: Record<string, ResolvedTable>,
): Record<string, Val> {
  const t = ref.source === "manual" ? undefined : tables?.[ref.table];
  if (!t) return {};
  const vi = t.columns.indexOf(refKeyCols(ref, t.columns).valueCol);
  const src = vi < 0 ? undefined : t.rows.find((r) => r[vi] === value);
  if (!src) return {};
  const out: Record<string, Val> = {};
  for (const col of derivedColumns(ref, t.columns)) {
    const ci = t.columns.indexOf(col);
    out[derivedKey(key, col)] = ci < 0 ? null : (src[ci] ?? null);
  }
  return out;
}

/**
 * Stored cells as-is, formula cells evaluated against the model scope plus the row's own cells —
 * unless the row stores one, which wins (see the override note below).
 * Row cells shadow model identifiers, which is what lets a column be named `width` next to a
 * parameter called `width`.
 *
 * ponytail: declaration order, not a fixpoint — check.ts rejects a formula that references a
 * later column of the same table, so the ordering is the author's to state. Fixpoint only if a
 * real model ever needs one.
 */
export function evalTableRows(
  def: TableDef,
  rows: Record<string, Val>[],
  scopeVars: Record<string, Val>,
  tables?: Record<string, ResolvedTable>,
): Record<string, Val>[] {
  return rows.map((row) => {
    const vars: Record<string, Val> = { ...scopeVars };
    const out: Record<string, Val> = {};
    for (const c of def.columns) {
      if (c.cell.kind === "formula") continue;
      const v = row[c.key] ?? cellDefault(c, tables);
      out[c.key] = v;
      vars[c.key] = v;
      if (c.cell.kind === "options") {
        const d = derivedCells(c.key, c.cell.ref, v, tables);
        Object.assign(vars, d);
        Object.assign(out, d);
      }
    }
    for (const c of def.columns) {
      if (c.cell.kind !== "formula") continue;
      // A stored cell on a computed column is a manual override: the salesperson typed over the
      // formula, and the server prices what they saw. Clearing the cell (null) hands the row back
      // to the formula, which is why absence — not a sentinel — is what "no override" looks like.
      const override = row[c.key];
      let v: Val;
      if (override !== undefined && override !== null) v = override;
      else
        try {
          v = evaluate(c.cell.expr, { vars, tables });
        } catch {
          v = null; // undecidable while the row is incomplete, exactly like an unbound parameter
        }
      out[c.key] = v;
      vars[c.key] = v;
    }
    return out;
  });
}

/** `<table>_<col>` (Σ over rows, numeric columns only) and `<table>_count`, for every table the
 *  model declares, plus the quotation lines' (`lineAggregates`). This is the whole interface between
 *  a table and the model's formulas. */
export function tableAggregates(
  model: ModelDef,
  rows: TableRows,
  scopeVars: Record<string, Val>,
  lookups: ResolvedLookups,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const def of model.tables ?? []) {
    const evaluated = evalTableRows(def, rows[def.key] ?? [], scopeVars, lookups.tables);
    out[aggregateKey(def.key, "count")] = evaluated.length;
    for (const c of def.columns) {
      if (c.type !== "number") continue;
      out[aggregateKey(def.key, c.key)] = evaluated.reduce((a, r) => a + numOf(r[c.key]), 0);
    }
  }
  return { ...out, ...lineAggregates(rows[LINES] ?? [], linesRead(model)) };
}

/** A line's pieces. A sole line is the whole product: the batch quantity is its quantity, so it
 *  reads 1 and the batches carry the number. */
const piecesOf = (rows: LineRow[], i: number): number => (rows.length === 1 ? 1 : numOf(rows[i]?.Quantity));

/** `lines_count` and `lines_<Field>` (Σ over the lines; a field a line lacks, or holds as a
 *  non-number, reads 0) for each field the model reads. */
export function lineAggregates(rows: LineRow[], fields: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = { [aggregateKey(LINES, "count")]: rows.length };
  for (const f of fields)
    out[aggregateKey(LINES, f)] = rows.reduce((a, r, i) => a + (f === "Quantity" ? piecesOf(rows, i) : numOf(r[f])), 0);
  return out;
}

/** One line's share of a configuration at one batch quantity. `quantity` is what it ships. */
export type LineShare = { index: number; quantity: number; cost: number; price: number };

/**
 * Split one (candidate, batchQty) pair's totals across the lines, by quantity: the joint cost of a
 * merge run cannot be computed per line, only divided, and both totals divide on the same weights
 * so margin reads straight off each line.
 * shortcut: quantity-weighted only; add a split expression when a model needs to weight by area or time.
 */
export function lineSplit(rows: LineRow[], batchQty: number, totals: { cost: number; price: number }): LineShare[] {
  const weights = rows.map((_, i) => piecesOf(rows, i));
  const cost = splitShares(weights, totals.cost);
  const price = splitShares(weights, totals.price);
  return rows.map((_, i) => ({ index: i, quantity: weights[i]! * batchQty, cost: cost[i] ?? 0, price: price[i] ?? 0 }));
}

/**
 * Split one configuration's total across its lines by weight.
 *
 * The joint cost of a merge run cannot be computed per item, only divided, so the configuration
 * total stays authoritative and the lines are derived from it. Largest-remainder to whole cents:
 * the cents rounding drops go to the biggest fractions, so `Σ shares === round(total, 2)`
 * exactly — otherwise the quotation's DocTotal would not match the stored `quotedValue`.
 */
export function splitShares(weights: number[], total: number): number[] {
  if (weights.length === 0) return [];
  let w = weights;
  if (w.reduce((a, b) => a + b, 0) <= 0) w = w.map(() => 1); // nothing to weigh by -> equal split
  const sum = w.reduce((a, b) => a + b, 0);
  const cents = Math.round(total * 100);
  const exact = w.map((x) => (cents * x) / sum);
  const share = exact.map((e) => Math.floor(e));
  let rest = cents - share.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((e, i) => [e - Math.floor(e), i] as const)
    .sort((a, b) => b[0] - a[0]);
  for (const [, i] of byRemainder) {
    if (rest <= 0) break;
    share[i] = share[i]! + 1;
    rest--;
  }
  return share.map((c) => c / 100);
}
