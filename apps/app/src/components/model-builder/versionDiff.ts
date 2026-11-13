import { diffArrays } from "diff";
import { canonicalJson } from "@confire/config-engine";
import type { Section } from "@confire/ui/types.ts";
import type { Row } from "@confire/ui/types.ts";
import { toRecord, withDef, type ModelRow } from "../../features/model/record.ts";
import { MODEL_SECTIONS, modelSections } from "../../features/model/model.ts";
import { paramSections } from "../../features/model/parameter.ts";
import { tableSections } from "../../features/model/table.ts";
import { asCode } from "./lines.ts";
import type { Translate } from "./builderMessages.ts";

// Two versions of a model as rows an auditor reads: tab, item, field, before → after
// (spec 2026-11-13-model-versions-design.md). Generic over the JSON, so a part added to ModelDef
// later is diffed without touching this file; the builder's declarations only lend it words, and a
// path they have no word for still shows, raw — a diff never hides a change.

export type Change = {
  /** the builder tab's label, or the raw top-level key */
  area: string;
  /** the item(s) the field sits in, outermost first, joined " › " */
  item?: string;
  /** the builder's label for the field, or its path */
  field: string;
  /** indices and keys as [], e.g. "parameters[].defaultExpr" */
  path: string;
  kind: "added" | "removed" | "changed" | "moved";
  before?: string;
  after?: string;
};

export type Labels = { areas: Record<string, string>; fields: Record<string, string>; yes: string; no: string };

/** A top-level key of the diffed record → the builder tab it is edited on. */
export const AREA_OF: Record<string, keyof typeof MODEL_SECTIONS> = {
  name: "settings", description: "settings", instructions: "settings", batchDefaults: "settings",
  pricing: "settings", portal: "settings", portalPricing: "settings",
  parameters: "params", computed: "params", structure: "params", tables: "params", visuals: "params",
  constraints: "rules", bom: "outputs", routing: "outputs", history: "history",
};

/** The words for `modelChanges`, gathered from the builder's own declarations. */
export function diffLabels(t: Translate): Labels {
  const fields: Record<string, string> = {};
  const add = (prefix: string, list?: { key: string; label?: string }[]) => {
    for (const f of list ?? []) if (f.label) fields[prefix + f.key] = f.label;
  };
  const walk = (prefix: string, blocks: Pick<Section, "fields" | "groups" | "table" | "subsections">[]) => {
    for (const b of blocks) {
      add(prefix, b.fields);
      for (const g of b.groups ?? []) add(prefix, g.fields);
      if (b.table) add(`${prefix}${b.table.key}[].`, b.table.columns);
      walk(prefix, b.subsections ?? []);
    }
  };
  const model = modelSections(t);
  walk("", model);
  walk("parameters[].", paramSections(t));
  walk("tables[].", [...tableSections(t, "calc"), ...tableSections(t, "items")]);
  // The line tables' columns live in their component; these are the same words.
  Object.assign(fields, {
    "bom[].itemCode": t("MODEL_ITEM"), "bom[].condition": t("MODEL_CONDITION"), "bom[].qty": t("MODEL_QTY_PER"),
    "routing[].resource": t("MODEL_RESOURCE"), "routing[].runMinPerUnit": t("MODEL_RUN"), "routing[].ratePerHour": t("MODEL_RATE"),
    "constraints[].kind": t("MODEL_TYPE"),
    "parameters[]": t("MODEL_SECTION_PARAMS"), "constraints[]": t("MODEL_EXPR_CONSTRAINTS"),
    "bom[]": t("MODEL_BOM"), "routing[]": t("MODEL_ROUTING"), "history.mappings[]": t("MODEL_MAPPINGS"),
  });
  return { areas: Object.fromEntries(model.map((s) => [s.id, s.label])), fields, yes: t("MODEL_YES"), no: t("MODEL_NO") };
}

type Obj = Record<string, unknown>;
type State = "added" | "removed" | "changed";
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const keyed = (list: unknown[]): list is (Obj & { key: string })[] => list.every((x) => isObj(x) && typeof x.key === "string");

/** A keyed item by its label or title and key, else its key. */
function itemName(x: Obj & { key: string }): string {
  const l = x.label ?? x.title;
  return typeof l === "string" && l.trim() ? `${l} (${x.key})` : x.key;
}

/** A keyless line by its 1-based position, and its item code where it names one. */
function lineName(x: unknown, at: number): string {
  const code = isObj(x) && typeof x.itemCode === "string" ? x.itemCode : undefined;
  return code ? `#${at + 1} · ${asCode(code) ?? code}` : `#${at + 1}`;
}

/** `modelChanges`' one rule for showing a value; empty — "", null, absent, [] — is undefined. */
function format(v: unknown, l: Labels): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "boolean") return v ? l.yes : l.no;
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v) && v.every((x) => !isObj(x) && !Array.isArray(x))) return v.length ? v.map(String).join(", ") : undefined;
  return canonicalJson(v);
}

/** What turns `before` into `after`, field by field, in the builder's words. */
export function modelChanges(before: ModelRow, after: ModelRow, labels: Labels): Change[] {
  const out: Change[] = [];
  // An item's fields in the order the builder declares them; jsonb hands keys back shortest first.
  const order = new Map(Object.keys(labels.fields).map((k, i) => [k, i]));
  const flat = (r: ModelRow): Obj => ({ ...r.definition, portal: r.portal, portalPricing: r.portalPricing });

  const push = (path: string, items: string[], c: Pick<Change, "kind" | "before" | "after">) => {
    const top = path.split(/[.[]/)[0]!;
    const area = AREA_OF[top];
    out.push({
      area: (area && labels.areas[area]) || top,
      ...(items.length ? { item: items.join(" › ") } : {}),
      field: labels.fields[path] ?? path,
      path,
      kind: c.kind,
      ...(c.before === undefined ? {} : { before: c.before }),
      ...(c.after === undefined ? {} : { after: c.after }),
    });
  };

  const walk = (a: unknown, b: unknown, path: string, items: string[], state: State): void => {
    if (canonicalJson(a) === canonicalJson(b)) return;
    const present = [a, b].filter((x) => x !== undefined && x !== null);
    if (present.length && present.every(Array.isArray)) {
      const A = (Array.isArray(a) ? a : []) as unknown[], B = (Array.isArray(b) ? b : []) as unknown[];
      if (keyed(A) && keyed(B) && A.length + B.length) return walkKeyed(A, B, path, items, state);
      if ([...A, ...B].length && [...A, ...B].every(isObj)) return walkLines(A, B, path, items, state);
    } else if (present.length && present.every(isObj)) {
      const A = (a ?? {}) as Obj, B = (b ?? {}) as Obj;
      const at = (k: string) => order.get(path ? `${path}.${k}` : k) ?? order.size;
      for (const k of [...new Set([...Object.keys(B), ...Object.keys(A)])].sort((x, y) => at(x) - at(y))) {
        // A top-level part that is new or gone counts as added/removed, like an item.
        const st = path === "" && A[k] === undefined ? "added" : path === "" && B[k] === undefined ? "removed" : state;
        walk(A[k], B[k], path ? `${path}.${k}` : k, items, st);
      }
      return;
    }
    const fa = format(a, labels), fb = format(b, labels);
    if (fa !== fb) push(path, items, { kind: state, before: fa, after: fb });
  };

  // Matched by key, as diffModel does: an insertion above an item is not a change of it.
  const walkKeyed = (A: (Obj & { key: string })[], B: (Obj & { key: string })[], path: string, items: string[], state: State) => {
    const inA = new Map(A.map((x) => [x.key, x])), inB = new Map(B.map((x) => [x.key, x]));
    for (const x of B) walk(inA.get(x.key), x, `${path}[]`, [...items, itemName(x)], inA.has(x.key) ? state : "added");
    for (const x of A) if (!inB.has(x.key)) walk(x, undefined, `${path}[]`, [...items, itemName(x)], "removed");
    const kept = (l: { key: string }[], other: Map<string, unknown>) => l.filter((x) => other.has(x.key)).map((x) => x.key).join(",");
    if (kept(A, inB) !== kept(B, inA))
      push(`${path}[]`, items, { kind: "moved", before: A.map((x) => x.key).join(", "), after: B.map((x) => x.key).join(", ") });
  };

  // Keyless lines aligned by content; a removed run right before an added run is the same lines
  // edited, paired in order, so an edited line reads as its changed fields.
  const walkLines = (A: unknown[], B: unknown[], path: string, items: string[], state: State) => {
    const parts = diffArrays(A, B, { comparator: (x, y) => canonicalJson(x) === canonicalJson(y) });
    let ia = 0, ib = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (!p.added && !p.removed) { ia += p.count; ib += p.count; continue; }
      const next = p.removed && parts[i + 1]?.added ? parts[++i]! : undefined;
      const gone = p.removed ? p.value : [], come = p.added ? p.value : next?.value ?? [];
      for (let j = 0; j < Math.max(gone.length, come.length); j++) {
        const x = gone[j], y = come[j];
        const name = y !== undefined ? lineName(y, ib + j) : lineName(x, ia + j);
        walk(x, y, `${path}[]`, [...items, name], x === undefined ? "added" : y === undefined ? "removed" : state);
      }
      ia += gone.length; ib += come.length;
    }
  };

  walk(flat(before), flat(after), "", [], "changed");
  return out;
}

/** Why restoring `target` cannot go ahead, or null. `loaded` is the builder's record as loaded or
 *  last saved (its baseline), which a restore is diffed against: once a newer version was stored
 *  elsewhere ("stale"), that diff would keep the newer edits and still be labelled a restore; and a
 *  version that is already the model ("same") changes nothing, so its label would land on a later
 *  save. Compared as records, so the record's own ordering (rules before tables) is no difference. */
export function restoreBlock(loaded: Row, newest: ModelRow, target: ModelRow): "stale" | "same" | null {
  if (canonicalJson(loaded) !== canonicalJson(toRecord(newest))) return "stale";
  if (canonicalJson(withDef(() => target.definition)(loaded)) === canonicalJson(loaded)) return "same";
  return null;
}

