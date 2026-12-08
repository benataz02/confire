import { z } from "zod";
import * as Sentry from "@sentry/bun";

import { call, ORPCError, type AnyProcedure } from "@orpc/server";
import { getOpenAPIMeta } from "@orpc/openapi";
import { toolDefinition, type AnyServerTool, type ChatMiddleware, type ModelMessage } from "@tanstack/ai";
import { ListQueryZ, type DocLine, type ListQuery, type QuotationHeader } from "@confire/db";
import { SourcesZ } from "../configurator/config-patch.ts";
import { LIST_CAP } from "../entities/entity-read.ts";
import { configView } from "../configurator/config-view.ts";
import { configVisible } from "../configurator/config-project.ts";
import { configsRouter } from "../configurator/router.ts";
import { entitiesRouter } from "../entities/router.ts";
import { b1Router, type ManyProposal, type Proposal } from "../entities/b1-router.ts";
import { quotationsRouter } from "../quotations/router.ts";
import { requestsRouter } from "../requests/router.ts";
import { PostZ as PostInputZ } from "../quotations/post.ts";
import { ToolInputRequiredError } from "@tanstack/ai-mcp/server";
import { TENANT_HEADER } from "../platform/tenant.ts";
import { homeRouter } from "../home/router.ts";
import { reportsRouter } from "../reports/router.ts";
import { startConfiguration } from "./router.ts";
import { autoWrite } from "./auto.ts";
import { extractInto, modelBlock } from "./extract.ts";
import { fileParts } from "./files.ts";
import { CUSTOMERS_ONLY, readRequest } from "./intake.ts";
import { lastDrop, type Thread } from "./threads.ts";
import { CHAT_TOOLS, SKILL_TOOLS } from "./pages.ts";
import { LOAD_SKILL } from "./skills.ts";
import type { Meter } from "./usage.ts";
import type { ModelDef } from "@confire/config-engine";
import { MASTERDATA_TOOLS, masterdataTools, MODEL_TOOLS, mcpModelTools, modelTools, type PageModel } from "./model-tools.ts";
import type { Effective } from "@confire/db/license";
import { modelGuideTool } from "./model-guide.ts";
import { masterdataRouter } from "../masterdata/router.ts";
import { modelsRouter } from "../models/router.ts";

// The chat's tools (assistant spec §4.5): the existing procedures, called through their own builders
// with the chat request's headers, so the session, the membership join and every procedure's rules
// apply exactly as for the page. Names, descriptions and input schemas come from the procedures. A
// few are stricter than their procedure (calculate needs a source per value) or shaped for a card
// (lists capped at what the card shows). The SAP tools (`b1_*`, b1-tools spec) are the b1 router's
// procedures as they are — MCP gets them bare, so their caps and proposals live in the handlers. Only
// b1_write/b1_copy and post_quotation write to SAP, and outside auto mode they answer a proposal the user posts.

/** `taint.client` turns true once the run reads something a client wrote (route.ts' guard): from then
 *  on its SAP writes are proposals whatever auto mode says (auto.ts). */
export type Taint = { client: boolean };
export type ToolCtx = {
  headers: Headers; tenantId: string; userId: string; thread: Thread; meter: Meter; taint: Taint;
  /** the model open in the builder this turn (model-tools.ts) */
  model?: PageModel;
  /** this run's draft of a model, each accepted model_edit laid over the last */
  draft?: { modelId: string; definition: ModelDef };
};

export { LIST_CAP };

/** A procedure's error is an answer the model can correct itself from; anything else is a bug, and
 *  its message stays in the log. */
export async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ORPCError) throw new Error(e.message || e.code);
    Sentry.captureException(e);
    throw new Error("The tool failed");
  }
}

const capped = (out: unknown) => {
  const o = out as { rows?: unknown[] };
  return Array.isArray(o?.rows) ? { ...o, rows: o.rows.slice(0, LIST_CAP) } : out;
};

/** What a tool's procedure call runs as: the chat request's headers (and its thread), or over MCP the
 *  token's user. */
export type CallCtx = { headers: Headers; thread?: { id: string }; taint?: Taint; mcpUserId?: string };
/** The chat builds its tools per run around one CallCtx; MCP builds them once (mcp.ts) and reads the
 *  CallCtx off each tool call, which carries its own request's (createMCPServer's `ctx.context`). */
export type CtxOf = CallCtx | ((call: unknown) => CallCtx);
export const callCtxOf = (ctx: CtxOf, call: unknown): CallCtx => (typeof ctx === "function" ? ctx(call) : ctx);
// The thread, its taint and the MCP user ride in the call's context, which no request can fill:
// b1.write reads the thread and the taint for auto mode's client-content exception, and the MCP user
// is who the call is (orpc/base.ts). The taint is read when the call runs, not when the tool is built.
export const contextOf = (c: CallCtx) => ({
  headers: c.headers,
  ...(c.thread ? { assistantThreadId: c.thread.id } : {}),
  ...(c.taint?.client ? { assistantClientContent: true } : {}),
  ...(c.mcpUserId ? { mcpUserId: c.mcpUserId } : {}),
});

/** A procedure as a tool: `configs.get` is `configs_get`, the same name in the chat and over MCP. */
/** A tool result without a view's drawing data (`form.visuals`): a picture is for people, and a
 *  layout can be large. Every configs tool answers through procedureTool, and MCP reuses them. */
export function withoutVisuals(out: unknown): unknown {
  const o = out as { form?: { visuals?: unknown } } | null;
  if (!o || typeof o !== "object" || !o.form || typeof o.form !== "object" || !("visuals" in o.form)) return out;
  const { visuals: _v, ...form } = o.form;
  return { ...o, form };
}

export function procedureTool(path: string, p: AnyProcedure, ctx: CtxOf, o: {
  name?: string; input?: z.ZodType; describe?: string; slim?: (out: unknown) => unknown; cap?: boolean;
  prepare?: (input: Record<string, unknown>) => Record<string, unknown>;
} = {}): AnyServerTool {
  const meta = getOpenAPIMeta(p);
  const description = [
    o.describe ?? meta?.description ?? meta?.summary ?? path,
    o.cap ? `At most ${LIST_CAP} rows; \`total\` says how many match.` : "",
  ].filter(Boolean).join(" ");
  const inputSchema = o.input ?? (p["~orpc"].inputSchemas?.at(-1) as z.ZodType | undefined) ?? z.object({});
  return toolDefinition({ name: o.name ?? path.replaceAll(".", "_"), description, inputSchema }).server(async (args: unknown, toolCall: unknown) => {
    const c = callCtxOf(ctx, toolCall);
    let input = (args ?? {}) as Record<string, unknown>;
    if (o.cap) input = { ...input, top: Math.min(Number(input.top ?? LIST_CAP) || LIST_CAP, LIST_CAP) };
    if (o.prepare) input = o.prepare(input);
    let out = await run(() => call(p, input, { context: contextOf(c) }));
    if (o.cap) out = capped(out);
    return withoutVisuals(o.slim ? o.slim(out) : out);
  }) as AnyServerTool;
}

type CalcInput = {
  set?: Record<string, unknown>; tables?: Record<string, unknown>; batches?: unknown;
  customer?: unknown; sources?: Record<string, unknown>;
};

/** Every value a calculate writes without saying where it came from. `unset` and `name` need none. */
export function missingSources(input: CalcInput & Record<string, unknown>): string[] {
  const has = (k: string) => !!input.sources?.[k];
  return [
    ...Object.keys(input.set ?? {}), ...Object.keys(input.tables ?? {}),
    ...(input.batches !== undefined ? ["batches"] : []), ...(input.customer !== undefined ? ["customer"] : []),
  ].filter((k) => !has(k));
}

/** `configs.calculate` with a source required for every written value: no value from nowhere. */
function sourcedCalculate(ctx: CtxOf): AnyServerTool {
  const base = configsRouter.calculate["~orpc"].inputSchemas!.at(-1) as unknown as z.ZodObject;
  // No margin: it is the shop's commercial call, not a value read off a request.
  const input = base.omit({ margin: true }).extend({
    sources: SourcesZ.describe("Where each written value came from, by field key (a parameter, a table, `batches`, `customer`): `{ file, page, quote }` with the exact text read off a file, or `{ chat }` with the user's own words from this chat."),
  });
  return procedureTool("configs.calculate", configsRouter.calculate as AnyProcedure, ctx, {
    input,
    describe: `${getOpenAPIMeta(configsRouter.calculate)?.description ?? ""} A source is the exact text read from a file (with file and page) or the user's own words from this chat. Never write a value you cannot quote.`,
    prepare: (i) => {
      const missing = missingSources(i as CalcInput);
      if (missing.length) throw new Error(`Not written: every value needs a source, and these have none: ${missing.join(", ")}. Quote the file or the user's words, or ask the user.`);
      return i;
    },
  });
}

/** The fields a card needs to draw a row: title, status, figures. Always read, whatever the model
 *  selects, so the card never meets a row without them. */
export const CARD_FIELDS = {
  Quotations: ["DocEntry", "DocNum", "CardCode", "CardName", "DocDate", "DocTotal", "DocCurrency", "DocumentStatus"],
  Orders: ["DocEntry", "DocNum", "CardCode", "CardName", "DocDate", "DocTotal", "DocCurrency", "DocumentStatus"],
  BusinessPartners: ["CardCode", "CardName", "CardType"],
} as const;
type SapEntity = keyof typeof CARD_FIELDS;

/** SAP reads for the chat: three entity sets, the card's fields always in, the total asked for.
 *  Business partners are customers only: the chat looks them up to be a quotation's customer. */
const readSap = (ctx: CtxOf): AnyServerTool =>
  procedureTool("entities.rows", entitiesRouter.rows as AnyProcedure, ctx, {
    cap: true,
    input: z.object({
      entity: z.enum(Object.keys(CARD_FIELDS) as [SapEntity, ...SapEntity[]]).describe("Which SAP records. BusinessPartners are customers only (CardType cCustomer), whatever the filter says"),
      query: ListQueryZ.describe("Fields, filters, sort and search, with SAP's field names"),
    }),
    prepare: (i) => sapRead(i.entity as SapEntity, i.query as ListQuery),
  });

/** What `readSap` sends `entities.rows`: the card's fields in, business partners customers only — so a
 *  customer lookup that selects nothing more is the customer help, which needs no BusinessPartners Read. */
export function sapRead(entity: SapEntity, q: ListQuery) {
  const filter = entity === "BusinessPartners" ? [...q.filter, CUSTOMERS_ONLY] : q.filter;
  return { entity, query: { ...q, filter, select: [...new Set([...q.select, ...CARD_FIELDS[entity]])] }, count: true };
}

/** The two steps over the thread's last drop: propose a quotation with a configured product for it
 *  (read_request, the card the configure skill starts from) and read its values into the block
 *  (extract_values, also the panel's own step on a block's page). In every tool set: a thread's history holds their calls, and
 *  a request naming a tool it does not define is refused. */
function rerunTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  const drop = () => {
    const d = lastDrop(ctx.thread.messages);
    if (!d) throw new Error("No files were dropped in this chat yet: ask the user to drop the client's files.");
    return d;
  };
  return {
    read_request: toolDefinition({
      name: "read_request",
      description: "Read the client's files and text last dropped in this chat, and propose the model, the customer and a name for a new quotation's configured product in a card the user confirms (its Create starts the quotation with it). Nothing is created.",
      inputSchema: z.object({}),
    }).server(async () => {
      const d = drop();
      const parts = await fileParts(ctx.tenantId, d.refs, { threadId: ctx.thread.id, ...(ctx.thread.configId ? { configId: ctx.thread.configId } : {}) });
      return run(() => readRequest(ctx, { parts, text: d.text, meter: { ...ctx.meter, kind: "intake", tools: ["read_request"] } }));
    }) as AnyServerTool,
    extract_values: toolDefinition({
      name: "extract_values",
      description: "Read this configured product's values again from the client's last dropped files and text. It fills empty fields only and turns everything else into questions.",
      inputSchema: z.object({}),
    }).server(async () => {
      if (!ctx.thread.configId) throw new Error("There is no configured product in this chat yet.");
      const configId = ctx.thread.configId;
      return run(() => extractInto({ ...ctx, threadId: ctx.thread.id, tool: "extract_values" }, configId, drop()));
    }) as AnyServerTool,
  };
}

/** The SAP tools, each its b1 procedure. `b1.post` is the user's click and never one of them. */
const B1_TOOLS = ["b1_find", "b1_schema", "b1_read", "b1_write", "b1_copy"] as const;
/** The b1 tools that write. */
const B1_WRITES: ReadonlySet<string> = new Set(["b1_write", "b1_copy"]);
/** The tools that write to SAP: a proposal they answer ends the run (route.ts), like ask_user. */
export const SAP_WRITES: ReadonlySet<string> = new Set([...B1_WRITES, "post_quotation"]);

/** A b1 write's description without its proposal note (b1-router WRITE_NOTE): the chat's SYSTEM says
 *  that rule once for both, and MCP adds its own (CONFIRM_NOTE). */
const b1Gist = (p: AnyProcedure) => (getOpenAPIMeta(p)?.description ?? "").split("Unless auto mode is on")[0]!.trim();

/** The tool's name, which the route's loop strategy stops on. */
export const ASK_USER = "ask_user";

const Question = z.object({
  question: z.string().describe("One short question, in the user's language"),
  options: z.array(z.object({
    label: z.string().describe("The answer as the user would say it, e.g. 'ACME S.L. (C0001)'"),
    description: z.string().optional().describe("Why it may be the one: where it was read, a rule, a past quote"),
  })).min(2).max(6),
  multiple: z.boolean().optional().describe("The user may pick several options"),
});

/** A choice for the user, drawn as buttons (the panel's ChoiceCard). The run ends after it: the
 *  pick comes back as the user's next message, so a value written from it has the user's words as
 *  its source. */
const askUser: AnyServerTool = toolDefinition({
  name: ASK_USER,
  description: "Ask the user to choose between known options: which customer, which option of a field, which of two readings, which model. The panel shows the options as buttons and the user may also type an answer. Your turn ends after this call; the answer comes as the user's next message. One question at a time — except a skill's brief, which may ask up to four at once with `more`.",
  inputSchema: Question.extend({
    more: z.array(Question).max(3).optional()
      .describe("Only where a skill says so (a report's brief): further questions in the same card, all answered with one Send"),
    detail: z.string().optional()
      .describe("Only where a skill says so (a model's plan): what the user reads above the question before choosing, in plain lines"),
  }),
}).server(async () => ({ asked: true, note: "The user answers in their next message." })) as AnyServerTool;

/** The model definition is the model block's, already in the prompt; the option tables are the
 *  page's drawing seeds — a tool searches them with configs_queryPage. */
const slimGet = (out: unknown) => {
  const o = out as { model?: { definition?: unknown }; tables?: unknown };
  if (!o?.model) return out;
  const { definition: _d, ...model } = o.model;
  const { tables: _t, ...rest } = o;
  return { ...rest, model };
};

/** The quotation's procedures as tools, the same in the chat and over MCP: the list (capped, its total
 *  counted), one quotation, and its history; the customers' requests, listed and read. A quotation is made by
 *  posting it (post_quotation), a request's too. */
function quotationTools(ctx: CtxOf): Record<"quotations_rows" | "quotations_get" | "timeline_list" | "requests_rows" | "requests_get", AnyServerTool> {
  const t = (path: string, p: unknown, o?: Parameters<typeof procedureTool>[3]) => procedureTool(path, p as AnyProcedure, ctx, o);
  return {
    quotations_rows: t("quotations.rows", quotationsRouter.rows, { cap: true, prepare: (i) => ({ ...i, count: true }) }),
    quotations_get: t("quotations.get", quotationsRouter.get),
    timeline_list: t("quotations.timeline.list", quotationsRouter.timeline.list, { name: "timeline_list" }),
    requests_rows: t("requests.rows", requestsRouter.rows, { cap: true }),
    requests_get: t("requests.get", requestsRouter.get),
  };
}

/** `configs.create` in the chat (configure-lines spec §5.11): the chat becomes the configuration's
 *  (startConfiguration) and the run goes on with it, as its page's chat would — its model block and what is missing
 *  in the answer. A view that cannot be built yet leaves the run a configs_get away from it. */
function createTool(ctx: ToolCtx): AnyServerTool {
  const p = configsRouter.create;
  type Input = { modelId: string; lines?: DocLine[] };
  return toolDefinition({
    name: "configs_create",
    description: `${getOpenAPIMeta(p)?.description ?? ""} This chat becomes the configuration's chat; the answer carries its model (parameters, options, rules) and what is still missing, so you go on with it at once: write what the user already told you with configs_calculate.`,
    inputSchema: p["~orpc"].inputSchemas!.at(-1) as unknown as z.ZodType<Input>,
  }).server(async (input) => run(async () => {
    const r = await startConfiguration(ctx, ctx.thread, input as Input);
    ctx.meter.configId = r.configId;
    const v = await configView(ctx.tenantId, configVisible(ctx.tenantId, r.configId)).catch(() => null);
    return v ? { ...r, model: modelBlock(v.live.model.definition, v.view.form, v.live.lookups.tables), missing: v.view.missing.map((m) => m.message) } : r;
  })) as AnyServerTool;
}

/** post_quotation's input: the quotation to post, as SAP's create form holds it. Its command id is the server's. */
const PostZ = PostInputZ.pick({ header: true, lines: true, requestId: true, dealId: true });
type PostArgs = z.infer<typeof PostZ>;
const POST_GIST = "Post a quotation to SAP as a Sales Quotation: its header (SAP's field names, CardCode required) and its lines (SAP DocumentLine fields). A configured line is on its model's quote item and tagged `U_CF_Config` with its configuration (configs_create), its lines exactly the configuration's (configs_get's `lines`): Confire prices it and adds its alternative lines; a plain line is an SAP item with its quantity. `requestId` posts a portal customer's request (its header and lines as requests_get reads them). A posted quotation is changed from its page, not here. It never mails the customer.";

/** Why a quotation cannot be posted from here, or null when it can: before any proposal or confirmation,
 *  so the user never confirms a post SAP would refuse. */
function notPostable(a: PostArgs): { posted: false; note: string } | null {
  if (!a.header.CardCode) return { posted: false, note: "Not posted: the quotation has no customer. Give its header a CardCode." };
  if (!a.lines.length) return { posted: false, note: "Not posted: the quotation has no lines." };
  return null;
}

/** The lines as the post would price them, through the caller's own fence (quotations.priceLines). */
const pricedFor = async (context: ReturnType<typeof contextOf>, a: PostArgs): Promise<DocLine[]> =>
  (await call(quotationsRouter.priceLines, { lines: a.lines, ...(a.requestId ? { requestId: a.requestId } : {}) }, { context })).lines;

/** A post the user confirms: what the panel's card shows and posts with `quotations.post` and this `commandId` —
 *  a retry of the same proposal never makes a second SAP document. */
type QuotationProposal = { op: "post_quotation"; commandId: string; header: QuotationHeader; lines: DocLine[]; requestId?: string; dealId?: string; title: string; message: string };

/** post_quotation in the chat (b1-tools spec §5.3's rule, for a quotation): a proposal the user posts with a
 *  click, unless auto mode is on — and never auto for a portal customer's request, whose content is the client's. */
function chatPost(ctx: ToolCtx): AnyServerTool {
  return toolDefinition({ name: "post_quotation", description: POST_GIST, inputSchema: PostZ }).server(async (args) => run(async () => {
    const a = args as PostArgs;
    const no = notPostable(a);
    if (no) return no;
    const context = contextOf(ctx);
    const commandId = crypto.randomUUID();
    const auto = !a.requestId && await autoWrite(
      { tenantId: ctx.tenantId, userId: ctx.userId, assistantThreadId: ctx.thread.id, assistantClientContent: ctx.taint.client },
      { target: "Quotations" },
    );
    if (auto) return { written: await call(quotationsRouter.post, { ...a, commandId }, { context }) };
    const message = quotationMessage(a.header, await pricedFor(context, a));
    const proposal: QuotationProposal = { op: "post_quotation", commandId, ...a, title: message.split("\n")[0]!, message };
    return { proposal };
  })) as AnyServerTool;
}

/** Every tool by name, for one chat run. */
function allTools(ctx: ToolCtx): Record<string, AnyServerTool> {
  const t = (path: string, p: unknown, o?: Parameters<typeof procedureTool>[3]) => procedureTool(path, p as AnyProcedure, ctx, o);
  return {
    configs_get: t("configs.get", configsRouter.get, { slim: slimGet }),
    configs_calculate: sourcedCalculate(ctx),
    configs_queryPage: t("configs.queryPage", configsRouter.queryPage, { cap: true }),
    configs_similar: t("configs.similar", configsRouter.similar),
    configs_select: t("configs.select", configsRouter.select),
    configs_models: t("configs.models", configsRouter.models),
    ...quotationTools(ctx),
    configs_create: createTool(ctx),
    post_quotation: chatPost(ctx),
    home_overview: t("home.overview", homeRouter.overview),
    entities_rows: readSap(ctx),
    beas_schema: t("b1.beasSchema", b1Router.beasSchema, { name: "beas_schema" }),
    beas_read: t("b1.beasRead", b1Router.beasRead, { name: "beas_read" }),
    ...Object.fromEntries(B1_TOOLS.map((n) => {
      const p = b1Router[n.slice(3) as keyof typeof b1Router];
      return [n, t(`b1.${n.slice(3)}`, p, B1_WRITES.has(n) ? { describe: b1Gist(p as AnyProcedure) } : undefined)];
    })),
    // The report of a report's chat (reports spec §5.1): the procedure refuses any other chat.
    report_set: t("reports.set", reportsRouter.set, { name: "report_set" }),
    [ASK_USER]: askUser,
    model_guide: modelGuideTool(ctx),
    ...rerunTools(ctx),
    ...modelTools(ctx),
    ...masterdataTools(ctx),
  };
}

/** The procedure behind a tool name, for checking what a tool set may reach. */
export function procedureOf(name: string): AnyProcedure | undefined {
  const map: Record<string, unknown> = {
    configs_get: configsRouter.get, configs_calculate: configsRouter.calculate, configs_queryPage: configsRouter.queryPage,
    configs_similar: configsRouter.similar, configs_select: configsRouter.select, configs_models: configsRouter.models,
    configs_create: configsRouter.create,
    quotations_rows: quotationsRouter.rows, quotations_get: quotationsRouter.get,
    requests_rows: requestsRouter.rows, requests_get: requestsRouter.get,
    post_quotation: quotationsRouter.post, timeline_list: quotationsRouter.timeline.list,
    home_overview: homeRouter.overview, entities_rows: entitiesRouter.rows, report_set: reportsRouter.set,
    beas_schema: b1Router.beasSchema, beas_read: b1Router.beasRead,
    model_get: modelsRouter.check, model_edit: modelsRouter.check, model_versions: modelsRouter.versions, model_restore: modelsRouter.version,
    masterdata_list: masterdataRouter.list, masterdata_entities: masterdataRouter.entities, masterdata_fields: masterdataRouter.fields,
    masterdata_queryPage: masterdataRouter.queryPage, masterdata_propose: masterdataRouter.list,
    ...Object.fromEntries(B1_TOOLS.map((n) => [n, b1Router[n.slice(3) as keyof typeof b1Router]])),
  };
  return map[name] as AnyProcedure | undefined;
}

/** JSON Schema keywords whose value is data, and those whose value maps names to schemas. */
const DATA_KEYS = new Set(["enum", "const", "default", "examples"]);
const MAP_KEYS = new Set(["properties", "patternProperties", "$defs", "definitions"]);

/** A tool's JSON Schema less what tells the model nothing: zod's regex beside a `format` (a uuid's is
 *  166 characters), an integer's ±2^53 bounds, a record's `propertyNames: { type: "string" }`. ~2.4k
 *  tokens of every chat request and of the MCP tool list (2026-12-02). */
export function leanSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(leanSchema);
  if (!s || typeof s !== "object") return s;
  const o = s as Record<string, unknown>;
  return Object.fromEntries(Object.entries(o).flatMap(([k, v]): [string, unknown][] => {
    if (k === "pattern" && "format" in o) return [];
    if ((k === "minimum" || k === "maximum") && Math.abs(v as number) === Number.MAX_SAFE_INTEGER) return [];
    if (k === "propertyNames" && JSON.stringify(v) === '{"type":"string"}') return [];
    if (DATA_KEYS.has(k)) return [[k, v]];
    if (MAP_KEYS.has(k) && v && typeof v === "object") return [[k, Object.fromEntries(Object.entries(v).map(([n, p]) => [n, leanSchema(p)]))]];
    return [[k, leanSchema(v)]];
  }));
}

/** The tool as sent, chat and MCP alike: its schema's JSON leaned, its input still validated by zod. */
function lean(tool: AnyServerTool): AnyServerTool {
  type Json = { input: (o: { target: string }) => Record<string, unknown> };
  const std = (tool.inputSchema as { "~standard"?: { jsonSchema?: Json } } | undefined)?.["~standard"];
  const json = std?.jsonSchema;
  if (!json) return tool;
  const input = (o: { target: string }) => leanSchema(json.input(o)) as Record<string, unknown>;
  return { ...tool, inputSchema: { "~standard": { ...std, jsonSchema: { ...json, input } } } } as AnyServerTool;
}

/** A chat run's tools: `CHAT_TOOLS`, in its (sorted) order — the same on every page; a skill's own go
 *  out once the thread loads it (`skillTools`). */
export function chatTools(ctx: ToolCtx): AnyServerTool[] {
  const all = allTools(ctx);
  return CHAT_TOOLS.map((n) => {
    const tool = all[n];
    if (!tool) throw new Error(`No assistant tool '${n}'`);
    return lean(tool);
  });
}

const LATER = new Set(Object.values(SKILL_TOOLS).flat());

/** The tools a history brings: a skill's own once it loads that skill, and every tool it called (a
 *  request must define each tool its history names). */
function broughtBy(messages: ModelMessage[]): Set<string> {
  const on = new Set<string>();
  for (const c of messages.flatMap((m) => m.toolCalls ?? [])) {
    on.add(c.function.name);
    if (c.function.name !== LOAD_SKILL) continue;
    try {
      for (const name of SKILL_TOOLS[(JSON.parse(c.function.arguments) as { name?: string }).name ?? ""] ?? []) on.add(name);
    } catch { /* arguments that do not parse load nothing */ }
  }
  return on;
}

/**
 * The chat's tools on the wire: the run's `tools` less a skill's own (SKILL_TOOLS), which join from the
 * model call after the thread loads that skill — the model skill's ~8.2k tokens and report_set's ~4.5k,
 * of every turn that loads neither (2026-12-02). With the adapter's tools channel (model.ts `chatAdapter`) the engine sends
 * them as a `tool_addition` where they joined, so the cached prefix and earlier thinking hold; a later
 * run of the thread brings them again from its history. Runs before every model call, so idempotent.
 */
export function skillTools(all: AnyServerTool[]): ChatMiddleware {
  return {
    name: "skill-tools",
    onConfig: (_ctx, config) => {
      const on = broughtBy(config.messages);
      return { tools: [...config.tools.filter((x) => !LATER.has(x.name)), ...all.filter((x) => LATER.has(x.name) && on.has(x.name))] };
    },
  };
}

// --- MCP (assistant spec §4.10) ------------------------------------------------------------------

/** What the user's AI may call over MCP: the chat's tools, less those that need a Confire thread
 *  (ask_user — its own chat asks; read_request/extract_values — it reads the files itself), with
 *  configs_create bare (no thread to adopt the configuration), plus the SAP writes, each
 *  confirmed by the user before it posts, and the model guide and the model and masterdata tools, whose
 *  writes save once the admin accepts (model-tools.ts). `b1.post` is never a tool. */
export function mcpTools(ctx: (call: unknown) => CallCtx): AnyServerTool[] {
  const t = (path: string, p: unknown, o?: Parameters<typeof procedureTool>[3]) => procedureTool(path, p as AnyProcedure, ctx, o);
  const q = quotationTools(ctx);
  return [
    q.quotations_rows,
    q.quotations_get,
    q.timeline_list,
    q.requests_rows,
    q.requests_get,
    t("configs.models", configsRouter.models),
    t("configs.create", configsRouter.create),
    t("configs.get", configsRouter.get, { slim: slimGet }),
    sourcedCalculate(ctx),
    t("configs.queryPage", configsRouter.queryPage, { cap: true }),
    t("configs.similar", configsRouter.similar),
    t("configs.select", configsRouter.select),
    t("home.overview", homeRouter.overview),
    readSap(ctx),
    t("b1.find", b1Router.find),
    t("b1.schema", b1Router.schema),
    t("b1.beasSchema", b1Router.beasSchema, { name: "beas_schema" }),
    t("b1.read", b1Router.read),
    t("b1.beasRead", b1Router.beasRead, { name: "beas_read" }),
    confirmedB1("b1_write", b1Router.write as AnyProcedure, ctx),
    confirmedB1("b1_copy", b1Router.copy as AnyProcedure, ctx),
    postQuotation(ctx),
    modelGuideTool(ctx),
    ...mcpModelTools(ctx),
  ].map((tool) => ({ ...lean(tool), metadata: { ...tool.metadata, annotations: HINTS[tool.name as McpToolName] } }));
}

/** The names mcpTools registers: the MCP surface, which the tests hold to exactly. */
export const MCP_TOOL_NAMES = [
  "quotations_rows", "quotations_get", "timeline_list", "requests_rows", "requests_get",
  "configs_models", "configs_create", "configs_get", "configs_calculate", "configs_queryPage", "configs_similar", "configs_select",
  "home_overview", "entities_rows",
  "b1_find", "b1_schema", "beas_schema", "b1_read", "beas_read", "b1_write", "b1_copy", "post_quotation",
  "model_guide", "model_get", "model_edit", "model_versions", "model_restore",
  "masterdata_list", "masterdata_entities", "masterdata_fields", "masterdata_queryPage", "masterdata_propose",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** What only an admin may call: the model and masterdata tools, whose procedures are admin-only
 *  (assistant-tools.test.ts checks each). Hidden from a member's list, and each procedure still refuses.
 *  Read at call time: model-tools.ts imports this module back. */
const adminOnly = (n: string) => ([...MODEL_TOOLS, ...MASTERDATA_TOOLS] as string[]).includes(n);

/** What needs the Configurator (licensing spec): hidden without it, and each procedure still refuses.
 *  Quotations, their step and timeline are base, and so is posting one of SAP items. */
export const CONFIGURATOR_TOOLS: ReadonlySet<McpToolName> = new Set(MCP_TOOL_NAMES.filter((n) => /^(configs|model|masterdata)_/.test(n)));

/** The MCP surface of a role on a license. */
export function mcpToolNames(role: "admin" | "staff", lic: Effective): McpToolName[] {
  return MCP_TOOL_NAMES.filter((n) => (role === "admin" || !adminOnly(n)) && (lic.configurator || !CONFIGURATOR_TOOLS.has(n)));
}

/** MCP tool annotations: a client may run a read-only tool without asking, and warns before a
 *  destructive one (one that can overwrite or close what is there; else it only adds). Typed over the
 *  names, so no tool goes unmarked — an unmarked tool is destructive to the client. */
type Hints = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
const READS: Hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADDS: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const EDITS: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const POSTS: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const HINTS: Record<McpToolName, Hints> = {
  quotations_rows: READS, quotations_get: READS, timeline_list: READS, requests_rows: READS, requests_get: READS,
  configs_models: READS, configs_get: READS, configs_queryPage: READS, configs_similar: READS,
  home_overview: READS, entities_rows: READS,
  b1_find: READS, b1_schema: READS, beas_schema: READS, b1_read: READS, beas_read: READS,
  model_guide: READS, model_get: READS, model_versions: READS,
  masterdata_list: READS, masterdata_entities: READS, masterdata_fields: READS, masterdata_queryPage: READS,
  configs_create: ADDS,
  // A value or a pick replaced is gone; the same call twice leaves the same configuration.
  configs_calculate: EDITS, configs_select: EDITS,
  // A model save is a new version, but the model the shop quotes from changes.
  model_edit: POSTS, model_restore: POSTS, masterdata_propose: POSTS,
  // SAP: an update overwrites, a copy closes its base lines.
  b1_write: POSTS, b1_copy: POSTS, post_quotation: POSTS,
};

const CONFIRM_NOTE = "It posts nothing by itself: Confire asks the user to confirm in this client, showing exactly what will be written, and posts only when they accept. Tell the user in one sentence what you are about to propose before you call it, and never say it was posted unless the answer has `written`.";

/** One value as the confirmation shows it. */
export const shown = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
};

/** The confirmation of a proposal, built here from what will be posted, never from the AI's words. */
export function proposalMessage(p: Proposal): string {
  const rows = Object.entries(p.changes ?? {}).map(([k, c]) => p.op === "update" ? `• ${k}: ${shown(c.before)} → ${shown(c.after)}` : `• ${k}: ${shown(c.after)}`);
  return [`${p.title ?? `${p.op} ${p.entity}`} — post to SAP?`, ...rows].join("\n");
}

/** The confirmation of a bulk proposal: every record on its own line, none cut (BATCH_CAP keeps it
 *  readable), built from what will be posted. */
export function manyMessage(p: ManyProposal): string {
  const keyText = (k: unknown) => (typeof k === "object" ? JSON.stringify(k) : String(k));
  const rows = p.rows.map((r) => `• ${keyText(r.key)} · ${p.fields.map((f, i) => `${f}: ${shown(r.before[i])} → ${shown(r.after[i])}`).join(" · ")}`);
  return [`${p.title} — post to SAP?`, ...rows, ...(p.unchanged ? [`(${p.unchanged} already had these values)`] : [])].join("\n");
}

/** The header fields a confirmation names, besides the customer. */
const SHOWN_HEADER = ["NumAtCard", "DocDate", "DocDueDate", "DocCurrency", "SalesPersonCode", "Comments"] as const;

/** A quotation as it will post, built from its view, never from the AI's words: the customer, the header, every
 *  line — each configured product's lines under its name. An empty price is SAP's, set on post. */
function quotationMessage(h: QuotationHeader, lines: DocLine[]): string {
  const price = (p: unknown) => (typeof p === "number" ? shown(p) : "SAP's price");
  const rows = lines.map((l) =>
    `  – ${l.ItemCode}${typeof l.ItemDescription === "string" && l.ItemDescription ? ` ${l.ItemDescription}` : ""} × ${l.Quantity} @ ${price(l.UnitPrice)}${l.LineType === "dlt_Alternative" ? " (alternative)" : l.U_CF_Config ? " (configured)" : ""}`);
  return [
    `Post a SAP quotation for ${shown(h.CardName ?? h.CardCode)} (${shown(h.CardCode)})?`,
    ...SHOWN_HEADER.filter((k) => h[k] !== undefined && h[k] !== null && h[k] !== "").map((k) => `• ${k}: ${shown(h[k])}`),
    `• Lines (${lines.length}):`, ...rows,
  ].join("\n");
}

/** @tanstack/ai-mcp's error for a declined or cancelled input request (its `inputDeclinedMessage`,
 *  which the package does not export). */
const inputDeclinedMessage = "The user did not accept the input request.";

/** Why a write did not happen, worded per writer: SAP's here, a model's in model-tools.ts. */
export type ConfirmNotes = { none: string; declined: string; unsupported: string };
const POST_NOTES: ConfirmNotes = {
  none: "Not posted: this connection cannot ask the user to confirm.",
  declined: "Not posted: the user declined.",
  // ponytail: elicitation only — an approval page in Confire for MCP clients that cannot elicit.
  unsupported: "Not posted: this MCP client cannot ask the user to confirm a write, so nothing reaches SAP from it. The user can make the change in Confire.",
};

/** Ask the user to confirm, through the MCP client (elicitation). Resolves null when they accept, and
 *  otherwise the note saying why not. Spec 2026 ends the call here and runs the tool again with the
 *  answer, so everything before this runs twice — preparing a proposal reads SAP again, and its ETag
 *  decides. patches/@tanstack%2Fai-mcp: the form is empty, so the client shows Accept/Decline, not a
 *  `value` field. */
export async function confirmed(toolCall: unknown, message: string, notes: ConfirmNotes = POST_NOTES): Promise<string | null> {
  const ask = (toolCall as { context?: { requestInput?: (r: { message: string }) => Promise<unknown> } })?.context?.requestInput;
  if (!ask) return notes.none;
  try {
    await ask({ message });
    return null;
  } catch (e) {
    if (e instanceof ToolInputRequiredError) throw e;
    if (e instanceof Error && e.message === inputDeclinedMessage) return notes.declined;
    return notes.unsupported;
  }
}

/** What a confirmation showed, by caller and arguments, for a few minutes. Spec 2026 elicitation runs the
 *  tool again with the answer, and a run again would find other records and values than the user read: the
 *  accept posts exactly what was shown — a bulk write's proposal, whose ETags catch a record changed since; a
 *  quotation's commandId, which a request changed since no longer matches.
 *  ponytail: in memory — one staff process holds the MCP sessions (mcp.ts); share it if that changes. */
const shownBefore = new Map<string, { at: number; value: unknown }>();
const SHOWN_MS = 10 * 60_000;
const recall = <T>(key: string): T | undefined => {
  for (const [k, v] of shownBefore) if (Date.now() - v.at > SHOWN_MS) shownBefore.delete(k);
  return shownBefore.get(key)?.value as T | undefined;
};
const remember = (key: string, value: unknown) => shownBefore.set(key, { at: Date.now(), value });
/** One MCP call's identity: its user, workspace, tool and arguments. */
const callKey = (c: CallCtx, name: string, args: unknown) => JSON.stringify([c.mcpUserId, c.headers.get(TENANT_HEADER), name, args]);

/** b1_write/b1_copy over MCP: the same procedure (auto mode never applies to an MCP call, auto.ts), so it
 *  answers a proposal; the user confirms it; then b1.post posts exactly that proposal, re-checked with
 *  its ETag (a record changed since is CONFLICT). A b1_write of many records answers one bulk proposal:
 *  one confirmation listing them all, then b1.postMany posts each with its ETag (one changed since
 *  fails alone, named in `failed`). */
function confirmedB1(name: "b1_write" | "b1_copy", p: AnyProcedure, ctx: (call: unknown) => CallCtx): AnyServerTool {
  return toolDefinition({
    name,
    description: `${b1Gist(p)} ${CONFIRM_NOTE}`,
    inputSchema: p["~orpc"].inputSchemas!.at(-1) as z.ZodType,
  }).server(async (args: unknown, toolCall: unknown) => {
    const c = ctx(toolCall);
    const context = contextOf(c);
    const id = callKey(c, name, args);
    let proposal = recall<ManyProposal>(id) as Proposal | ManyProposal | undefined;
    if (!proposal) {
      const out = await run(() => call(p, args, { context })) as { proposal?: Proposal | ManyProposal };
      if (!out.proposal) return out; // nothing to change, or written already: cannot happen over MCP (autoWrite), kept honest
      proposal = out.proposal;
      if (proposal.op === "updateMany") remember(id, proposal);
    }
    const many = proposal.op === "updateMany";
    const no = await confirmed(toolCall, proposal.op === "updateMany" ? manyMessage(proposal) : proposalMessage(proposal)); // spec 2026's first run ends here, the entry kept
    shownBefore.delete(id);
    if (no) return { posted: false, note: no };
    return run(() => call((many ? b1Router.postMany : b1Router.post) as AnyProcedure, { proposal }, { context }));
  }) as AnyServerTool;
}

/** post_quotation over MCP: the quotation as it will post, confirmed by the user, then `quotations.post` with the
 *  command id of what was shown (a retry posts no second document). Auto mode never applies over MCP. */
function postQuotation(ctx: (call: unknown) => CallCtx): AnyServerTool {
  return toolDefinition({ name: "post_quotation", description: `${POST_GIST} ${CONFIRM_NOTE}`, inputSchema: PostZ })
    .server(async (args: unknown, toolCall: unknown) => {
      const a = args as PostArgs;
      const c = ctx(toolCall);
      const context = contextOf(c);
      const key = callKey(c, "post_quotation", args);
      let shown = recall<{ commandId: string; message: string }>(key);
      if (!shown) {
        const refused = notPostable(a);
        if (refused) return refused;
        shown = { commandId: crypto.randomUUID(), message: quotationMessage(a.header, await pricedFor(context, a)) };
        remember(key, shown);
      }
      const no = await confirmed(toolCall, shown.message); // spec 2026's first run ends here, the entry kept
      shownBefore.delete(key);
      if (no) return { posted: false, note: no };
      const commandId = shown.commandId;
      return run(() => call(quotationsRouter.post, { ...a, commandId }, { context }));
    }) as AnyServerTool;
}
