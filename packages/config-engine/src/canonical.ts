// Apart from model-patch.ts (zod) so the assistant's shell state on every staff page does not bring zod.

/** JSON with object keys sorted and `undefined` dropped. Postgres reorders jsonb keys and a spread
 *  reorders them too, so plain JSON.stringify would call an untouched item changed. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}
