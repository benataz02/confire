import { canonicalJson, type ModelDef, type ModelPatch } from "@confire/config-engine";

// The chat and the model builder (spec 2026-11-13-model-assistant-design.md §5), pure. A model_edit
// the server accepted is applied from the tool call's own input — the patch it checked — and a
// model_restore loads its version through the builder's restore. Only results streamed live reach
// here (ChatView's toolsSeen), so reopening a chat replays nothing.

/** A builder's model as a tool names it: its id, or "new" on /models/new. */
export const targetOf = (h: { id: string | null }): string => h.id ?? "new";

export type ModelAction =
  | { target: string; run: "apply"; patch: ModelPatch }
  | { target: string; run: "restore"; version: number };

/** What a live tool result asks of the builder, or null (a refused edit, any other tool). */
export function modelAction(name: string, input: unknown, output: unknown): ModelAction | null {
  const o = (output ?? {}) as { applied?: unknown; modelId?: unknown; restore?: { modelId?: unknown; version?: unknown } };
  if (name === "model_edit" && o.applied === true && typeof o.modelId === "string")
    return { target: o.modelId, run: "apply", patch: (input as { patch: ModelPatch }).patch };
  if (name === "model_restore" && typeof o.restore?.modelId === "string" && typeof o.restore.version === "number")
    return { target: o.restore.modelId, run: "restore", version: o.restore.version };
  return null;
}

/** The queued actions for `target`, in order, and the rest. */
export function takeQueued<T extends { target: string }>(queue: T[], target: string): [T[], T[]] {
  return [queue.filter((a) => a.target === target), queue.filter((a) => a.target !== target)];
}

const KEYED = new Set(["parameters", "computed", "tables", "visuals"]);
type Keyed = { key: string };

/** What the admin changed in the builder since the patch's base was sent (`expected`) that the patch
 *  also writes: a whole part, or a keyed item it upserts or removes. Laid over anyway, the patch would
 *  overwrite it — a whole `structure` would even drop a group added meanwhile, with its parameters. */
export function conflicts(expected: ModelDef, current: ModelDef, patch: ModelPatch): string[] {
  const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const part = (d: ModelDef, k: string) => (d as Record<string, unknown>)[k];
  const out: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (!KEYED.has(k)) {
      if (!same(part(expected, k), part(current, k))) out.push(k);
      continue;
    }
    const p = v as { upsert?: Keyed[]; remove?: string[] };
    const item = (d: ModelDef, key: string) => ((part(d, k) ?? []) as Keyed[]).find((x) => x.key === key);
    for (const key of [...(p.upsert ?? []).map((x) => x.key), ...(p.remove ?? [])])
      if (!same(item(expected, key), item(current, key))) out.push(`${k}.${key}`);
  }
  return out;
}
