import { applyMove, canDrop, FIXED_STEPS, fixedInOrder, newStepKey, type FixedStepKey, type PipelineStep } from "@confire/db/pipeline";

// The canvas's edits, pure: what the "+" on a line may insert there, and the inserts themselves.

/** Fixed steps the pipeline lacks that may go in at `at` (before steps[at]; steps.length = the end):
 *  catalog order kept, never first, the Beas ones only with Beas. */
export function fixedAt(steps: PipelineStep[], at: number, beas: boolean): FixedStepKey[] {
  if (at === 0) return [];
  return FIXED_STEPS.filter((f) => (beas || f.needs !== "beas") && !steps.some((s) => s.fixed === f.key)).map((f) => f.key)
    .filter((key) => fixedInOrder([...steps.slice(0, at), { key, fixed: key }, ...steps.slice(at)]));
}

export type Insert = { kind: "custom" | "won" | "lost" } | { kind: "fixed"; key: FixedStepKey };

/** The steps with one inserted at `at`, and its key (the canvas selects it). */
export function insertAt(steps: PipelineStep[], at: number, what: Insert, label: string): { steps: PipelineStep[]; key: string } {
  const step: PipelineStep = what.kind === "fixed" ? { key: what.key, fixed: what.key }
    : { key: newStepKey(steps), label, turn: "staff", ...(what.kind === "custom" ? {} : { outcome: what.kind }) };
  return { steps: [...steps.slice(0, at), step, ...steps.slice(at)], key: step.key };
}

/** One step left or right in the list, when canDrop lets it. */
export function nudge(steps: PipelineStep[], key: string, by: -1 | 1): PipelineStep[] | null {
  const i = steps.findIndex((s) => s.key === key);
  return canDrop(steps, i, i + by) ? applyMove(steps, i, i + by) : null;
}
