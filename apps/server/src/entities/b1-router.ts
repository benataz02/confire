import { ORPCError } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { AggSpecZ, canRead, canWrite, FilterCondZ, FilterScalarZ, ListQueryZ, type AggSpec, type FilterCond, type ListQuery, type SapAccess } from "@confire/db";
import { CATEGORY_NAMES, categoriesOf, type B1EntitySchema, type B1Field, type Key } from "@confire/b1";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { beasSchemas, entityList, entitySchema } from "./entity-meta.ts";
import { scalarFields } from "./entity-list.ts";
import { profileOf } from "./entity-profiles.ts";
import { bad, LIST_CAP, readOne, readRows } from "./entity-read.ts";
import {
  collectionOf, CopyInputZ, EntityZ, KeyZ, postWrite, prepareWrite, unknownNames,
  type CopyInput, type Posted, type Prepared, type WriteCtx,
} from "./entity-write.ts";
import { flowsFrom } from "./doc-copy.ts";
import { autoWrite } from "../assistant/auto.ts";
import { t } from "../platform/i18n/index.ts";
import { assertSap } from "../access/sap-access.ts";
import { sidesOf } from "../lifecycle/lifecycle.ts";

// The SAP tools (b1-tools spec §5.1): one implementation for the in-app assistant (tools.ts makes each
// procedure a tool, `b1.read` → `b1_read`) and, in phase 3, MCP (`@orpc/mcp`). MCP gets the bare
// procedures, so every tool behaviour lives in the handlers — the caps, the strict names, the
// proposals; the chat adds nothing. `b1.post` is the user's click and is never a tool.
//
// Reads go over every entity set the Service Layer exposes that the user may read (sap-access.ts):
// find leaves the others out, schema and read refuse them. Writes go to every set the user may write, with
// every field of its schema — the `schema` field rule — and answer a proposal unless auto mode is on
// (assistant/auto.ts).

const MAX_FOUND = 30;

const ctxOf = async (c: { tenantId: string; userId: string; sapAccess: () => Promise<SapAccess> }): Promise<WriteCtx> => {
  const { b1, companyDb } = await tenantConnector(c.tenantId);
  return { tenantId: c.tenantId, b1, companyDb, userId: c.userId, access: await c.sapAccess() };
};
const schemaOf = (c: WriteCtx, entity: string) => viaB1(() => entitySchema(c.tenantId, c.b1, entity)).catch(bad);

// --- schema, compact -------------------------------------------------------------------------------

type CompactField = { name: string; type: string; label?: string; values?: string[]; required?: true; ref?: string };

function compact(f: B1Field, required: Set<string>): CompactField {
  return {
    name: f.name,
    type: f.kind,
    ...(f.label && f.label !== f.name ? { label: f.label } : {}),
    // B1's member names are what the Service Layer sends and filters on (bost_Open, cCustomer).
    ...(f.options?.length ? { values: f.options.map((o) => o.label) } : {}),
    ...(required.has(f.name) ? { required: true as const } : {}),
    ...(f.lookup ? { ref: `${f.lookup.entitySet}.${f.lookup.keyField}` } : {}),
  };
}

/** A set's compact fields, or one collection's (b1.schema, b1.beasSchema). */
function described(schema: B1EntitySchema, collection: string | undefined, required = new Set<string>()) {
  if (collection) {
    const col = collectionOf(schema, collection);
    if (!col) throw unknownNames(schema.name, [{ name: collection, among: schema.fields.filter((f) => f.kind === "collection").map((f) => f.name) }]);
    return { entity: schema.name, collection: col.name, fields: (col.fields ?? []).map((f) => compact(f, new Set())) };
  }
  return {
    entity: schema.name,
    ...(schema.label !== schema.name ? { label: schema.label } : {}),
    keys: schema.keys,
    fields: scalarFields(schema).map((f) => compact(f, required)),
    collections: schema.fields.filter((f) => f.kind === "collection").map((f) => ({
      name: f.name, fields: f.fields?.length ?? 0, ...(required.has(f.name) ? { required: true } : {}),
    })),
  };
}

// --- strict names ------------------------------------------------------------------------------------

/** Every name a list query uses must be the schema's — checked before compileList, which drops an
 *  unknown select/orderby on purpose (a saved view outliving a UDF). A select may name a collection;
 *  a filter, a sort or a search field only a scalar. */
function checkQueryNames(schema: B1EntitySchema, q: ListQuery, agg?: AggSpec, tool?: string): void {
  const all = schema.fields.map((f) => f.name);
  const scalars = scalarFields(schema).map((f) => f.name);
  const allSet = new Set(all);
  const scalarSet = new Set(scalars);
  const wrong = [
    ...q.select.filter((n) => !allSet.has(n)).map((name) => ({ name, among: all })),
    ...[...q.filter.map((c) => c.field), ...q.orderby.map((o) => o.field), ...(q.searchFields ?? []),
      ...(agg ? [...agg.groupBy, ...agg.measures.flatMap((m) => (m.field ? [m.field] : []))] : [])]
      .filter((n) => !scalarSet.has(n)).map((name) => ({ name, among: scalars })),
  ];
  const seen = new Set<string>();
  const unique = wrong.filter((w) => !seen.has(w.name) && !!seen.add(w.name));
  if (unique.length) throw unknownNames(schema.name, unique, tool);
}

/** The most rows b1.read's `top` may ask for when the select names scalar fields only (an aggregate's
 *  groups, too). Never 0 (`odata.maxpagesize=0` is every row): an unbounded answer would overflow the
 *  model's context and the month's budget. The default is LIST_CAP: a report's chat that got 500 rows
 *  by default, just to look at the data, wrote 167k tokens to the cache for nothing. */
const NARROW_CAP = 500;
const QueryZ = ListQueryZ.partial();
const normal = (q: z.infer<typeof QueryZ> | undefined): ListQuery =>
  ({ ...q, select: q?.select ?? [], filter: q?.filter ?? [], orderby: q?.orderby ?? [] });

/** A list as the model reads it: each field named once, each row its values in that order. A narrow
 *  row's repeated keys and B1's per-row `@odata.etag` were two thirds of its tokens; an aggregate's
 *  `@odata.id` is always null. A list's etag is
 *  never a write's: b1_write takes the one a keyed read answers, and preparing it reads again. */
export function table(rows: Record<string, unknown>[]) {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !k.startsWith("@odata."));
  return { columns, rows: rows.map((r) => columns.map((c) => r[c] ?? null)) };
}

/** A quotation's step is Confire's, not SAP's: `QuotationId`/`Step` ride on its rows (null: Confire has no side of it,
 *  as entities.rows). */
async function withSteps(c: { tenantId: string; companyDb: string | null }, entity: string, rows: Record<string, unknown>[]) {
  if (entity !== "Quotations" || !rows.length) return rows;
  const sides = await sidesOf(c.tenantId, c.companyDb, rows.map((r) => Number(r.DocEntry)).filter(Number.isInteger));
  return rows.map((r) => {
    const s = sides.get(Number(r.DocEntry));
    return { ...r, QuotationId: s?.id ?? null, Step: s?.step ?? null };
  });
}

// --- proposals -----------------------------------------------------------------------------------

type Change = { before: unknown; after: unknown };
const ProposalZ = z.object({
  op: z.enum(["create", "update", "copy"]),
  entity: EntityZ,
  key: KeyZ.optional(),
  etag: z.string().optional(),
  /** the exact data a create/update posts; a copy's input */
  payload: z.record(z.string(), z.unknown()),
  changes: z.record(z.string(), z.object({ before: z.unknown(), after: z.unknown() })).optional(),
  title: z.string().optional(),
});
export type Proposal = z.infer<typeof ProposalZ>;

/** An update's lines: each line sent as it is now (by LineNum, the fields it changes) and as it will
 *  be. B1 merges a PATCHed collection by LineNum: a line without one is added, an unsent one kept. */
function linesBefore(now: unknown, sent: unknown): unknown {
  if (!Array.isArray(sent) || !Array.isArray(now)) return null;
  return sent.map((l: Record<string, unknown>) => {
    const cur = now.find((x: Record<string, unknown>) => l.LineNum !== undefined && x.LineNum === l.LineNum) as Record<string, unknown> | undefined;
    return cur ? Object.fromEntries(Object.keys(l).map((k) => [k, cur[k] ?? null])) : null;
  });
}

function proposalOf(p: Prepared): Proposal {
  const changes: Record<string, Change> = {};
  for (const [k, after] of Object.entries(p.payload)) {
    const before = p.op === "update" && p.before ? (Array.isArray(after) ? linesBefore(p.before[k], after) : p.before[k] ?? null) : null;
    changes[k] = { before, after };
  }
  if (p.op === "copy") {
    const src = p.input;
    // What posting it makes first (planCopy): shown, since each is a SAP write of its own.
    if (p.make.length)
      changes[t("B1_NEW_ITEMS")] = { before: null, after: p.make.map((m) => ({ ItemCode: m.code, ItemName: m.name, [t("B1_ITEM_COPY_OF")]: m.from })) };
    if (p.parts.length)
      changes[t("B1_QUOTE_LINES")] = {
        before: p.parts.map((l) => ({ DocEntry: l.docEntry, LineNum: l.lineNum, ItemCode: l.generic })),
        after: p.parts.map((l) => ({ DocEntry: l.docEntry, LineNum: l.lineNum, ItemCode: l.item })),
      };
    return {
      op: "copy", entity: p.entity, payload: src as unknown as Record<string, unknown>, changes,
      title: t("B1_TITLE_COPY", src.sourceEntity, src.docEntries.join(", "), p.entity),
    };
  }
  if (p.op === "create") return { op: "create", entity: p.entity, payload: p.payload, changes, title: t("B1_TITLE_CREATE", p.entity) };
  const num = p.before?.DocNum ?? (typeof p.key === "object" ? JSON.stringify(p.key) : p.key);
  return { op: "update", entity: p.entity, key: p.key, etag: p.etag, payload: p.payload, changes, title: t("B1_TITLE_UPDATE", p.entity, String(num)) };
}

const linkOf = (entity: string, key: Key | null) =>
  key === null ? null : `/${entity}/${encodeURIComponent(typeof key === "object" ? JSON.stringify(key) : String(key))}`;

function written(p: Posted) {
  const docNum = p.row.DocNum;
  return {
    written: { entity: p.entity, key: p.key, ...(typeof docNum === "number" || typeof docNum === "string" ? { docNum } : {}) },
    row: p.row,
    link: linkOf(p.entity, p.key),
  };
}

type Ctx = { tenantId: string; userId: string; assistantThreadId?: string; assistantClientContent?: boolean; mcpUserId?: string };

/** Post it, or answer it as a proposal: auto mode decides (§5.3). */
async function postOrPropose(c: Ctx, w: WriteCtx, p: Prepared) {
  return (await autoWrite(c, { target: p.entity })) ? written(await postWrite(w, p)) : { proposal: proposalOf(p) };
}

// --- many records (bulk spec 2026-12-02) -----------------------------------------------------------

/** Records one bulk write may touch: every one is a line of the confirmation, none hidden. */
const BATCH_CAP = 200;

/** A bulk update as one proposal, compact (the chat's model reads it): `before`/`after` in `fields`
 *  order, each row with the ETag it was read with. */
const ManyProposalZ = z.object({
  op: z.literal("updateMany"),
  entity: EntityZ,
  title: z.string(),
  fields: z.array(z.string()).min(1),
  rows: z.array(z.object({ key: KeyZ, etag: z.string(), before: z.array(z.unknown()), after: z.array(z.unknown()) })).min(1).max(BATCH_CAP),
  /** records left out: they already had these values */
  unchanged: z.number().int().optional(),
});
export type ManyProposal = z.infer<typeof ManyProposalZ>;
export type ManyPosted = { written: { entity: string; count: number }; failed: { key: Key; code: string; message: string }[] };
type ManyWrite = { key: Key; etag?: string; data: Record<string, unknown> };

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const forbidden = (entity: string) => new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", entity) });

/** Every write through the one write core (its access, field rule and ETag), each record read for its
 *  before → after; records that would not change are left out. Auto mode decides, as for one write. */
async function proposeMany(context: Ctx, c: WriteCtx, entity: string, writes: ManyWrite[]) {
  const fields = Object.keys(writes[0]!.data);
  const seen = new Set<string>();
  const rows: ManyProposal["rows"] = [];
  for (const w of writes) {
    let p: Prepared;
    try {
      p = await prepareWrite(c, "schema", { op: "update", entity, key: w.key, etag: w.etag, data: w.data }, { readBefore: true });
    } catch (e) {
      // One bad record among many: name it, so the AI fixes that one rather than reading them all again.
      if (e instanceof ORPCError) throw new ORPCError(e.code, { message: `${typeof w.key === "object" ? JSON.stringify(w.key) : String(w.key)}: ${e.message}` });
      throw e;
    }
    if (p.op !== "update") continue;
    const id = JSON.stringify(p.key);
    if (seen.has(id)) throw new ORPCError("BAD_REQUEST", { message: t("B1_MANY_DUPLICATE", typeof p.key === "object" ? id : String(p.key)) });
    seen.add(id);
    const after = fields.map((f) => p.payload[f] ?? null);
    const before = fields.map((f, i) => (Array.isArray(after[i]) ? linesBefore(p.before?.[f], after[i]) : p.before?.[f] ?? null));
    if (!before.every((b, i) => sameValue(b, after[i]))) rows.push({ key: p.key, etag: p.etag, before, after });
  }
  if (!rows.length) return { unchanged: writes.length, note: t("B1_MANY_UNCHANGED", String(writes.length)) };
  const unchanged = writes.length - rows.length;
  const proposal: ManyProposal = {
    op: "updateMany", entity, title: t("B1_TITLE_UPDATE_MANY", String(rows.length), entity, fields.join(", ")), fields, rows,
    ...(unchanged ? { unchanged } : {}),
  };
  return (await autoWrite(context, { target: entity })) ? postRows(c, proposal) : { proposal };
}

type FromField = { from: string };
const isFrom = (v: unknown): v is FromField => !!v && typeof v === "object" && typeof (v as FromField).from === "string";

/** The rule form: the records a filter finds (at most BATCH_CAP, else refused with the count), each
 *  given `set` with every `{ from }` read off that record (a field of the same type). The AI names the
 *  change, never the values. */
async function ruleWrites(c: WriteCtx, entity: string, where: FilterCond[], set: Record<string, unknown>): Promise<ManyWrite[]> {
  const schema = await schemaOf(c, entity);
  const fields = Object.keys(set);
  const from = Object.values(set).filter(isFrom).map((v) => v.from);
  const query: ListQuery = { select: [...new Set([...fields, ...from])], filter: where, orderby: [] };
  checkQueryNames(schema, query);
  // A rule sets ordinary fields only: a key or a collection would fail on every record in SAP.
  const kind = new Map(scalarFields(schema).map((f) => [f.name, f.kind]));
  const bare = fields.filter((f) => schema.keys.includes(f) || !kind.has(f));
  if (bare.length) throw new ORPCError("BAD_REQUEST", { message: t("B1_RULE_TARGET", bare.join(", ")) });
  for (const [f, v] of Object.entries(set))
    if (isFrom(v) && kind.get(v.from) !== kind.get(f))
      throw new ORPCError("BAD_REQUEST", { message: t("B1_RULE_TYPES", v.from, String(kind.get(v.from)), f, String(kind.get(f))) });
  // Every page: a Service Layer may serve fewer rows a page than asked, and the cap counts them all.
  const rows: Record<string, unknown>[] = [];
  let total: number | undefined;
  let cursor: string | undefined;
  do {
    const page = await readRows(c.b1, schema, entity,
      { query: { ...query, select: [...new Set([...schema.keys, ...query.select])] }, pageSize: BATCH_CAP + 1, cursor, count: !cursor },
      { tenantId: c.tenantId, key: "b1-tool" });
    rows.push(...page.rows);
    total ??= page.total ?? undefined;
    cursor = page.rows.length ? page.nextCursor ?? undefined : undefined;
  } while (cursor && rows.length <= BATCH_CAP);
  if (rows.length > BATCH_CAP)
    throw new ORPCError("BAD_REQUEST", { message: t("B1_MANY_TOO_MANY", String(total ?? rows.length), String(BATCH_CAP)) });
  return rows.map((r) => ({
    key: schema.keys.length === 1 ? r[schema.keys[0]!] as Key : Object.fromEntries(schema.keys.map((k) => [k, r[k]])) as Key,
    data: Object.fromEntries(fields.map((f) => { const v = set[f]; return [f, isFrom(v) ? r[v.from] ?? null : v]; })),
  }));
}

/** Post a bulk proposal row by row, each with its own ETag in If-Match (a record changed since is B1's
 *  412 → CONFLICT): a failing row is reported and the rest go on. Updates only, so a retry is safe.
 *  No re-read after the PATCH (the outcome needs no row), so a write that went through is never
 *  reported failed by a read after it. ponytail: sequential, one SL call a row; `$batch` if 200 rows
 *  prove too slow (bulk spec, "Later"). */
async function postRows(c: WriteCtx, p: ManyProposal): Promise<ManyPosted> {
  if (!canWrite(c.access, p.entity)) throw forbidden(p.entity);
  const failed: ManyPosted["failed"] = [];
  let count = 0;
  // SAP out of reach: every further row would wait out the agent's timeout too, so stop calling.
  let down: ORPCError<string, unknown> | null = null;
  for (const r of p.rows) {
    if (down) {
      failed.push({ key: r.key, code: down.code, message: t("B1_MANY_NOT_ATTEMPTED", down.message) });
      continue;
    }
    try {
      const data = Object.fromEntries(p.fields.map((f, i) => [f, r.after[i]]));
      await postWrite(c, await prepareWrite(c, "schema", { op: "update", entity: p.entity, key: r.key, etag: r.etag, data }), { reread: false });
      count++;
    } catch (e) {
      if (e instanceof ORPCError && e.code === "SERVICE_UNAVAILABLE") down = e;
      failed.push({ key: r.key, code: e instanceof ORPCError ? e.code : "INTERNAL_SERVER_ERROR", message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { written: { entity: p.entity, count }, failed };
}

const WRITE_NOTE = "Unless auto mode is on, this writes nothing: it answers a `proposal` that the user posts or discards with a click. In Confire's chat your turn ends on that answer, so say in one short sentence what you propose before you call it. Never say a record was written unless the answer has `written`.";

export const b1Router = {
  find: userProcedure
    .meta(openapi({
      summary: "Find SAP record types",
      description: `Find SAP Business One entity sets by name, label or table (\`query\`, e.g. "invoice", "OINV", "warehouse") or by \`category\` (${CATEGORY_NAMES.join(", ")}). Answers each set's name, label, categories, whether Confire can write it (\`writable\`) and the documents it copies to (\`copyTo\`); at most ${MAX_FOUND}. Called with neither, it lists the categories. Skip it when you know the set's name: b1_read takes SAP's own names directly.`,
    }))
    .input(z.object({
      query: z.string().trim().max(100).optional().describe("Text to look for in the set's name, label or table"),
      category: z.enum(CATEGORY_NAMES as [string, ...string[]]).optional().describe("A business area"),
    }))
    .handler(async ({ input, context }) => {
      if (!input.query && !input.category) return { categories: CATEGORY_NAMES, entities: [], total: 0 };
      const c = await ctxOf(context);
      const access = await context.sapAccess();
      const list = (await viaB1(() => entityList(c.tenantId, c.b1)).catch(bad)).filter((e) => canRead(access, e.name));
      const q = input.query?.toLowerCase();
      const hits = list
        .map((e) => ({ e, cats: categoriesOf(e) }))
        .filter(({ e, cats }) => (!input.category || cats.includes(input.category))
          && (!q || [e.name, e.label, e.table].some((s) => s.toLowerCase().includes(q))))
        // The name itself first, then names that start with it, then the rest.
        .sort((a, b) => rank(a.e.name, q) - rank(b.e.name, q) || a.e.name.localeCompare(b.e.name));
      return {
        entities: hits.slice(0, MAX_FOUND).map(({ e, cats }) => ({
          name: e.name,
          ...(e.label !== e.name ? { label: e.label } : {}),
          categories: cats,
          writable: canWrite(access, e.name),
          copyTo: flowsFrom(e.name).map((f) => f.target).filter((t) => canWrite(access, t)),
        })),
        total: hits.length,
      };
    }),

  schema: userProcedure
    .meta(openapi({
      summary: "An SAP record type's fields",
      description: "The fields of one SAP entity set, compact: its keys, then each field's name, type, label, enum `values` (SAP's member names, which filters and writes use), `required` on create, and `ref` (the set and key a code field points to). Collections (a document's DocumentLines) are listed by name; pass `collection` for a collection's own fields. Only when you need it: a misspelled name in b1_read or b1_write is refused with the closest real names.",
    }))
    .input(z.object({ entity: EntityZ.describe("SAP's entity set name, e.g. Orders"), collection: z.string().optional().describe("A collection of it, e.g. DocumentLines") }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const access = await context.sapAccess();
      const c = await ctxOf(context);
      const schema = await schemaOf(c, input.entity);
      if (input.collection) return described(schema, input.collection);
      return {
        ...described(schema, undefined, new Set(profileOf(input.entity).requiredOnCreate)),
        writable: canWrite(access, schema.name),
        copyTo: flowsFrom(schema.name).map((f) => f.target).filter((t) => canWrite(access, t)),
      };
    }),

  // Beas (the manufacturing add-on) has its own Service Layer and $metadata: what a masterdata query
  // with target `beas` reads. Read-only, like every Beas read in Confire, so find and schema are one.
  beasSchema: userProcedure
    .meta(openapi({
      summary: "Find Beas record types and their fields",
      description: `The Beas (manufacturing) entity sets, which a masterdata query with target \`beas\` reads. Without \`entity\`: the sets whose name or label contains \`query\` (every set when left out), at most ${MAX_FOUND}, and \`total\`. With \`entity\`: its keys, then each field's name, type, label, enum \`values\` and \`ref\`; collections by name, and \`collection\` for one's own fields. Names are Beas' own, case and all.`,
    }))
    .input(z.object({
      entity: z.string().trim().min(1).max(100).optional().describe("A Beas entity set's name, as this tool lists it"),
      collection: z.string().optional().describe("A collection of it"),
      query: z.string().trim().max(100).optional().describe("Without entity: text to look for in a set's name or label"),
    }))
    .handler(async ({ input, context }) => {
      if (input.entity) await assertSap(context, "read", input.entity);
      const { beas } = await tenantConnector(context.tenantId);
      const all = await viaB1(() => beasSchemas(context.tenantId, beas)).catch(bad);
      if (input.entity) {
        const schema = all.find((s) => s.name === input.entity);
        if (!schema) throw new ORPCError("NOT_FOUND", { message: t("ENTITY_SET_UNKNOWN", input.entity) });
        return described(schema, input.collection);
      }
      const access = await context.sapAccess();
      const q = input.query?.toLowerCase();
      const hits = all.filter((s) => canRead(access, s.name) && (!q || [s.name, s.label].some((x) => x.toLowerCase().includes(q))))
        .sort((a, b) => rank(a.name, q) - rank(b.name, q) || a.name.localeCompare(b.name));
      return { entities: hits.slice(0, MAX_FOUND).map((s) => ({ name: s.name, ...(s.label !== s.name ? { label: s.label } : {}) })), total: hits.length };
    }),

  // No `aggregate`: Beas has no `$apply`, and its `$groupby` groups without sum or count (BSL docs,
  // help.beascloud.com/script202609 "$groupby"). `total` is `$inlinecount` (compileList).
  beasRead: userProcedure
    .meta(openapi({
      summary: "Read Beas records",
      description: `Read Beas (manufacturing) records live, read-only, by Beas' own set and field names (beas_schema lists them). With \`key\`: that one record, whole. Else a list: \`query.select\` names fields (empty = every field), \`query.filter\` narrows (eq, ne, gt, ge, lt, le, contains, startswith, in — never on a date or time: Beas refuses them, so sort by the date and read until past the range), \`query.orderby\` sorts (the key, newest first, unless you say), \`query.search\` is free text over string fields. A list answers \`columns\` and \`rows\`, ${LIST_CAP} rows unless \`top\` says more (up to ${NARROW_CAP} when \`query.select\` names fields), \`total\` says how many match and \`nextCursor\` reads the next page. A quotation also carries Confire's \`QuotationId\` and \`Step\` (null until Confire has a side of it). A wrong field name is refused with the closest real ones.`,
    }))
    .input(z.object({
      entity: z.string().trim().min(1).max(100).describe("A Beas entity set's name"),
      key: KeyZ.optional().describe("One record's key"),
      query: QueryZ.optional().describe("A list's fields, filters, sort and search"),
      cursor: z.string().optional().describe("The previous answer's nextCursor"),
      top: z.number().int().min(1).max(NARROW_CAP).optional().describe(`Rows to answer (default ${LIST_CAP})`),
    }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const { beas } = await tenantConnector(context.tenantId);
      const schema = (await viaB1(() => beasSchemas(context.tenantId, beas)).catch(bad)).find((s) => s.name === input.entity);
      if (!schema) throw new ORPCError("NOT_FOUND", { message: t("ENTITY_SET_UNKNOWN", input.entity) });
      if (input.key !== undefined) return { row: (await readOne(beas, schema, input.entity, input.key, true)).row };
      const query = normal(input.query);
      checkQueryNames(schema, query, undefined, "beas_schema");
      const top = Math.min(input.top ?? LIST_CAP, query.select.length ? NARROW_CAP : LIST_CAP);
      const page = await readRows(beas, schema, input.entity, { query, pageSize: top, cursor: input.cursor, count: !input.cursor, beas: true },
        { tenantId: context.tenantId, key: "beas-tool" });
      return { ...table(page.rows.slice(0, top)), keys: page.keys, total: page.total, nextCursor: page.nextCursor };
    }),

  read: userProcedure
    .meta(openapi({
      summary: "Read SAP records",
      description: `Read SAP Business One records live, by SAP's own names: Quotations, Orders, DeliveryNotes, Invoices (key DocEntry; DocNum is the number people say), BusinessPartners (CardCode), Items (ItemCode), or any other set b1_find finds. With \`key\`: that one record, whole, with its \`etag\`. Else a list: \`query.select\` names fields (empty = every scalar field; a collection such as DocumentLines only when named), \`query.filter\` narrows (eq, ne, gt, ge, lt, le, contains, startswith, in), \`query.orderby\` sorts, \`query.search\` is free text over string fields. Enum values are SAP's member names (bost_Open, cCustomer). A list answers \`columns\` and \`rows\`, each row its values in the columns' order. \`top\` rows per call, ${LIST_CAP} unless you say: up to ${NARROW_CAP} when \`query.select\` names only scalar fields, else ${LIST_CAP} — to read many records, name the few fields you need; to see how values are spelled, a few (\`top: 5\`) are enough. \`total\` says how many match and \`nextCursor\` reads the next page. A wrong field name is refused with the closest real ones. \`aggregate\` asks SAP for totals instead of rows — \`groupBy\` fields and \`measures\` (\`sum\`, \`count\`, \`countDistinct\`, \`avg\`, \`min\`, \`max\`, each named by \`as\`), up to ${NARROW_CAP} groups; \`query.filter\` applies first. Use it for any total — never add rows up yourself — and to see which values a field takes (group by it, count): never read rows for that.`,
    }))
    .input(z.object({
      entity: EntityZ.describe("SAP's entity set name"),
      key: KeyZ.optional().describe("One record's key: a number (DocEntry), a code (CardCode, ItemCode), or an object for a composite key"),
      query: QueryZ.optional().describe("A list's fields, filters, sort and search"),
      cursor: z.string().optional().describe("The previous answer's nextCursor"),
      top: z.number().int().min(1).max(NARROW_CAP).optional().describe(`Rows to answer (default ${LIST_CAP}; an aggregate's groups, default ${NARROW_CAP})`),
      aggregate: AggSpecZ.optional().describe("Totals computed by SAP instead of rows"),
    }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const c = await ctxOf(context);
      const schema = await schemaOf(c, input.entity);
      if (input.key !== undefined) {
        const one = await readOne(c.b1, schema, input.entity, input.key);
        return { ...one, row: (await withSteps(c, input.entity, [one.row]))[0]! };
      }
      const query = normal(input.query);
      checkQueryNames(schema, query, input.aggregate);
      if (input.aggregate) {
        // A total over a search would be a total over every record: `$apply` takes filters only.
        if (query.search?.trim()) throw new ORPCError("BAD_REQUEST", { message: t("AGGREGATE_NO_SEARCH") });
        const top = Math.min(input.top ?? NARROW_CAP, NARROW_CAP);
        const page = await readRows(c.b1, schema, input.entity, { query, pageSize: top, cursor: input.cursor, aggregate: input.aggregate },
          { tenantId: context.tenantId, key: "b1-tool" });
        return { ...table(page.rows.slice(0, top)), keys: [], total: page.total, nextCursor: page.nextCursor };
      }
      const collections = new Set(schema.fields.filter((f) => f.kind === "collection").map((f) => f.name));
      const wholeRows = query.select.some((n) => collections.has(n));
      // A narrow row is a few tokens, a whole one a few thousand: the cap follows the row's width, and
      // the page size is `top`, so the rows the model asked for come in one request.
      const top = Math.min(input.top ?? LIST_CAP, query.select.length && !wholeRows ? NARROW_CAP : LIST_CAP);
      const page = await readRows(c.b1, schema, input.entity, { query, pageSize: top, cursor: input.cursor, count: !input.cursor, wholeRows },
        { tenantId: context.tenantId, key: "b1-tool" });
      const keep = new Set([...schema.keys, ...query.select]);
      const rows = page.rows.slice(0, top).map((r) => (wholeRows ? Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))) : r));
      return { ...table(await withSteps(c, input.entity, rows)), keys: page.keys, total: page.total, nextCursor: page.nextCursor };
    }),

  write: userProcedure
    .meta(openapi({
      summary: "Create or change SAP records",
      description: `Create a record (\`data\`, no \`key\`) or change one (\`key\`, \`data\`, and the \`etag\` from your b1_read if you read it) of any set the user may write (\`writable\` in b1_find/b1_schema), with SAP's field names — any field of the record, a document's DocumentLines included (on a change, a line with its LineNum changes that line; one without is added). \`data\` holds only what to set. Required on create: what b1_schema marks \`required\` (else SAP names what is missing). The same change to several records of one set (up to ${BATCH_CAP}) is one call, never one per record: \`where\` (b1_read's filter) with \`set\` (field → a value, or \`{ "from": "<field>" }\` for another field of the same record and type) — the server finds the records itself, so prefer it whenever every new value is a literal or another field — else \`writes\` (each record's \`key\`, \`etag\` and \`data\`, every one setting the same fields). Records that already have the values are left out. A wrong field name is refused with the closest real ones. ${WRITE_NOTE}`,
    }))
    .input(z.object({
      entity: EntityZ.describe("SAP's entity set name, e.g. Orders"),
      key: KeyZ.optional().describe("One record to change; absent = create"),
      etag: z.string().optional().describe("The etag b1_read answered with the record; a record changed since is refused"),
      data: z.record(z.string(), z.unknown()).optional().describe("One record: field → value, SAP's names"),
      writes: z.array(z.object({
        key: KeyZ, etag: z.string().optional(), data: z.record(z.string(), z.unknown()),
      })).min(1).max(BATCH_CAP).optional().describe("Many records: one per record, each setting the same fields"),
      where: z.array(FilterCondZ).min(1).optional().describe("Many records: which, as b1_read's filter conditions, AND-combined"),
      set: z.record(z.string(), z.union([FilterScalarZ, z.null(), z.object({ from: z.string() })])).optional()
        .describe('With where: field → new value, or { "from": "<field>" } to copy another field of the same record'),
    }))
    .handler(async ({ input, context }) => {
      const c = await ctxOf(context);
      const one = input.data !== undefined;
      const list = input.writes !== undefined;
      const rule = input.where !== undefined || input.set !== undefined;
      if ([one, list, rule].filter(Boolean).length !== 1 || (!one && (input.key !== undefined || input.etag !== undefined))
        || (rule && (!input.where || !input.set || !Object.keys(input.set).length)))
        throw new ORPCError("BAD_REQUEST", { message: t("B1_MANY_ONE_FORM") });
      if (one) {
        const p = await prepareWrite(c, "schema", input.key === undefined
          ? { op: "create", entity: input.entity, data: input.data! }
          : { op: "update", entity: input.entity, key: input.key, etag: input.etag, data: input.data! }, { readBefore: true });
        return postOrPropose(context, c, p);
      }
      // Before any SAP read, so a member without Write sees no before-image.
      if (!canWrite(c.access, input.entity)) throw forbidden(input.entity);
      if (rule) return proposeMany(context, c, input.entity, await ruleWrites(c, input.entity, input.where!, input.set!));
      const writes = input.writes! as ManyWrite[];
      const shape = (d: Record<string, unknown>) => Object.keys(d).sort().join(",");
      if (!shape(writes[0]!.data) || writes.some((w) => shape(w.data) !== shape(writes[0]!.data)))
        throw new ORPCError("BAD_REQUEST", { message: t("B1_MANY_SAME_FIELDS") });
      return proposeMany(context, c, input.entity, writes);
    }),

  copy: userProcedure
    .meta(openapi({
      summary: "Copy SAP documents along their flow",
      description: `Make the next document from one or more of a business partner's documents, linked so SAP closes the source lines: Quotations→Orders, Orders→DeliveryNotes, Orders→Invoices, DeliveryNotes→Invoices. \`docEntries\` are the sources' DocEntry. \`header\` may set DocDate, DocDueDate, NumAtCard, Comments; \`lines\` (by the source's DocEntry and LineNum) keeps only those lines with their quantities — a partial delivery or invoice. Quotations→Orders first makes an item of each configured part still quoted on its model's generic item (a copy of that item, with the part's code) and puts it on the quotation's line; the proposal lists them. A copy to Invoices is always a proposal. ${WRITE_NOTE}`,
    }))
    .input(CopyInputZ)
    .handler(async ({ input, context }) => {
      const c = await ctxOf(context);
      return postOrPropose(context, c, await prepareWrite(c, "schema", { op: "copy", input }));
    }),

  /** The user's accept of a bulk proposal from b1.write (the card's Post all, MCP's elicitation): like `post`,
   *  never a tool and never in the MCP filter. */
  postMany: userProcedure
    .input(z.object({ proposal: ManyProposalZ }))
    .handler(async ({ input, context }) => postRows(await ctxOf(context), input.proposal)),

  /** The user's click on a proposal (the spec's `b1.apply`: oRPC's client reserves `apply`, `call` and
   *  `bind` as proxy keys, so a procedure named `apply` cannot be called from a browser). The same
   *  checks again on what the card showed, then the post,
   *  with the proposal's ETag — a record changed since answers CONFLICT, and the card says to ask
   *  again. Never a tool and never in the MCP filter: the model cannot approve its own proposal.
   *  ponytail: a lost response followed by a retry can post twice; add a command id (`U_CF_Key`, as
   *  quotations do) to the written tables if that shows up. */
  post: userProcedure
    .input(z.object({ proposal: ProposalZ }))
    .handler(async ({ input, context }) => {
      const { proposal: pr } = input;
      const c = await ctxOf(context);
      let p: Prepared;
      if (pr.op === "copy") {
        const parsed = CopyInputZ.safeParse(pr.payload);
        if (!parsed.success) throw new ORPCError("BAD_REQUEST", { message: t("B1_APPLY_CHANGED") });
        const copy: CopyInput = parsed.data;
        if (copy.targetEntity !== pr.entity) throw new ORPCError("BAD_REQUEST", { message: t("B1_APPLY_CHANGED") });
        p = await prepareWrite(c, "schema", { op: "copy", input: copy });
      } else if (pr.op === "create") {
        p = await prepareWrite(c, "schema", { op: "create", entity: pr.entity, data: pr.payload });
      } else {
        if (pr.key === undefined || !pr.etag) throw new ORPCError("BAD_REQUEST", { message: t("B1_APPLY_CHANGED") });
        p = await prepareWrite(c, "schema", { op: "update", entity: pr.entity, key: pr.key, etag: pr.etag, data: pr.payload }, { readBefore: true });
      }
      return written(await postWrite(c, p));
    }),
};

function rank(name: string, q: string | undefined): number {
  if (!q) return 0;
  const l = name.toLowerCase();
  return l === q ? 0 : l.startsWith(q) ? 1 : 2;
}
