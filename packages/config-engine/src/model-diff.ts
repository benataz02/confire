import { asCode } from "./dsl";
import type { ModelDef } from "./model";
import { canonicalJson } from "./model-patch";

// Two versions of a model as rows an auditor reads: tab, item, field, before → after (specs
// 2026-11-13-model-versions-design.md and -model-assistant-design.md §2). The one diff of model
// versions: the builder's Versions page passes the words of its declarations, the assistant passes
// none and words the tab ids and paths itself. Generic over the JSON, so a part added to ModelDef
// later is diffed without touching this file; a path with no word still shows, raw — a diff never
// hides a change.

/** The builder's tabs, by id. */
export type ModelArea = "settings" | "params" | "rules" | "outputs" | "history";

export type Change = {
  /** the builder tab's label, its id without labels, or the raw top-level key */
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

/** A version as `models.version` answers it: the definition and the portal columns beside it. */
export type ModelSnapshot = { definition: ModelDef; portal?: boolean; portalPricing?: string };

/** A top-level key of the diffed snapshot → the builder tab it is edited on. */
export const AREA_OF: Record<string, ModelArea> = {
  name: "settings", description: "settings", instructions: "settings", batchDefaults: "settings",
  pricing: "settings", portal: "settings", portalPricing: "settings",
  parameters: "params", computed: "params", structure: "params", tables: "params", visuals: "params",
  constraints: "rules", bom: "outputs", routing: "outputs", history: "history",
};

/** No words: tab ids, paths, and booleans as JSON writes them. */
const RAW: Labels = { areas: {}, fields: {}, yes: "true", no: "false" };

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

type Run = { kind: "same" | "removed" | "added"; count: number };

/** How `b` follows from `a` as runs of kept, removed and added lines: a longest common subsequence.
 *  ponytail: O(n·m) table over one list's lines — a model's BOM/routing is tens of lines. */
function runs(a: string[], b: string[]): Run[] {
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Run[] = [];
  const push = (kind: Run["kind"]) => {
    const last = out.at(-1);
    if (last?.kind === kind) last.count++; else out.push({ kind, count: 1 });
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { push("same"); i++; j++; }
    else if (j >= b.length || (i < a.length && L[i + 1]![j]! >= L[i]![j + 1]!)) { push("removed"); i++; }
    else { push("added"); j++; }
  }
  return out;
}

/** What turns `before` into `after`, field by field — in the builder's words when given them. */
export function modelChanges(before: ModelSnapshot, after: ModelSnapshot, labels: Labels = RAW): Change[] {
  const out: Change[] = [];
  // An item's fields in the order the builder declares them; jsonb hands keys back shortest first.
  const order = new Map(Object.keys(labels.fields).map((k, i) => [k, i]));
  const flat = (s: ModelSnapshot): Obj => ({ ...s.definition, portal: s.portal, portalPricing: s.portalPricing });

  const push = (path: string, items: string[], c: Pick<Change, "kind" | "before" | "after">) => {
    const top = path.split(/[.[]/)[0]!;
    const area = AREA_OF[top];
    out.push({
      area: (area && (labels.areas[area] ?? area)) || top,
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
    const parts = runs(A.map(canonicalJson), B.map(canonicalJson));
    let ia = 0, ib = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (p.kind === "same") { ia += p.count; ib += p.count; continue; }
      const next = p.kind === "removed" && parts[i + 1]?.kind === "added" ? parts[++i]! : undefined;
      const gone = p.kind === "removed" ? A.slice(ia, ia + p.count) : [];
      const come = p.kind === "added" ? B.slice(ib, ib + p.count) : next ? B.slice(ib, ib + next.count) : [];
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
