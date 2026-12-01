import type { LookupRef, ResolvedTable, Val } from "./model";

// Apart from model.ts so a picker (cfl-configs.ts, on the staff app's first page) does not bring zod.

/** Effective key/label columns, by convention for both named sources: 1st column = key, 2nd =
 *  label. A ref that names them explicitly still wins — the builder stopped writing them. */
export function refKeyCols(ref: LookupRef, all: string[] | undefined): { valueCol: string; labelCol?: string } {
  if (ref.source === "manual") return { valueCol: "" };
  return { valueCol: ref.valueCol || (all?.[0] ?? ""), labelCol: ref.labelCol ?? all?.[1] };
}

/** The rows of `t` a ref offers: all of them, or those its `where` keeps. */
export function refRows(ref: LookupRef, t: Pick<ResolvedTable, "columns" | "rows">): Val[][] {
  if (ref.source === "manual" || !ref.where) return t.rows;
  const ci = t.columns.indexOf(ref.where.col);
  const keep = new Set(ref.where.values.map(String));
  return ci < 0 ? [] : t.rows.filter((r) => r[ci] !== null && r[ci] !== undefined && keep.has(String(r[ci])));
}

/** Source columns bound as `<param>_<col>`, the key column included (it is the code an author
 *  sees in the source, so `<param>_<key>` must resolve too); ignores `ref.columns`. */
export function derivedColumns(ref: LookupRef, all: string[] | undefined): string[] {
  if (ref.source === "manual") return [];
  return all ?? [];
}

/** Extra columns shown in pickers; `ref.columns` is the visibility subset. */
export function displayColumns(ref: LookupRef, all: string[] | undefined): string[] {
  if (ref.source === "manual") return [];
  if (ref.columns) return ref.columns;
  return derivedColumns(ref, all);
}
