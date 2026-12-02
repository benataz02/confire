import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { configuration, type ValueSource } from "@confire/db";
import {
  EntriesZ, PRICE_COL, QTY_COL, TableRowsZ,
  type Entries, type ModelDef, type Param, type TableDef, type TableRows, type Val,
} from "@confire/config-engine";
import type { Side } from "../lifecycle/lifecycle.ts";
import { t } from "../platform/i18n/index.ts";

// One edit to a configuration's engine inputs, as both processes take it: the fields that changed
// and nothing else. Validated against the model before anything is written, then merged in SQL so
// two writers editing different fields (a browser tab and an MCP session) never overwrite each other.

export const PatchZ = {
  set: EntriesZ.optional()
    .describe("Parameter values to write, by parameter key: a number, a string, a boolean, null, or a list of strings for a multi-select. Keys not named are left alone."),
  unset: z.array(z.string()).optional()
    .describe("Parameter keys to clear, so the field is open again (null is a value, so clearing needs its own list)."),
  batches: z.array(z.number().int().min(1)).max(50).optional()
    .describe("The batch quantities to price, as the whole list."),
  tables: TableRowsZ.optional()
    .describe("Each changed table's full rows, by table key. A table not named is left alone."),
};

/** Where a written value came from (assistant spec §4.7): the exact text read off a file, or the
 *  user's own words in a chat. */
const SourceZ = z.union([
  z.object({
    file: z.string().min(1).describe("The file's name"),
    page: z.number().int().nullable().describe("The page it was read on, or null for an image"),
    quote: z.string().min(1).describe("The exact text read"),
  }),
  z.object({ chat: z.string().min(1).describe("The user's own words, as they wrote them") }),
]);
export const SourcesZ = z.record(z.string(), SourceZ);

export type InputPatch = { set?: Entries; unset?: string[]; batches?: number[]; tables?: TableRows };

/** Does the patch touch what the engine reads? Then it empties the calculation in the same write. */
export const touchesEngine = (p: InputPatch): boolean =>
  Object.keys(p.set ?? {}).length > 0 || (p.unset?.length ?? 0) > 0 || p.batches !== undefined
  || Object.keys(p.tables ?? {}).length > 0;

const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const TYPE_TEXT = { string: "TYPE_STRING", number: "TYPE_NUMBER", boolean: "TYPE_BOOLEAN" } as const;
const expects = (type: keyof typeof TYPE_TEXT) => t("PATCH_EXPECTS", t(TYPE_TEXT[type]));

/** Why a parameter refuses this value, or null. A value outside the field's options is not refused:
 *  options depend on other fields and on the cache, so the view reports it instead (`not_an_option`).
 *  Which is also why an options field takes any scalar — its options carry their own types. */
function paramProblem(p: Param, v: Val | undefined): string | null {
  if (p.readonly) return t("PATCH_READ_ONLY");
  if (v === undefined) return null; // an unset
  if (p.ui === "multicombo") return strings(v) || v === null ? null : t("PATCH_EXPECTS_LIST");
  if (!scalar(v)) return expects(p.type);
  if (v === null || p.domain?.kind === "options") return null;
  return typeof v === p.type ? null : expects(p.type);
}

/** Why a table cell refuses this value, or null. External: the client types the declared input and
 *  option cells — a formula typed over is a salesperson's override, and a typed unit price is a
 *  salesperson's price. */
function cellProblem(def: TableDef, key: string, v: Val, side: Side): string | null {
  if (key === PRICE_COL && def.role === "items") {
    if (side === "external") return t("PATCH_SET_BY_SUPPLIER");
    return v === null || (typeof v === "number" && v >= 0) ? null : t("PATCH_EXPECTS_PRICE");
  }
  const c = def.columns.find((x) => x.key === key);
  if (!c) return t("PATCH_NOT_A_COLUMN");
  if (c.cell.kind === "formula" && side === "external") return t("PATCH_COMPUTED");
  if (v === null) return null;
  if (c.cell.kind === "options") return scalar(v) || strings(v) ? null : expects(c.type);
  return typeof v === c.type ? null : expects(c.type);
}

/**
 * Every problem with a patch, by field, so a refusal can name them all at once and a client can
 * correct itself: a key that is not a parameter, a read-only parameter, a value of the wrong type,
 * a table or a column the model does not declare. Empty = accept.
 */
export function patchProblems(model: ModelDef, patch: InputPatch, side: Side): string[] {
  const params = new Map(model.parameters.map((p) => [p.key, p]));
  const defs = new Map((model.tables ?? []).map((t) => [t.key, t]));
  const out: string[] = [];
  const field = (key: string, v: Val | undefined) => {
    const p = params.get(key);
    const problem = p ? paramProblem(p, v) : t("PATCH_NOT_A_FIELD");
    if (problem) out.push(`${key}: ${problem}`);
  };
  for (const [k, v] of Object.entries(patch.set ?? {})) field(k, v);
  for (const k of patch.unset ?? []) field(k, undefined);
  for (const [key, rows] of Object.entries(patch.tables ?? {})) {
    const def = defs.get(key);
    if (!def) { out.push(`${key}: ${t("PATCH_NOT_A_TABLE")}`); continue; }
    const seen = new Set<string>();
    for (const r of rows)
      for (const [col, v] of Object.entries(r)) {
        const problem = cellProblem(def, col, v, side);
        const msg = problem && `${def.title || key} → ${col}: ${problem}`;
        if (msg && !seen.has(msg)) { seen.add(msg); out.push(msg); }
      }
  }
  return out;
}

/** An items row's quantity is 1 until someone types another: a new line, a pasted one, one the
 *  assistant writes without it. Fills the patch's rows in place, before the write. */
export function defaultQuantities(model: ModelDef, patch: InputPatch): void {
  for (const t of model.tables ?? [])
    if (t.role === "items") for (const r of patch.tables?.[t.key] ?? []) r[QTY_COL] ??= 1;
}

/**
 * The patch as UPDATE columns that merge in SQL: `entries = (entries || set) - unset…`,
 * `tables = tables || tables`. A key in both `set` and `unset` ends up cleared.
 *
 * ponytail: tables are replaced per table, not per cell — rows have no identity to merge on, so a
 * client's edit to a table drops a salesperson's overrides in it. Per-row patches once rows get ids.
 */
export function patchColumns(
  p: InputPatch, sources?: Record<string, ValueSource>, other: Record<string, unknown> = {},
): { entries?: SQL; tables?: SQL; batches?: number[]; sources?: SQL } {
  const out: { entries?: SQL; tables?: SQL; batches?: number[]; sources?: SQL } = {};
  if (Object.keys(p.set ?? {}).length || p.unset?.length) {
    // `jsonb - text` once per key: drizzle spreads an array parameter into a list, so a text[] would
    // not survive as one parameter.
    out.entries = sql`(${configuration.entries} || ${JSON.stringify(p.set ?? {})}::jsonb)${sql.join((p.unset ?? []).map((k) => sql` - ${k}::text`))}`;
  }
  if (Object.keys(p.tables ?? {}).length) out.tables = sql`${configuration.tables} || ${JSON.stringify(p.tables)}::jsonb`;
  if (p.batches !== undefined) out.batches = p.batches;
  // Provenance moves with the values in the same statement: a written key with a source stores
  // { value, source }, and one without (a human edit, the portal's included) drops its marker.
  const written = writtenOf(p, other);
  const dropped = [...(p.unset ?? []), ...Object.keys(written).filter((k) => !sources?.[k])];
  const fresh = Object.fromEntries(
    Object.entries(written).filter(([k]) => sources?.[k] && !p.unset?.includes(k)).map(([k, value]) => [k, { value, source: sources![k] }]),
  );
  if (dropped.length || Object.keys(fresh).length)
    out.sources = sql`(${configuration.sources} || ${JSON.stringify(fresh)}::jsonb)${sql.join(dropped.map((k) => sql` - ${k}::text`))}`;
  return out;
}

/** What a patch writes, by the key its source is filed under: parameters and tables by their key,
 *  the batch quantities as `batches`, and `other` (calculate's customer) as given. */
export function writtenOf(p: InputPatch, other: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...p.set, ...p.tables, ...(p.batches !== undefined ? { batches: p.batches } : {}), ...other,
  };
}
