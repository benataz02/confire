import { ORPCError } from "@orpc/server";
import { and, asc, count, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, deal, pipeline } from "@confire/db";
import { pipelineProblems, removedInUse, SEEDED_PIPELINE_NAME, SEEDED_STEPS, type DealStep, type PipelineProblem } from "@confire/db/crm";
import { t, type TextKey } from "../platform/i18n/index.ts";
import type { DbOrTx } from "../lifecycle/lifecycle.ts";

// Deal pipelines (CRM spec 2026-11-23 §5.3): the only writer of `pipeline`. A pipeline is one jsonb list of
// steps; pipelineProblems is the gate on save, and a step deals sit on may not be removed — everything
// else applies to them at once. Admins only (crmAdminProcedure). Configurations never read this.

const DealStepZ = z.object({
  key: z.string().max(40),
  label: z.string().max(200).optional(),
  outcome: z.enum(["open", "won", "lost"]).optional(),
  stallDays: z.number().optional(),
  criteria: z.array(z.string().max(500)).max(50).optional(),
});
export const PipelineInputZ = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(80),
  steps: z.array(DealStepZ).max(60),
  isDefault: z.boolean().default(false),
});

/** A new workspace's default pipeline (auth.ts' hook; migration 0034 seeded the ones made before). */
export async function seedPipeline(tenantId: string, q: DbOrTx = db): Promise<void> {
  await q.insert(pipeline).values({ tenantId, name: SEEDED_PIPELINE_NAME, steps: [...SEEDED_STEPS], isDefault: true });
}

/** Deals per step of each of the tenant's pipelines. */
async function countsOf(q: DbOrTx, tenantId: string, pipelineId?: string): Promise<Map<string, Record<string, number>>> {
  const rows = await q.select({ pipelineId: deal.pipelineId, step: deal.step, n: count() }).from(deal)
    .where(and(eq(deal.tenantId, tenantId), pipelineId ? eq(deal.pipelineId, pipelineId) : undefined))
    .groupBy(deal.pipelineId, deal.step);
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) out.set(r.pipelineId, { ...out.get(r.pipelineId), [r.step]: r.n });
  return out;
}

/** Every pipeline of the tenant, the default first, with its deals per step. */
export async function listPipelines(tenantId: string) {
  const [rows, counts] = await Promise.all([
    db.select().from(pipeline).where(eq(pipeline.tenantId, tenantId)).orderBy(sql`${pipeline.isDefault} desc`, asc(pipeline.name)),
    countsOf(db, tenantId),
  ]);
  return rows.map((p) => {
    const perStep = counts.get(p.id) ?? {};
    return { ...p, deals: perStep, dealCount: Object.values(perStep).reduce((a, b) => a + b, 0) };
  });
}

export async function pipelineOf(q: DbOrTx, tenantId: string, id: string) {
  const [row] = await q.select().from(pipeline).where(and(eq(pipeline.id, id), eq(pipeline.tenantId, tenantId))).limit(1);
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

export async function defaultPipeline(q: DbOrTx, tenantId: string) {
  const [row] = await q.select().from(pipeline).where(and(eq(pipeline.tenantId, tenantId), eq(pipeline.isDefault, true))).limit(1);
  if (!row) throw new ORPCError("PRECONDITION_FAILED", { message: t("CRM_NO_DEFAULT_PIPELINE") });
  return row;
}

/** One refusal naming every problem, each with the step it is on (`data.problems`: the page maps them onto
 *  the canvas, as `<stepKey>:<field>`). */
function refuse(problems: PipelineProblem[], steps: readonly DealStep[]): never {
  const name = (key: string | null) => (key === null ? "" : `${steps.find((s) => s.key === key)?.label ?? key}: `);
  throw new ORPCError("BAD_REQUEST", {
    message: problems.map((p) => `${name(p.step)}${t(p.code as TextKey)}`).join(" · "),
    data: { problems },
  });
}

/** Create or replace a pipeline. A label is kept trimmed; an empty criteria list is dropped. Making one the
 *  default takes the flag off the others in the same transaction; the default itself cannot be un-defaulted
 *  (another is made default instead), so Meeting booked always has somewhere to go. */
export async function savePipeline(tenantId: string, input: z.infer<typeof PipelineInputZ>): Promise<{ id: string }> {
  const steps: DealStep[] = input.steps.map((s) => ({
    key: s.key,
    ...(s.label !== undefined ? { label: s.label.trim() } : {}),
    ...(s.outcome && s.outcome !== "open" ? { outcome: s.outcome } : {}),
    ...(s.stallDays !== undefined ? { stallDays: s.stallDays } : {}),
    ...(s.criteria?.length ? { criteria: s.criteria.map((c) => c.trim()) } : {}),
  }));
  const problems = pipelineProblems(steps);
  if (problems.length) refuse(problems, steps);

  return db.transaction(async (tx) => {
    let id = input.id;
    let isDefault = input.isDefault;
    if (id) {
      const [cur] = await tx.select().from(pipeline).where(and(eq(pipeline.id, id), eq(pipeline.tenantId, tenantId))).for("update");
      if (!cur) throw new ORPCError("NOT_FOUND");
      const inUse = removedInUse(cur.steps, steps, (await countsOf(tx, tenantId, id)).get(id) ?? {});
      if (inUse.length) {
        throw new ORPCError("CONFLICT", {
          message: t("CRM_PIPELINE_IN_USE", inUse.map((k) => cur.steps.find((s) => s.key === k)?.label ?? k).join(", ")),
          data: { problems: inUse.map((step) => ({ step, field: "key", code: "CRM_PIPELINE_IN_USE_STEP" })) },
        });
      }
      // The flag moves below, after the old default lost it (the unique index allows one per tenant).
      await tx.update(pipeline).set({ name: input.name, steps, updatedAt: new Date() }).where(eq(pipeline.id, id));
      if (cur.isDefault) isDefault = false;
    } else {
      const [ins] = await tx.insert(pipeline).values({ tenantId, name: input.name, steps, isDefault: false }).returning({ id: pipeline.id });
      id = ins!.id;
    }
    if (isDefault) {
      await tx.update(pipeline).set({ isDefault: false }).where(and(eq(pipeline.tenantId, tenantId), ne(pipeline.id, id), eq(pipeline.isDefault, true)));
      await tx.update(pipeline).set({ isDefault: true }).where(eq(pipeline.id, id));
    }
    return { id };
  });
}

/** Refused while a deal uses it, and for the default. */
export async function removePipeline(tenantId: string, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(pipeline).where(and(eq(pipeline.id, id), eq(pipeline.tenantId, tenantId))).for("update");
    if (!cur) throw new ORPCError("NOT_FOUND");
    if (cur.isDefault) throw new ORPCError("CONFLICT", { message: t("CRM_PIPELINE_DEFAULT_DELETE") });
    const [used] = await tx.select({ n: count() }).from(deal).where(eq(deal.pipelineId, id));
    if (used!.n) throw new ORPCError("CONFLICT", { message: t("CRM_PIPELINE_HAS_DEALS", String(used!.n)) });
    await tx.delete(pipeline).where(eq(pipeline.id, id));
  });
}
