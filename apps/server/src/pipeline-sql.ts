import { sql, type SQL } from "drizzle-orm";
import { canEdit, configuration, db, stepColor, stepInfo, stepState, type PipelineStep, type StepColor, type StepState } from "@confire/db";
import { loadPipelines } from "./lifecycle.ts";

// The SQL twin of a pure pipeline rule (@confire/db/pipeline): one CASE over (pipeline_id, step[, portal])
// whose every branch's value the rule itself decided — today's nextSql pattern, per tenant. A list's
// pseudo-fields (outcome, turn, stalled, the portal's next) filter and sort in SQL, and can never
// disagree with what the page shows from the same rule.
// Every step of a pipeline gets a branch — a Beas step too without Beas, judged as `at(step)` keeps it — so a
// configuration standing on one never falls out of a filter.
// ponytail: one branch per step of each of the tenant's pipelines (two-ish pipelines, ~10 steps);
//           a stored column if a tenant ever defines dozens.

type Rule<T> = (steps: PipelineStep[], step: string, portal: boolean) => T | null;

/** The tenant's pipelines as the rules read them (lifecycle.ts loadPipelines). */
export const tenantPipelines = (tenantId: string) => loadPipelines(db, tenantId);
export type TenantPipelines = Awaited<ReturnType<typeof tenantPipelines>>;

/** The steps a configuration on (pipelineId, step) is judged against; none for an unknown pipeline. */
export const stepsAt = (pipelines: TenantPipelines, pipelineId: string, step: string): PipelineStep[] =>
  pipelines.find((p) => p.id === pipelineId)?.at(step) ?? [];

/** An internal configuration staff may edit — and so quote, or delete (rule 4). */
export const staffEditable = (pipelines: TenantPipelines, r: { pipelineId: string; step: string }): boolean =>
  canEdit(stepsAt(pipelines, r.pipelineId, r.step), { step: r.step, portal: false }, "staff");

const lit = (v: string | number | null): SQL => (v === null ? sql`null` : typeof v === "number" ? sql`${v}::int` : sql`${v}::text`);

/** `rule` over every (pipeline, step, portal) of `pipelines`, as one SQL expression on `configuration`. */
export function perStepSql<T extends string | number>(pipelines: TenantPipelines, rule: Rule<T>): SQL<T | null> {
  const whens: SQL[] = [];
  for (const p of pipelines) {
    for (const s of p.all) {
      const steps = p.at(s.key);
      const onPortal = rule(steps, s.key, true), internal = rule(steps, s.key, false);
      const at = sql`${configuration.pipelineId} = ${p.id} and ${configuration.step} = ${s.key}`;
      if (onPortal === internal) whens.push(sql`when ${at} then ${lit(onPortal)}`);
      else {
        whens.push(sql`when ${at} and ${configuration.portalCardCode} is not null then ${lit(onPortal)}`);
        whens.push(sql`when ${at} then ${lit(internal)}`);
      }
    }
  }
  return whens.length ? sql<T | null>`(case ${sql.join(whens, sql` `)} end)` : sql<T | null>`null`;
}

const outcomeOf: Rule<string> = (steps, step, portal) => stepInfo(steps, step, portal)?.outcome ?? null;
const turnOf: Rule<string> = (steps, step, portal) => stepInfo(steps, step, portal)?.turn ?? null;
const stallOf: Rule<number> = (steps, step) => steps.find((s) => s.key === step)?.stallDays ?? null;

/** Every list's step columns: the pipeline (by id), the step key, and the pseudo-fields views filter on —
 *  `outcome` (Open = the step's outcome is open), `turn` (staff | client), `stalled` (in the step longer
 *  than its stallDays) — plus `inStep`, whole days in the step. */
export function stepFields(pipelines: TenantPipelines) {
  const days = perStepSql(pipelines, stallOf);
  return {
    pipeline: { col: sql<string>`${configuration.pipelineId}::text`, kind: "enum" as const },
    step: { col: configuration.step, kind: "enum" as const },
    outcome: { col: perStepSql(pipelines, outcomeOf), kind: "enum" as const },
    turn: { col: perStepSql(pipelines, turnOf), kind: "enum" as const },
    stalled: {
      // `::int`: with no stallDays anywhere every branch is a bare null, which Postgres types as text —
      // "function make_interval(days => text) does not exist".
      col: sql<string>`case when ${configuration.stepAt} + make_interval(days => (${days})::int) < now() then 'yes' else 'no' end`,
      kind: "enum" as const,
    },
    inStep: { col: sql<number>`floor(extract(epoch from (now() - ${configuration.stepAt})) / 86400)::int`, kind: "number" as const },
    /** on its pipeline's first step (a draft) */
    first: { col: perStepSql(pipelines, (steps, step) => (steps[0]?.key === step ? "yes" : "no")), kind: "enum" as const },
    /** a custom step that is staff's open move: the home's "waiting on us" */
    ours: {
      col: perStepSql(pipelines, (steps, step, portal) => {
        const s = stepInfo(steps, step, portal);
        return s && !s.fixed && s.turn === "staff" && s.outcome === "open" ? "yes" : "no";
      }),
      kind: "enum" as const,
    },
  };
}

export type StepView = { key: string; label: string | null; state: StepState; color: StepColor; stalled: boolean };

/** A row's step as every list and card draws it: the admin's label (else the key, translated by the
 *  app), its colour, and whether it is stalled. */
export function stepViewOf(pipelines: TenantPipelines, r: { pipelineId: string; step: string; portal: boolean; stepAt: Date }): StepView {
  const steps = pipelines.find((p) => p.id === r.pipelineId)?.all ?? [];
  const s = steps.find((x) => x.key === r.step);
  const stall = s?.stallDays;
  return {
    key: r.step, label: s?.label ?? null, state: stepState(steps, { step: r.step, portal: r.portal }),
    color: stepColor(steps, r.step),
    stalled: stall !== undefined && r.stepAt.getTime() + stall * 86_400_000 < Date.now(),
  };
}
