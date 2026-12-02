import { sql, type SQL } from "drizzle-orm";
import {
  canEdit, configuration, LIFECYCLES, lifecycleOf, stepColor, stepInfo, stepState,
  type Lifecycle, type LifecycleKind, type StepColor, type StepKey, type StepState,
} from "@confire/db";

// The SQL twin of a pure lifecycle rule (@confire/db/lifecycle): one CASE over (request or not, step) whose
// every branch's value the rule itself decided — today's nextSql pattern. A list's pseudo-fields (outcome,
// turn, the portal's next) filter and sort in SQL, and can never disagree with what the page shows from the
// same rule. Each step is judged on its lifecycle with Beas on: no rule's answer for a step depends on
// whether the Beas steps are active, so one CASE serves every workspace.

type Rule<T> = (lc: Lifecycle, step: StepKey) => T | null;

const ALL: Record<LifecycleKind, Lifecycle> = { request: lifecycleOf(true, { beas: true }), internal: lifecycleOf(false, { beas: true }) };

/** An internal configuration staff may edit — and so quote, or delete (rule 4). */
export const staffEditable = (r: { step: string }): boolean => canEdit(ALL.internal, r.step, "staff");

const lit = (v: string | number | null): SQL => (v === null ? sql`null` : typeof v === "number" ? sql`${v}::int` : sql`${v}::text`);

/** `rule` over every step of both lifecycles, as one SQL expression on `configuration`. */
export function perStepSql<T extends string | number>(rule: Rule<T>): SQL<T | null> {
  const whens: SQL[] = [];
  for (const kind of ["request", "internal"] as const) {
    const portal = kind === "request" ? sql`is not null` : sql`is null`;
    for (const s of LIFECYCLES[kind])
      whens.push(sql`when ${configuration.portalCardCode} ${portal} and ${configuration.step} = ${s.key} then ${lit(rule(ALL[kind], s.key))}`);
  }
  return sql<T | null>`(case ${sql.join(whens, sql` `)} end)`;
}

/** Every list's step columns: the step key and the pseudo-fields views filter on — `outcome` (Open = the
 *  step's outcome is open), `turn` (staff | client) — plus `inStep`, whole days in the step. */
export function stepFields() {
  return {
    step: { col: configuration.step, kind: "enum" as const },
    outcome: { col: perStepSql((lc, step) => stepInfo(lc, step)?.outcome ?? null), kind: "enum" as const },
    turn: { col: perStepSql((lc, step) => stepInfo(lc, step)?.turn ?? null), kind: "enum" as const },
    inStep: { col: sql<number>`floor(extract(epoch from (now() - ${configuration.stepAt})) / 86400)::int`, kind: "number" as const },
    /** on its lifecycle's first step (a draft) */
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
export const stepViewOf = (r: { step: string; portal: boolean }): StepView =>
  ({ key: r.step, state: stepState(r.portal ? ALL.request : ALL.internal, r.step), color: stepColor(r.step) });
