import { z } from "zod";
import { call, type AnyProcedure } from "@orpc/server";
import { toolDefinition, type AnyServerTool } from "@tanstack/ai";
import { modelChanges, starterModel, type Issue, type ModelDef, type ModelPatch, type ModelSnapshot } from "@confire/config-engine";
import { DraftPatchZ, modelsRouter } from "../orpc/routers/models.ts";
import { masterdataRouter, SaveZ } from "../orpc/routers/masterdata.ts";
import { contextOf, LIST_CAP, procedureTool, run, type ToolCtx } from "./tools.ts";

// The model skill's tools (spec 2026-11-13-model-assistant-design.md §4, §6). They write nothing:
// an edit is checked by the save gate (`models.check`) and answered as applied, and the panel lays
// the tool call's own patch over the builder's record (apps/app assistant/modelBridge.ts). The
// admin's Save stores it. Admin-only through their procedures; never MCP tools.

export const MODEL_TOOLS = ["model_edit", "model_get", "model_restore", "model_versions"] as const;
export const MASTERDATA_TOOLS = ["masterdata_entities", "masterdata_fields", "masterdata_list", "masterdata_propose", "masterdata_queryPage"] as const;

/** The most changes one `model_versions` answer lists; `total` says how many there were. */
export const CHANGES_CAP = 200;

/** The builder's model as the panel sends it with a turn. Loose on purpose: an unsaved draft may
 *  fail ModelDefZ (a new model's empty quote item) and must not refuse the turn. */
export const ModelPropZ = z.object({ id: z.uuid().nullable(), definition: z.record(z.string(), z.unknown()), dirty: z.boolean() });
export type PageModel = { id: string | null; definition: ModelDef; dirty: boolean };

const NEW = "new";
const ModelIdZ = z.union([z.uuid(), z.literal(NEW)])
  .describe(`The model's id (from configs_models), or "${NEW}" for a new one. Absent: the model open in the builder.`);

type Checked = { definition: ModelDef; issues: Issue[]; added: Issue[] };

/** A procedure under the chat's own headers: its builder is the permission. */
const proc = <O>(ctx: ToolCtx, p: unknown, input: unknown) =>
  run(() => call(p as AnyProcedure, input, { context: contextOf(ctx) })) as Promise<O>;

const check = (ctx: ToolCtx, definition: ModelDef, patch?: ModelPatch) =>
  proc<Checked>(ctx, modelsRouter.check, { definition, ...(patch ? { patch } : {}) });

/** What an edit lays over: this run's draft of that model, else the builder's, else a new model's
 *  starter, else the stored model. */
async function base(ctx: ToolCtx, modelId?: string): Promise<{ modelId: string; definition: ModelDef }> {
  const page = ctx.model ? ctx.model.id ?? NEW : undefined;
  const target = modelId ?? page;
  if (!target) throw new Error(`No model is open: pass modelId (an id from configs_models, or "${NEW}")`);
  if (ctx.draft?.modelId === target) return ctx.draft;
  if (ctx.model && page === target) return { modelId: target, definition: ctx.model.definition };
  if (target === NEW) return { modelId: NEW, definition: starterModel("") };
  const row = await proc<{ definition: ModelDef }>(ctx, modelsRouter.get, { id: target });
  return { modelId: target, definition: row.definition };
}

/** Unsaved: edited in this run, or the builder says so. */
const unsaved = (ctx: ToolCtx, modelId: string) =>
  ctx.draft?.modelId === modelId || (!!ctx.model && (ctx.model.id ?? NEW) === modelId && ctx.model.dirty);

export function modelTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  const snapshot = (id: string, version: number) => proc<ModelSnapshot>(ctx, modelsRouter.version, { id, version });
  return {
    model_get: toolDefinition({
      name: "model_get",
      description: "The model as it is now: the builder's draft with the admin's unsaved edits, or a stored model. Answers its definition (JSON), whether it has unsaved edits, and every problem the save gate finds, each with its path.",
      inputSchema: z.object({ modelId: ModelIdZ.optional() }),
    }).server(async ({ modelId }) => {
      const b = await base(ctx, modelId);
      const { issues } = await check(ctx, b.definition);
      return { modelId: b.modelId, dirty: unsaved(ctx, b.modelId), definition: b.definition, issues };
    }) as AnyServerTool,

    model_edit: toolDefinition({
      name: "model_edit",
      description: "Change the model in the builder, as unsaved edits — only after the admin approved your plan. The patch is keyed per parameter, computed value, table and visual (upsert whole items, remove keys, order) and whole for every other part (structure, constraints, bom, routing, pricing, history, batchDefaults, name, description, instructions). A parameter exists only while a group places it: send `structure` whole whenever you add or move one. Refused whole, naming each problem, if it adds any; problems already there come back as `open`. Leave what the admin will fill empty (`quoteItemCode: \"\"`, no `priceList`): never a placeholder. Nothing is saved: the admin's Save stores it.",
      inputSchema: z.object({ modelId: ModelIdZ.optional(), patch: DraftPatchZ }),
    }).server(async ({ modelId, patch }) => {
      const b = await base(ctx, modelId);
      const r = await check(ctx, b.definition, patch as ModelPatch);
      if (r.added.length) throw new Error(`Not applied: this patch adds problems — ${r.added.map((i) => `${i.path}: ${i.message}`).join("; ")}`);
      ctx.draft = { modelId: b.modelId, definition: r.definition };
      return { applied: true, modelId: b.modelId, open: r.issues };
    }) as AnyServerTool,

    model_versions: toolDefinition({
      name: "model_versions",
      description: `A saved model's versions. Without \`version\`: the list, newest first (the newest is the stored model). With one: who saved it, when and how, and its changes going from \`against\` (default: the version before it) to \`version\` — area (the builder tab: settings, params, rules, outputs, history), item, field path, before → after. At most ${CHANGES_CAP} changes; \`total\` says how many.`,
      inputSchema: z.object({
        modelId: z.uuid(),
        version: z.number().int().positive().optional(),
        against: z.number().int().positive().optional().describe("The version compared with; the newest one's number compares with the stored model"),
      }),
    }).server(async ({ modelId, version, against }) => {
      const lines = await proc<{ version: number }[]>(ctx, modelsRouter.versions, { id: modelId });
      if (version === undefined) return { versions: lines };
      const line = lines.find((l) => l.version === version);
      if (!line) throw new Error(`The model has no version ${version}; its newest is ${lines[0]?.version ?? "none"}`);
      const from = against ?? version - 1;
      if (from < 1) return { version: line, first: true };
      const [a, b] = await Promise.all([snapshot(modelId, from), snapshot(modelId, version)]);
      const changes = modelChanges(a, b);
      return { version: line, against: from, changes: changes.slice(0, CHANGES_CAP), total: changes.length };
    }) as AnyServerTool,

    model_restore: toolDefinition({
      name: "model_restore",
      description: "Load a saved version into the builder as unsaved edits — only after the admin approved it, having seen what it would change (model_versions with `against` the newest). Refused over unsaved edits. Answers the problems the version has against today's masterdata. The admin's Save restores it.",
      inputSchema: z.object({ modelId: z.uuid(), version: z.number().int().positive() }),
    }).server(async ({ modelId, version }) => {
      if (unsaved(ctx, modelId)) throw new Error("The builder has unsaved edits: ask the admin to save or discard them first");
      const snap = await snapshot(modelId, version);
      const { issues } = await check(ctx, snap.definition);
      return { restore: { modelId, version }, issues };
    }) as AnyServerTool,
  };
}

type MasterdataRow = { id: string; name: string; kind: "table" | "query"; rows: unknown[] } & Record<string, unknown>;

/** A table's rows capped at what a list answers, with how many there are. */
const slimRow = (r: MasterdataRow) => (r.kind === "table" ? { ...r, rows: r.rows.slice(0, LIST_CAP), rowTotal: r.rows.length } : r);

/** Masterdata for a model (spec §6): read, the sources a query can use, a test read — and a proposal
 *  that waits for the admin's Create on its card (route.ts WAITS), which runs the editor's save. */
export function masterdataTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  const t = (path: string, p: unknown, o?: Parameters<typeof procedureTool>[3]) => procedureTool(path, p as AnyProcedure, ctx, o);
  return {
    masterdata_list: t("masterdata.list", masterdataRouter.list, {
      describe: `The workspace's masterdata, the tables a model names: name, kind (a table maintained in Confire, or a query cached from SAP/Beas), columns (the first is the key, the second the label); a table's rows (at most ${LIST_CAP}, \`rowTotal\` says how many), a query's source, filter and cache state.`,
      slim: (out) => (out as MasterdataRow[]).map(slimRow),
    }),
    masterdata_entities: t("masterdata.entities", masterdataRouter.entities, { describe: "The entity sets a query can read from a source: `b1` (SAP Business One) or `beas`." }),
    masterdata_fields: t("masterdata.fields", masterdataRouter.fields, { describe: "An entity set's selectable fields, with the values a filter compares them with, typed." }),
    masterdata_queryPage: t("masterdata.queryPage", masterdataRouter.queryPage, {
      describe: "A test read of a query that is not saved yet: the columns SAP answers and the first rows. Test a query with it before you propose it.",
      cap: true,
    }),
    masterdata_propose: toolDefinition({
      name: "masterdata_propose",
      description: "Propose a masterdata to create (no id) or change (its id) — only after the admin approved your plan. Writes nothing: the admin sees exactly what will be stored and creates or discards it with a click, and your turn ends here; the outcome comes as their next message. A rename is carried into every model that names the table.",
      inputSchema: z.object({ masterdata: SaveZ }),
    }).server(async ({ masterdata }) => {
      const list = await proc<MasterdataRow[]>(ctx, masterdataRouter.list, undefined);
      const before = masterdata.id ? list.find((r) => r.id === masterdata.id) : undefined;
      if (masterdata.id && !before) throw new Error(`No masterdata with id ${masterdata.id}`);
      const taken = list.find((r) => r.name === masterdata.name && r.id !== masterdata.id);
      if (taken) throw new Error(`A masterdata named "${masterdata.name}" exists (id ${taken.id}): use its id to change it, or another name`);
      return { proposal: { op: before ? "update" : "create", ...(before ? { before: slimRow(before) } : {}), after: masterdata } };
    }) as AnyServerTool,
  };
}
