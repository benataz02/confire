import type { QueryClient } from "@tanstack/react-query";
import { allExist, notFoundMessage } from "../cfl/existence.ts";
import type { UiSource } from "../source.tsx";
import type { ListColumn, Row } from "../types.ts";

// EditGrid's checks that need no DOM: what a save runs over a grid's cells (useObjectRecord).

/** Cell errors are keyed `<row index>:<column key>`. */
export const cellKey = (i: number, col: string) => `${i}:${col}`;

/** A cell is editable when the collection is writable and the column itself is (metadata Editable,
 *  not declared readonly). */
export const cellEditable = (c: ListColumn) => !!c.metaEditable && !c.readonly;

/**
 * validateCflCells(): every value-help column's distinct values probed once, every cell holding a
 * missing one marked. A failed probe counts as existing, as everywhere else.
 */
export async function validateCflCells(
  qc: QueryClient, client: UiSource["client"], columns: ListColumn[], rows: Row[],
  t?: (key: string, ...params: Array<string | number>) => string,
): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const c of columns) {
    // A column that takes codes SAP lacks (a configured line's part code, a new part) is never "not found".
    if (!c.cflConfig || c.cflMustExist === false || !cellEditable(c)) continue;
    const cfg = { dialogConfig: c.cflConfig };
    const missing = await allExist(qc, client, cfg, rows.map((r) => r[c.key]));
    rows.forEach((r, i) => {
      if (missing.has(String(r[c.key] ?? "").trim())) errors[cellKey(i, c.key)] = notFoundMessage(cfg, t);
    });
  }
  return errors;
}

