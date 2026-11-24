import { FIXED_STEPS, type PipelineStep } from "@confire/db/pipeline";

// The canvas's geometry (pipelines spec §5.7), pure: nothing about positions is stored, the step list is
// the layout. Columns are grid cells (the canvas multiplies them out); row 0 is the main chain, row 1
// the exits: the lost steps under its start, `reclamation` under what it hangs off.

export type Placed = { key: string; col: number; dimmed: boolean };
export type Layout = { main: Placed[]; lost: Placed[]; reclamation: (Placed & { joins: string[] }) | null };

const BEAS = new Set(FIXED_STEPS.filter((f) => f.needs === "beas").map((f) => f.key));

/** `beas`: the workspace has it — without, the Beas steps keep their place, dimmed ("needs Beas"). */
export function layoutOf(steps: PipelineStep[], beas: boolean): Layout {
  const dimmed = (s: PipelineStep) => !beas && !!s.fixed && BEAS.has(s.fixed);
  const main = steps.filter((s) => s.fixed !== "reclamation" && (s.fixed || s.outcome !== "lost"))
    .map((s, col) => ({ key: s.key, col, dimmed: dimmed(s) }));
  const lost = steps.filter((s) => !s.fixed && s.outcome === "lost").map((s, col) => ({ key: s.key, col, dimmed: false }));
  const r = steps.find((s) => s.fixed === "reclamation");
  // It opens on an order line and drops back to the furthest document after it: drawn under Delivered and
  // Invoiced when the pipeline has them, else under its order — else (an invalid pipeline mid-edit) under
  // the last node, so its problem still has a node to point at.
  const after = main.filter((n) => n.key === "delivered" || n.key === "invoiced");
  const ordered = main.filter((n) => n.key === "ordered");
  const joins = after.length ? after : ordered.length ? ordered : main.slice(-1);
  const reclamation = r && joins.length
    ? { key: r.key, col: joins.reduce((a, n) => a + n.col, 0) / joins.length, joins: joins.map((n) => n.key), dimmed: dimmed(r) }
    : null;
  return { main, lost, reclamation };
}
