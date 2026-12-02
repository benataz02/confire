import { z } from "zod";
import { call, type AnyProcedure } from "@orpc/server";
import { toolDefinition, type AnyServerTool } from "@tanstack/ai";
import { diffModel, ModelPatchZ, modelChanges, starterModel, type Change, type Issue, type ModelDef, type ModelPatch, type ModelSnapshot } from "@confire/config-engine";
import { DraftPatchZ, modelsRouter } from "../models/router.ts";
import { masterdataRouter, SaveZ } from "../masterdata/router.ts";
import { callCtxOf, confirmed, contextOf, LIST_CAP, procedureTool, run, shown, type CallCtx, type CtxOf, type ToolCtx } from "./tools.ts";

// The model skill's tools (spec 2026-11-13-model-assistant-design.md §4, §6; 2026-12-02-model-guide
// §3–4). In the chat they write nothing: an edit is checked by the save gate (`models.check`) and
// answered as applied, the panel lays the tool call's own patch over the builder's record (apps/app
// assistant/modelBridge.ts) and the admin's Save stores it. Over MCP (`mcpModelTools`) the three that
// change something save, each after the admin's accept in their client. Admin-only through their
// procedures; the reads are the same tools in both.

export const MODEL_TOOLS = ["model_edit", "model_get", "model_restore", "model_versions"] as const;
export const MASTERDATA_TOOLS = ["masterdata_entities", "masterdata_fields", "masterdata_list", "masterdata_propose", "masterdata_queryPage"] as const;

/** The most changes one `model_versions` answer lists; `total` says how many there were. */
export const CHANGES_CAP = 200;
/** The most changes an MCP confirmation lists. */
const CONFIRM_LINES = 40;

/** The builder's model as the panel sends it with a turn. Loose on purpose: an unsaved draft may
 *  fail ModelDefZ (a new model's empty quote item) and must not refuse the turn. */
export const ModelPropZ = z.object({ id: z.uuid().nullable(), definition: z.record(z.string(), z.unknown()), dirty: z.boolean() });
export type PageModel = { id: string | null; definition: ModelDef; dirty: boolean };

const NEW = "new";
const ModelIdZ = z.union([z.uuid(), z.literal(NEW)])
  .describe(`The model's id (from configs_models), or "${NEW}" for a new one. Absent: the model open in the builder.`);
const StoredIdZ = z.union([z.uuid(), z.literal(NEW)])
  .describe(`The model's id (from configs_models), or "${NEW}" for a new one, which starts from an empty model.`);

type Checked = { definition: ModelDef; issues: Issue[]; added: Issue[] };

/** A procedure under the call's own headers: its builder is the permission. */
const proc = <O>(c: CallCtx, p: unknown, input: unknown) =>
  run(() => call(p as AnyProcedure, input, { context: contextOf(c) })) as Promise<O>;

const check = (c: CallCtx, definition: ModelDef, patch?: ModelPatch) =>
  proc<Checked>(c, modelsRouter.check, { definition, ...(patch ? { patch } : {}) });

const snapshot = (c: CallCtx, id: string, version: number) => proc<ModelSnapshot>(c, modelsRouter.version, { id, version });

const listed = (issues: Issue[]) => issues.map((i) => `${i.path}: ${i.message}`).join("; ");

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

const PATCH_SHAPE = "The patch is keyed per parameter, computed value, table and visual (upsert whole items, remove keys, order) and whole for every other part (structure, constraints, bom, routing, pricing, history, batchDefaults, name, description, instructions). A parameter exists only while a group places it: send `structure` whole whenever you add or move one. E.g. a field over a masterdata table, placed: { parameters: { upsert: [{ key: \"finish\", label: \"Finish\", type: \"string\", ui: \"dropdown\", mandatory: true, domain: { kind: \"options\", ref: { source: \"table\", table: \"Finishes\" } } }] }, structure: { sections: [ …every section, \"finish\" in a group's params… ] } }. Read model_guide first: the topic of every part you change.";

/** model_versions, the same in the chat and over MCP. */
const versionsTool = (ctx: CtxOf): AnyServerTool => toolDefinition({
  name: "model_versions",
  description: `A saved model's versions. Without \`version\`: the list, newest first (the newest is the stored model). With one: who saved it, when and how, and its changes going from \`against\` (default: the version before it) to \`version\` — area (the builder tab: settings, params, rules, outputs, history), item, field path, before → after. At most ${CHANGES_CAP} changes; \`total\` says how many.`,
  inputSchema: z.object({
    modelId: z.uuid(),
    version: z.number().int().positive().optional(),
    against: z.number().int().positive().optional().describe("The version compared with; the newest one's number compares with the stored model"),
  }),
}).server(async ({ modelId, version, against }, toolCall) => {
  const c = callCtxOf(ctx, toolCall);
  const lines = await proc<{ version: number }[]>(c, modelsRouter.versions, { id: modelId });
  if (version === undefined) return { versions: lines };
  const line = lines.find((l) => l.version === version);
  if (!line) throw new Error(`The model has no version ${version}; its newest is ${lines[0]?.version ?? "none"}`);
  const from = against ?? version - 1;
  if (from < 1) return { version: line, first: true };
  const [a, b] = await Promise.all([snapshot(c, modelId, from), snapshot(c, modelId, version)]);
  const changes = modelChanges(a, b);
  return { version: line, against: from, changes: changes.slice(0, CHANGES_CAP), total: changes.length };
}) as AnyServerTool;

export function modelTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  return {
    model_get: toolDefinition({
      name: "model_get",
      description: "The model as it is now: the builder's draft with the admin's unsaved edits, or a stored model. Answers its definition (JSON), whether it has unsaved edits, and every problem the save gate finds, each with its path. model_guide explains every part.",
      inputSchema: z.object({ modelId: ModelIdZ.optional() }),
    }).server(async ({ modelId }) => {
      const b = await base(ctx, modelId);
      const { issues } = await check(ctx, b.definition);
      return { modelId: b.modelId, dirty: unsaved(ctx, b.modelId), definition: b.definition, issues };
    }) as AnyServerTool,

    model_edit: toolDefinition({
      name: "model_edit",
      description: `Change the model in the builder, as unsaved edits — only after the admin approved your plan. ${PATCH_SHAPE} Refused whole, naming each problem, if it adds any; problems already there come back as \`open\`. Leave what the admin will fill empty (\`quoteItemCode: ""\`, no \`priceList\`): never a placeholder. Nothing is saved: the admin's Save stores it.`,
      inputSchema: z.object({ modelId: ModelIdZ.optional(), patch: DraftPatchZ }),
    }).server(async ({ modelId, patch }) => {
      const b = await base(ctx, modelId);
      const r = await check(ctx, b.definition, patch as ModelPatch);
      if (r.added.length) throw new Error(`Not applied: this patch adds problems — ${listed(r.added)}`);
      ctx.draft = { modelId: b.modelId, definition: r.definition };
      return { applied: true, modelId: b.modelId, open: r.issues };
    }) as AnyServerTool,

    model_versions: versionsTool(ctx),

    model_restore: toolDefinition({
      name: "model_restore",
      description: "Load a saved version into the builder as unsaved edits — only after the admin approved it, having seen what it would change (model_versions with `against` the newest). Refused over unsaved edits. Answers the problems the version has against today's masterdata. The admin's Save restores it.",
      inputSchema: z.object({ modelId: z.uuid(), version: z.number().int().positive() }),
    }).server(async ({ modelId, version }) => {
      if (unsaved(ctx, modelId)) throw new Error("The builder has unsaved edits: ask the admin to save or discard them first");
      const snap = await snapshot(ctx, modelId, version);
      const { issues } = await check(ctx, snap.definition);
      return { restore: { modelId, version }, issues };
    }) as AnyServerTool,
  };
}

type MasterdataRow = { id: string; name: string; kind: "table" | "query"; rows: unknown[] } & Record<string, unknown>;
type Masterdata = z.infer<typeof SaveZ>;
type Proposal = { op: "create" | "update"; before?: MasterdataRow; after: Masterdata };

/** A table's rows capped at what a list answers, with how many there are. */
const slimRow = (r: MasterdataRow) => (r.kind === "table" ? { ...r, rows: r.rows.slice(0, LIST_CAP), rowTotal: r.rows.length } : r);

/** A create (no id) or a change (an id that exists), its name free: checked the same in both. */
async function proposalOf(c: CallCtx, masterdata: Masterdata): Promise<Proposal> {
  const list = await proc<MasterdataRow[]>(c, masterdataRouter.list, undefined);
  const before = masterdata.id ? list.find((r) => r.id === masterdata.id) : undefined;
  if (masterdata.id && !before) throw new Error(`No masterdata with id ${masterdata.id}`);
  const taken = list.find((r) => r.name === masterdata.name && r.id !== masterdata.id);
  if (taken) throw new Error(`A masterdata named "${masterdata.name}" exists (id ${taken.id}): use its id to change it, or another name`);
  return { op: before ? "update" : "create", ...(before ? { before } : {}), after: masterdata };
}

const FILTERS = "A filter is OData with SAP's typed values: B1 text and enum members in single quotes (SalesItem eq 'tYES', ItemType eq 'itItems'), numbers bare, startswith/contains; Beas only <field> <operator> <value> (eq, ne, gt, ge, lt, le, like, startwith, endwith), no functions, booleans bare true/false — and Beas pages only with an orderby.";
const SHAPES = "Shapes: a table — { name: \"Finishes\", kind: \"table\", columns: [{ key: \"code\", label: \"Code\", type: \"string\" }, { key: \"name\", label: \"Finish\", type: \"string\" }, { key: \"pricePerM2\", label: \"Price per m²\", type: \"number\" }], rows: [[\"ANO\", \"Anodised\", 12.5], [\"RAW\", \"Raw\", 0]] }; a B1 query — { name: \"Profiles\", kind: \"query\", query: { target: \"b1\", query: { entitySet: \"Items\", filter: \"ItemsGroupCode eq 105 and Valid eq 'tYES'\", orderby: \"ItemCode\" }, columns: [\"ItemCode\", \"ItemName\", \"SalesUnitWeight\"], labels: { ItemName: \"Profile\" }, hidden: [\"SalesUnitWeight\"] } }; a Beas operations catalogue, which each operation field splits with `where` — { name: \"Operations\", kind: \"query\", query: { target: \"beas\", query: { entitySet: \"OperationsCatalog\", orderby: \"OperationId\" }, columns: [\"OperationId\", \"Description\", \"ResourceId\", \"SetupTime\", \"ProductionTime\", \"QuantityPer\", \"CostRate\", \"OpGroup\"], hidden: [\"SetupTime\", \"ProductionTime\", \"QuantityPer\", \"CostRate\", \"OpGroup\"], syncMinutes: 60 } }. model_guide's masterdata topic has the rest.";

/** The reads a masterdata needs, the same in the chat and over MCP. */
function masterdataReads(ctx: CtxOf): Record<string, AnyServerTool> {
  const t = (path: string, p: unknown, o?: Parameters<typeof procedureTool>[3]) => procedureTool(path, p as AnyProcedure, ctx, o);
  return {
    masterdata_list: t("masterdata.list", masterdataRouter.list, {
      describe: `The workspace's masterdata, the lists a model names: name, kind (a table maintained in Confire, or a query cached from SAP/Beas), columns (the first is the key, the second the label); a table's rows (at most ${LIST_CAP}, \`rowTotal\` says how many), a query's source, filter and cache state.`,
      slim: (out) => (out as MasterdataRow[]).map(slimRow),
    }),
    masterdata_entities: t("masterdata.entities", masterdataRouter.entities, { describe: "The entity sets a query can read from a source: `b1` (SAP Business One) or `beas`. To search them by name or label, b1_find (B1) or beas_schema with `query` (Beas)." }),
    masterdata_fields: t("masterdata.fields", masterdataRouter.fields, {
      describe: "An entity set's selectable fields: name, kind, label, and the values a filter compares it with, written as SAP takes them — a B1 Yes/No field 'tYES'/'tNO', an enum its member in quotes ('itItems'), a Beas boolean bare true/false. For a set's keys and which field points to which set, b1_schema or beas_schema; to see the values a filter should compare (which item groups exist, how a code is spelled), read a few rows with b1_read or beas_read.",
    }),
    masterdata_queryPage: t("masterdata.queryPage", masterdataRouter.queryPage, {
      describe: `A test read of a query that is not saved yet: the columns SAP answers and the first rows, or SAP's refusal. Test every query with it before you propose it. ${FILTERS}`,
      cap: true,
    }),
  };
}

/** Masterdata for a model (spec §6): read, the sources a query can use, a test read — and a proposal
 *  that waits for the admin's Create on its card (route.ts WAITS), which runs masterdata.save. */
export function masterdataTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  return {
    ...masterdataReads(ctx),
    masterdata_propose: toolDefinition({
      name: "masterdata_propose",
      description: `Propose a masterdata to create (no id) or replace whole (its id) — only after the admin approved your plan; test a query with masterdata_queryPage first. Writes nothing: the admin sees exactly what will be stored and creates or discards it with a click, and your turn ends here; the outcome comes as their next message. A rename is carried into every model that names it. ${SHAPES}`,
      inputSchema: z.object({ masterdata: SaveZ }),
    }).server(async ({ masterdata }) => {
      const p = await proposalOf(ctx, masterdata);
      return { proposal: { ...p, ...(p.before ? { before: slimRow(p.before) } : {}) } };
    }) as AnyServerTool,
  };
}

// --- MCP (spec 2026-12-02-model-guide §4) --------------------------------------------------------

const SAVE_NOTE = "It saves nothing by itself: Confire asks the admin to accept in this client, showing exactly what will be saved, and saves only when they accept. Say in one sentence what you are about to save before you call it, and never say it was saved unless the answer has `saved: true`.";
const SAVE_NOTES = {
  none: "Not saved: this connection cannot ask the admin to confirm.",
  declined: "Not saved: the admin declined.",
  // ponytail: elicitation only — an approval page in Confire for MCP clients that cannot elicit.
  unsupported: "Not saved: this MCP client cannot ask the admin to confirm a change, so nothing is saved from it. The admin can make the change in Confire's model builder.",
};

/** One change as the confirmation lists it: no builder labels — tab, item, field, before → after. */
const changeLine = (c: Change) => {
  const what = c.kind === "added" ? `added ${shown(c.after)}` : c.kind === "removed" ? `removed (was ${shown(c.before)})` : `${shown(c.before)} → ${shown(c.after)}`;
  return `• ${c.area}${c.item ? ` › ${c.item}` : ""} · ${c.field}: ${what}`;
};

/** The confirmation of a model write, built from what will be saved, never from the AI's words. */
function changesMessage(title: string, changes: Change[]): string {
  const more = changes.length - CONFIRM_LINES;
  return [title, ...changes.slice(0, CONFIRM_LINES).map(changeLine), ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}

/** A masterdata as stored: a table's columns and first rows, a query's source. */
function masterdataLines(m: Masterdata | MasterdataRow): string[] {
  if (m.kind === "table") {
    const rows = (m.rows ?? []) as unknown[][];
    const cols = (m.columns as { key: string }[] | undefined ?? []).map((c) => c.key);
    return [`• Columns: ${cols.join(", ")}`, `• Rows: ${rows.length}`, ...rows.slice(0, 10).map((r) => `  – ${r.map(shown).join(" · ")}`),
      ...(rows.length > 10 ? [`  … and ${rows.length - 10} more`] : [])];
  }
  const q = m.query as Extract<Masterdata, { kind: "query" }>["query"];
  return [
    `• Source: ${q.target === "beas" ? "Beas" : "SAP Business One"} · ${q.query.entitySet}`,
    ...(q.query.filter ? [`• Filter: ${q.query.filter}`] : []),
    ...(q.query.orderby ? [`• Order: ${q.query.orderby}`] : []),
    `• Columns: ${q.columns.join(", ")}`,
    ...(q.hidden?.length ? [`• Hidden: ${q.hidden.join(", ")}`] : []),
    ...(q.syncMinutes ? [`• Refreshed every ${q.syncMinutes} minutes`] : []),
  ];
}

function masterdataMessage(p: Proposal): string {
  const { after, before } = p;
  if (!before) return [`Create the masterdata “${after.name}”?`, ...masterdataLines(after)].join("\n");
  return [
    `Replace the masterdata “${before.name}”?`,
    ...(before.name !== after.name ? [`• Renamed “${before.name}” → “${after.name}”: every model naming it is changed too.`] : []),
    "Before:", ...masterdataLines(before),
    "After:", ...masterdataLines(after),
  ].join("\n");
}

/** The model as stored, or the empty model a new one starts from. */
const stored = async (c: CallCtx, modelId: string) => modelId === NEW
  ? starterModel("")
  : (await proc<{ definition: ModelDef }>(c, modelsRouter.get, { id: modelId })).definition;

/** The model and masterdata tools over MCP: the chat's reads, and writes that save once the admin
 *  accepts in their client (`confirmed`). Spec 2026 elicitation runs a call twice, so everything
 *  before the accept only reads. */
export function mcpModelTools(ctx: (call: unknown) => CallCtx): AnyServerTool[] {
  const reads = masterdataReads(ctx);
  return [
    toolDefinition({
      name: "model_get",
      description: `A model as stored, or (\`"${NEW}"\`) the empty model a new one starts from: its definition (JSON) and every problem the save gate finds, each with its path. model_guide explains every part.`,
      inputSchema: z.object({ modelId: StoredIdZ }),
    }).server(async ({ modelId }, toolCall) => {
      const c = ctx(toolCall);
      const definition = await stored(c, modelId);
      const { issues } = await check(c, definition);
      return { modelId, definition, issues };
    }) as AnyServerTool,

    toolDefinition({
      name: "model_edit",
      description: `Change a stored model, or create one (\`modelId: "${NEW}"\`) — only after the admin approved your plan in this conversation. ${PATCH_SHAPE} Refused, naming each problem with its path, unless the model it leaves has no problem at all: fix the model's existing problems (model_get) in the same patch. Saved as a new version of the model. ${SAVE_NOTE}`,
      inputSchema: z.object({ modelId: StoredIdZ, patch: ModelPatchZ }),
    }).server(async ({ modelId, patch }, toolCall) => {
      const c = ctx(toolCall);
      const before = await stored(c, modelId);
      const r = await check(c, before, patch as ModelPatch);
      if (r.issues.length) throw new Error(`Not saved: the model would have problems — ${listed(r.issues)}. Fix them all in one patch.`);
      const changes = modelChanges({ definition: before }, { definition: r.definition });
      if (!changes.length) return { saved: false, note: "Nothing to save: the patch changes nothing." };
      const title = modelId === NEW ? `Create the model “${r.definition.name}”?` : `Save these changes to the model “${before.name}”?`;
      const no = await confirmed(toolCall, changesMessage(title, changes), SAVE_NOTES);
      if (no) return { saved: false, note: no };
      if (modelId === NEW) {
        const row = await proc<{ id: string }>(c, modelsRouter.create, { definition: r.definition });
        return { saved: true, modelId: row.id, version: 1 };
      }
      const s = await proc<{ version?: number }>(c, modelsRouter.save, { id: modelId, patch });
      return { saved: true, modelId, version: s.version };
    }) as AnyServerTool,

    versionsTool(ctx),

    toolDefinition({
      name: "model_restore",
      description: `Make a saved version the model again — only after the admin approved it, having seen what it changes (model_versions with \`against\` the newest). Refused when the version has problems against today's masterdata. Saved as a new version naming the one restored. ${SAVE_NOTE}`,
      inputSchema: z.object({ modelId: z.uuid(), version: z.number().int().positive() }),
    }).server(async ({ modelId, version }, toolCall) => {
      const c = ctx(toolCall);
      const [row, snap] = await Promise.all([
        proc<ModelSnapshot & { definition: ModelDef }>(c, modelsRouter.get, { id: modelId }),
        snapshot(c, modelId, version),
      ]);
      const now: ModelSnapshot = { definition: row.definition, portal: row.portal, portalPricing: row.portalPricing };
      const changes = modelChanges(now, snap);
      if (!changes.length) return { saved: false, note: `Version ${version} is the model already: nothing to restore.` };
      const { issues } = await check(c, snap.definition);
      if (issues.length) throw new Error(`Not restored: version ${version} has problems against today's masterdata — ${listed(issues)}`);
      const no = await confirmed(toolCall, changesMessage(`Restore the model “${row.definition.name}” to version ${version}?`, changes), SAVE_NOTES);
      if (no) return { saved: false, note: no };
      const s = await proc<{ version?: number }>(c, modelsRouter.save, {
        id: modelId, patch: diffModel(row.definition, snap.definition), restoredFrom: version,
        ...(snap.portal !== row.portal ? { portal: snap.portal } : {}),
        ...(snap.portalPricing !== row.portalPricing ? { portalPricing: snap.portalPricing } : {}),
      });
      return { saved: true, modelId, version: s.version, restoredFrom: version };
    }) as AnyServerTool,

    reads.masterdata_list!, reads.masterdata_entities!, reads.masterdata_fields!, reads.masterdata_queryPage!,

    toolDefinition({
      name: "masterdata_propose",
      description: `Create a masterdata (no id) or replace one whole (its id) — only after the admin approved your plan; test a query with masterdata_queryPage first. A query is stored with the columns SAP answers, and its cache refills behind. A rename is carried into every model that names it. ${SHAPES} ${SAVE_NOTE}`,
      inputSchema: z.object({ masterdata: SaveZ }),
    }).server(async ({ masterdata }, toolCall) => {
      const c = ctx(toolCall);
      const p = await proposalOf(c, masterdata);
      const no = await confirmed(toolCall, masterdataMessage(p), SAVE_NOTES);
      if (no) return { saved: false, note: no };
      const r = await proc<{ id: string; query?: unknown }>(c, masterdataRouter.save, masterdata);
      // The cache refills behind, as the chat's card does: a model naming it needs only its columns.
      if (masterdata.kind === "query") void proc(c, masterdataRouter.sync, { id: r.id }).catch(() => undefined);
      return { saved: true, id: r.id, ...(r.query ? { query: r.query } : {}) };
    }) as AnyServerTool,
  ];
}
