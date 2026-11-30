import { newStepKey, outcomeOf, type DealOutcome, type DealStep } from "@confire/db/crm";

// The pipeline canvas's edits as pure functions over the step list (CRM spec 2026-11-23 §5.3). The canvas
// draws two groups — the chain (open and won steps, in list order) and the lost exits under it — so every
// move stays inside its group; the list keeps one order, the chain's steps first.

export const isLost = (s: DealStep) => outcomeOf(s) === "lost";
export const chainOf = (steps: readonly DealStep[]) => steps.filter((s) => !isLost(s));
export const lostOf = (steps: readonly DealStep[]) => steps.filter(isLost);

/** The chain, then the lost exits: the stored order. */
const join = (chain: DealStep[], lost: DealStep[]) => [...chain, ...lost];

/** Insert a new step: open or won after `after` in the chain (null = at its start); lost at the end of the
 *  lost row. Answers the list and the new step's key. */
export function addStep(steps: readonly DealStep[], after: string | null, outcome: DealOutcome, label: string): { steps: DealStep[]; key: string } {
  const key = newStepKey(steps);
  const step: DealStep = { key, label, ...(outcome === "open" ? {} : { outcome }) };
  const chain = chainOf(steps);
  const lost = lostOf(steps);
  if (outcome === "lost") return { steps: join(chain, [...lost, step]), key };
  const at = after === null ? 0 : chain.findIndex((s) => s.key === after) + 1;
  return { steps: join([...chain.slice(0, at), step, ...chain.slice(at)], lost), key };
}

/** One place left (-1) or right (+1) inside its group; at an end, unchanged. */
export function shiftStep(steps: readonly DealStep[], key: string, dir: -1 | 1): DealStep[] {
  const group = (s: DealStep) => (isLost(s) ? lostOf(steps) : chainOf(steps));
  const self = steps.find((s) => s.key === key);
  if (!self) return [...steps];
  const g = group(self);
  const i = g.findIndex((s) => s.key === key);
  const j = i + dir;
  if (j < 0 || j >= g.length) return [...steps];
  const next = [...g];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return isLost(self) ? join(chainOf(steps), next) : join(next, lostOf(steps));
}

/** Drag: `key` lands just before `before`, when both are in the same group; otherwise unchanged. */
export function dropBefore(steps: readonly DealStep[], key: string, before: string): DealStep[] {
  const a = steps.find((s) => s.key === key);
  const b = steps.find((s) => s.key === before);
  if (!a || !b || a === b || isLost(a) !== isLost(b)) return [...steps];
  const g = (isLost(a) ? lostOf(steps) : chainOf(steps)).filter((s) => s.key !== key);
  g.splice(g.findIndex((s) => s.key === before), 0, a);
  return isLost(a) ? join(chainOf(steps), g) : join(g, lostOf(steps));
}

/** A step's settings changed. Turning a step lost (or back) moves it to its new group's end. */
export function patchStep(steps: readonly DealStep[], key: string, patch: Partial<DealStep>): DealStep[] {
  const cur = steps.find((s) => s.key === key);
  if (!cur) return [...steps];
  const merged: DealStep = { ...cur, ...patch };
  for (const k of Object.keys(merged) as (keyof DealStep)[]) if (merged[k] === undefined) delete merged[k];
  if (merged.outcome === "open") delete merged.outcome;
  if (isLost(merged) === isLost(cur)) return steps.map((s) => (s.key === key ? merged : s));
  const rest = steps.filter((s) => s.key !== key);
  return isLost(merged) ? join(chainOf(rest), [...lostOf(rest), merged]) : join([...chainOf(rest), merged], lostOf(rest));
}

export const removeStep = (steps: readonly DealStep[], key: string): DealStep[] => steps.filter((s) => s.key !== key);
