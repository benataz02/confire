import { canDrop, FIXED_STEPS, newStepKey, type FixedStepKey, type PipelineStep } from "@confire/db/pipeline";

// The canvas's edits, pure: what the "+" on a line may insert there, and the inserts themselves.

const RANK = new Map(FIXED_STEPS.map((f, i) => [f.key, i]));

/** Fixed steps the pipeline lacks that may go in at `at` (before steps[at]; steps.length = the end):
 *  catalog order kept, never first, the Beas ones only with Beas. */
export function fixedAt(steps: PipelineStep[], at: number, beas: boolean): FixedStepKey[] {
  return FIXED_STEPS.filter((f) => (beas || f.needs !== "beas") && !steps.some((s) => s.fixed === f.key)).map((f) => f.key)
    .filter((key) => {
      if (at === 0) return false;
      const next = [...steps.slice(0, at), { key, fixed: key }, ...steps.slice(at)];
      const ranks = next.flatMap((s) => (s.fixed ? [RANK.get(s.fixed)!] : []));
      return ranks.every((r, i) => i === 0 || r > ranks[i - 1]!);
    });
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
  return canDrop(steps, i, i + by) ? moveTo(steps, i, i + by) : null;
}

const moveTo = (steps: PipelineStep[], from: number, to: number) => {
  const next = [...steps];
  const [s] = next.splice(from, 1);
  next.splice(to, 0, s!);
  return next;
};
