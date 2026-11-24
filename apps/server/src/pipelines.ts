import { ORPCError } from "@orpc/server";
import { and, count, eq, ne } from "drizzle-orm";
import {
  activeSteps, configuration, db, pipeline, pipelineProblems, sapConnection, SEEDED_PIPELINES, stepInfo,
  type DefaultFor, type PipelineProblem, type PipelineStep,
} from "@confire/db";
import { t } from "./i18n/index.ts";

// A workspace's pipelines (spec 2026-11-23 §5.2): the ONLY writer of `pipeline`. Admins save them through
// Settings → Pipelines; every workspace starts with Requests (the portal's default) and Quotes (staff's).
// A save is refused with every problem at once (pipelineProblems, the pure gate, then the in-use rules
// below), checkModel's pattern: BAD_REQUEST with `data.problems`.

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A new workspace's pipelines (auth.ts' hook; migration 0030 seeded the older ones) — and, once, any
 *  workspace that has none (created while 0030 deployed, or a hook that failed): lifecycle.ts' pipelineFor
 *  calls it when a default is missing. A tenant with any pipeline is left alone. */
export async function seedPipelines(tenantId: string, q: DbOrTx = db): Promise<void> {
  const [any] = await q.select({ id: pipeline.id }).from(pipeline).where(eq(pipeline.tenantId, tenantId)).limit(1);
  if (any) return;
  await q.insert(pipeline).values(Object.values(SEEDED_PIPELINES).map((p) => ({
    tenantId, kind: "config" as const, name: p.name, steps: p.steps, defaultFor: p.defaultFor,
  }))).onConflictDoNothing();
}

/** How many configurations sit on each step of each of the tenant's pipelines. */
async function countsOf(q: DbOrTx, tenantId: string, pipelineId?: string) {
  const rows = await q.select({ pipelineId: configuration.pipelineId, step: configuration.step, n: count() }).from(configuration)
    .where(and(eq(configuration.tenantId, tenantId), pipelineId ? eq(configuration.pipelineId, pipelineId) : undefined))
    .groupBy(configuration.pipelineId, configuration.step);
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) out.set(r.pipelineId, { ...out.get(r.pipelineId), [r.step]: r.n });
  return out;
}

/** The tenant's pipelines with the configurations on each step, for the list and the canvas. */
/** Whether the workspace runs on SAP — its configuration pipelines then hold the fixed steps. Not whether
 *  an agent is paired yet: a workspace in onboarding keeps its seeded pipelines editable.
 *  ponytail: every workspace in phase 1; phase 2's operator-set `sapOptional` flag (spec §5.9) decides. */
const USES_SAP = true;

export async function listPipelines(tenantId: string) {
  const rows = await db.select().from(pipeline).where(eq(pipeline.tenantId, tenantId)).orderBy(pipeline.name);
  const counts = await countsOf(db, tenantId);
  const [c] = await db.select({ beas: sapConnection.beas }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  // `active`: the steps a configuration can reach here (the Beas ones only with Beas) — the board's columns.
  return rows.map((p) => ({
    id: p.id, name: p.name, kind: p.kind, defaultFor: p.defaultFor, steps: p.steps,
    active: activeSteps(p.steps, { beas: c?.beas ?? false }), counts: counts.get(p.id) ?? {},
  }));
}

export async function getPipeline(tenantId: string, id: string) {
  const [p] = await db.select().from(pipeline).where(and(eq(pipeline.id, id), eq(pipeline.tenantId, tenantId))).limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  const [c] = await db.select({ beas: sapConnection.beas }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return {
    id: p.id, name: p.name, kind: p.kind, defaultFor: p.defaultFor, steps: p.steps,
    counts: (await countsOf(db, tenantId, id)).get(id) ?? {}, beas: c?.beas ?? false, sap: USES_SAP,
  };
}

/** What a pipeline configurations sit on keeps (spec §5.2): a step in use is not removed, does not change
 *  its turn, does not move across a fixed step; the first step does not change while some sit on it. */
export function inUseProblems(before: PipelineStep[], after: PipelineStep[], counts: Record<string, number>): PipelineProblem[] {
  const out: PipelineProblem[] = [];
  const at = (steps: PipelineStep[], key: string) => steps.findIndex((s) => s.key === key);
  // The fixed steps before a step: an occupied custom step keeps the same ones (moving it, or adding or
  // removing a fixed step around it, would change what its configurations may do — rule 4).
  const fixedBefore = (steps: PipelineStep[], i: number) => steps.slice(0, i).filter((x) => x.fixed).map((x) => x.key).join();
  for (const s of before) {
    const n = counts[s.key] ?? 0;
    if (!n) continue;
    const args = [s.label ?? s.key, String(n)];
    const i = at(after, s.key);
    if (i < 0) { out.push({ field: `${s.key}:key`, code: "PIPELINE_IN_USE_REMOVED", args }); continue; }
    if (!s.fixed && stepInfo(before, s.key, true)!.turn !== stepInfo(after, s.key, true)!.turn)
      out.push({ field: `${s.key}:turn`, code: "PIPELINE_IN_USE_TURN", args });
    if (!s.fixed && fixedBefore(before, at(before, s.key)) !== fixedBefore(after, i))
      out.push({ field: `${s.key}:key`, code: "PIPELINE_IN_USE_ACROSS", args });
  }
  const first = before[0];
  if (first && (counts[first.key] ?? 0) > 0 && after[0]?.key !== first.key)
    out.push({ field: `${first.key}:key`, code: "PIPELINE_IN_USE_FIRST", args: [first.label ?? first.key, String(counts[first.key])] });
  return out;
}

const refuse = (problems: PipelineProblem[]) =>
  new ORPCError("BAD_REQUEST", { message: t("PIPELINE_HAS_ERRORS", problems.map((p) => p.code).join(", ")), data: { problems } });

/** Create or save a configuration pipeline, whole. Taking a default takes it from the pipeline holding
 *  it, in the same transaction, under a lock on the tenant's pipelines. */
export async function savePipeline(tenantId: string, input: { id?: string; name: string; defaultFor: DefaultFor | null; steps: PipelineStep[] }) {
  return db.transaction(async (tx) => {
    const all = await tx.select().from(pipeline).where(eq(pipeline.tenantId, tenantId)).for("update");
    const cur = input.id ? all.find((p) => p.id === input.id) : undefined;
    if (input.id && !cur) throw new ORPCError("NOT_FOUND");
    const problems = [
      ...pipelineProblems(input.steps, "config", { sap: USES_SAP, portalDefault: input.defaultFor === "portal" }),
      ...(cur ? inUseProblems(cur.steps, input.steps, (await countsOf(tx, tenantId, cur.id)).get(cur.id) ?? {}) : []),
    ];
    if (input.defaultFor === "deal") problems.push({ field: "other", code: "PIPELINE_DEFAULT_KIND" });
    // Each origin always has a default: it moves only by another pipeline taking it.
    if (cur?.defaultFor && input.defaultFor !== cur.defaultFor) problems.push({ field: "other", code: "PIPELINE_DEFAULT_KEEP" });
    if (problems.length) throw refuse(problems);
    if (input.defaultFor) {
      await tx.update(pipeline).set({ defaultFor: null })
        .where(and(eq(pipeline.tenantId, tenantId), eq(pipeline.defaultFor, input.defaultFor), cur ? ne(pipeline.id, cur.id) : undefined));
    }
    const values = { name: input.name, steps: input.steps, defaultFor: input.defaultFor, updatedAt: new Date() };
    const [row] = cur
      ? await tx.update(pipeline).set(values).where(eq(pipeline.id, cur.id)).returning()
      : await tx.insert(pipeline).values({ tenantId, kind: "config", ...values }).returning();
    return { id: row!.id, name: row!.name, defaultFor: row!.defaultFor, steps: row!.steps };
  });
}

/** Delete a pipeline nobody uses that is no origin's default. */
export async function removePipeline(tenantId: string, id: string) {
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(pipeline).where(and(eq(pipeline.id, id), eq(pipeline.tenantId, tenantId))).for("update");
    if (!p) throw new ORPCError("NOT_FOUND");
    if (p.defaultFor) throw new ORPCError("CONFLICT", { message: t("PIPELINE_DELETE_DEFAULT") });
    const [used] = await tx.select({ id: configuration.id }).from(configuration).where(eq(configuration.pipelineId, id)).limit(1);
    if (used) throw new ORPCError("CONFLICT", { message: t("PIPELINE_DELETE_IN_USE") });
    await tx.delete(pipeline).where(eq(pipeline.id, id));
  });
}

