import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { FIXED_STEPS, type FixedStepKey } from "@confire/db";
import { adminProcedure, userProcedure } from "../base.ts";
import { getPipeline, listPipelines, removePipeline, savePipeline } from "../../pipelines.ts";

// Settings → Pipelines (pipelines spec §5.2, §5.7): any member reads them (the lists, the board, New
// configuration); only admins save or delete one.

const FIXED = FIXED_STEPS.map((f) => f.key) as [FixedStepKey, ...FixedStepKey[]];
// The shape only; pipelineProblems is the gate.
const StepZ = z.object({
  key: z.string().min(1).max(40),
  label: z.string().max(200).optional(),
  fixed: z.enum(FIXED).optional(),
  turn: z.enum(["staff", "client"]).optional(),
  outcome: z.enum(["open", "won", "lost"]).optional(),
  editable: z.boolean().optional(),
  stallDays: z.number().int().optional(),
  criteria: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
});

export const pipelinesRouter = {
  list: userProcedure
    .meta(openapi({ summary: "List the pipelines", description: "The workspace's pipelines: name, which origin's default it is (portal requests, staff's configurations), its steps, and how many configurations sit on each step." }))
    .handler(({ context }) => listPipelines(context.tenantId)),
  get: userProcedure.input(z.object({ id: z.uuid() })).handler(({ input, context }) => getPipeline(context.tenantId, input.id)),
  save: adminProcedure
    .input(z.object({
      id: z.uuid().optional(), name: z.string().trim().min(1).max(100),
      defaultFor: z.enum(["portal", "internal", "deal"]).nullable(), steps: z.array(StepZ).min(1).max(40),
    }))
    .handler(({ input, context }) => savePipeline(context.tenantId, input)),
  remove: adminProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    await removePipeline(context.tenantId, input.id);
    return { ok: true };
  }),
};
