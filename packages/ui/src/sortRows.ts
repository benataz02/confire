/** A grid's sort, done in the browser over rows that are all loaded (the Grid only asks for it). */
export function sortRows<T extends Record<string, unknown>>(rows: T[], by: { field: string; direction: "asc" | "desc" }[]): T[] {
  if (!by.length) return rows;
  return [...rows].sort((a, b) => {
    for (const s of by) {
      const x = a[s.field], y = b[s.field];
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true });
      if (c) return s.direction === "desc" ? -c : c;
    }
    return 0;
  });
}
