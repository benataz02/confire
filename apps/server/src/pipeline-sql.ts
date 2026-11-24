import { eq, sql, type SQL } from "drizzle-orm";
import { activeSteps, configuration, db, pipeline, sapConnection, stepInfo, stepState, type PipelineStep, type StepState } from "@confire/db";

// The SQL twin of a pure pipeline rule (@confire/db/pipeline): one CASE over (pipeline_id, step[, portal])
// whose every branch's value the rule itself decided — today's nextSql pattern, per tenant. A list's
// pseudo-fields (outcome, turn, stalled, the portal's next) filter and sort in SQL, and can never
// disagree with what the page shows from the same rule.
// ponytail: one branch per active step of each of the tenant's pipelines (two-ish pipelines, ~10 steps);
//           a stored column if a tenant ever defines dozens.

type Rule<T> = (steps: PipelineStep[], step: string, portal: boolean) => T | null;

/** The tenant's pipelines as the rules read them: active steps only (Beas or not). */
export async function tenantPipelines(tenantId: string) {
  const rows = await db.select({ id: pipeline.id, name: pipeline.name, steps: pipeline.steps, beas: sapConnection.beas })
    .from(pipeline).leftJoin(sapConnection, eq(sapConnection.tenantId, pipeline.tenantId))
    .where(eq(pipeline.tenantId, tenantId));
  return rows.map((r) => ({ id: r.id, name: r.name, all: r.steps, steps: activeSteps(r.steps, { beas: r.beas ?? false }) }));
}
export type TenantPipelines = Awaited<ReturnType<typeof tenantPipelines>>;

const lit = (v: string | number | null): SQL => (v === null ? sql`null` : typeof v === "number" ? sql`${v}::int` : sql`${v}::text`);

/** `rule` over every (pipeline, step, portal) of `pipelines`, as one SQL expression on `configuration`. */
export function perStepSql<T extends string | number>(pipelines: TenantPipelines, rule: Rule<T>): SQL<T | null> {
  const whens: SQL[] = [];
  for (const p of pipelines) {
    for (const s of p.steps) {
      const onPortal = rule(p.steps, s.key, true), internal = rule(p.steps, s.key, false);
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
      col: sql<string>`case when ${configuration.stepAt} + make_interval(days => ${days}) < now() then 'yes' else 'no' end`,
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

export type StepView = { key: string; label: string | null; state: StepState; stalled: boolean };

/** A row's step as every list and card draws it: the admin's label (else the key, translated by the
 *  app), its colour, and whether it is stalled. */
export function stepViewOf(pipelines: TenantPipelines, r: { pipelineId: string; step: string; portal: boolean; stepAt: Date }): StepView {
  const steps = pipelines.find((p) => p.id === r.pipelineId)?.all ?? [];
  const s = steps.find((x) => x.key === r.step);
  const stall = s?.stallDays;
  return {
    key: r.step, label: s?.label ?? null, state: stepState(steps, { step: r.step, portal: r.portal }),
    stalled: stall !== undefined && r.stepAt.getTime() + stall * 86_400_000 < Date.now(),
  };
}
