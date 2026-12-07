import { eq, isNotNull, or, sql, type SQL } from "drizzle-orm";
import {
  LIFECYCLE, lifecycleOf, quotation, stepColor, stepInfo, stepState,
  type Lifecycle, type StepColor, type StepKey, type StepState,
} from "@confire/db";

// The SQL twin of a pure lifecycle rule (@confire/db/lifecycle): one CASE over the quotation's step whose every
// branch's value the rule itself decided. A list's pseudo-fields (outcome, turn) filter and sort in SQL, and can
// never disagree with what the page shows from the same rule. Each step is judged on the lifecycle with Beas on:
// no rule's answer for a step depends on whether the Beas steps are active, so one CASE serves every workspace.

/** The quotations Confire lists — the board, the home figures, a deal's, a report's: drafts, and sides posted in
 *  `company`, the agent's (a DocEntry means nothing in another). With no company named, drafts only. */
export const listedIn = (company: string | null): SQL =>
  company ? or(isNotNull(quotation.draft), eq(quotation.b1Company, company))! : isNotNull(quotation.draft);

type Rule<T> = (lc: Lifecycle, step: StepKey) => T | null;

const ALL = lifecycleOf({ beas: true });

const lit = (v: string | number | null): SQL => (v === null ? sql`null` : typeof v === "number" ? sql`${v}::int` : sql`${v}::text`);

/** `rule` over every step, as one SQL expression on `quotation`. */
export function perStepSql<T extends string | number>(rule: Rule<T>): SQL<T | null> {
  const whens = LIFECYCLE.map((s) => sql`when ${s.key} then ${lit(rule(ALL, s.key))}`);
  return sql<T | null>`(case ${quotation.step} ${sql.join(whens, sql` `)} end)`;
}

/** Every list's step columns: the step key and the pseudo-fields views filter on — `outcome` (Open = the
 *  step's outcome is open), `turn` (staff | client) — plus `inStep`, whole days in the step. */
export function stepFields() {
  return {
    step: { col: quotation.step, kind: "enum" as const },
    outcome: { col: perStepSql((lc, step) => stepInfo(lc, step)?.outcome ?? null), kind: "enum" as const },
    turn: { col: perStepSql((lc, step) => stepInfo(lc, step)?.turn ?? null), kind: "enum" as const },
    inStep: { col: sql<number>`floor(extract(epoch from (now() - ${quotation.stepAt})) / 86400)::int`, kind: "number" as const },
    /** a draft */
    first: { col: perStepSql((lc, step) => (lc.steps[0]?.key === step ? "yes" : "no")), kind: "enum" as const },
    /** a custom step that is staff's open move: the home's "waiting on us" */
    ours: {
      col: perStepSql((lc, step) => {
        const s = stepInfo(lc, step);
        return s && !s.fixed && s.turn === "staff" && s.outcome === "open" ? "yes" : "no";
      }),
      kind: "enum" as const,
    },
  };
}

export type StepView = { key: string; state: StepState; color: StepColor };

/** A row's step as every list and card draws it: the key (the app translates it), its state and colour. */
export const stepViewOf = (r: { step: string }): StepView =>
  ({ key: r.step, state: stepState(ALL, r.step), color: stepColor(r.step) });
