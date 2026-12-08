import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { canRead, canWrite, db, portalCompany, quotation, type SapAccess } from "@confire/db";
import { B1Error, coerceKey, type B1EntitySchema, type B1Field, type B1Transport, type Key } from "@confire/b1";
import { movedOn } from "@confire/db/draft-lines";
import { entitySchema } from "./entity-meta.ts";
import { missingRequired, pickEditable, profileOf, type EntityProfile } from "./entity-profiles.ts";
import {
  buildCopy, COPY_SELECT, CopyHeaderZ, duplicateItem, findFlow, onItems, partLines, swapLine, uncodedConfigured, type PartLine,
} from "./doc-copy.ts";
import { viaB1 } from "../sap/b1.ts";
import { bad } from "./entity-read.ts";
import { t } from "../platform/i18n/index.ts";
import { quotationsBehind, type ChainEntity } from "../lifecycle/doc-chain.ts";
import { advanceSapSteps } from "../lifecycle/walk.ts";
import { background } from "../notifications/notify.ts";

// The B1 write bodies, once (b1-tools spec §5.0): create, update and copy for the pages' procedures
// (entities.*) and the tools' (b1.*). Each write is two steps — `prepareWrite` checks everything and
// reads what it needs, `postWrite` sends it — so a tool can stop between them and answer a proposal,
// and `b1.post` re-runs the same check on what the user saw before it posts.
//
// The field rule is the caller's, set on the server, never by the client:
//   profile — the pages': the profile's fields only (pickEditable), as ever.
//   schema  — the tools': every field of the cached schema, collections and their lines included; a
//             name not in the schema is refused, naming it — never dropped and read as "empty".
// Which sets a user writes is their SAP access alone (Settings → Users), checked once at the top of
// `prepareWrite` (b1-tools spec §5.4, opened 2026-12-02).

export type FieldRule = "profile" | "schema";
/** `companyDb`: the company the connector carries; `userId`: who posts — what a copy's step names;
 *  `access`: the user's SAP access, which `prepareWrite` checks (required, so no builder forgets it). */
export type WriteCtx = { tenantId: string; b1: B1Transport; companyDb: string | null; userId: string; access: SapAccess };

export const EntityZ = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an entity set name");
export const KeyZ = z.union([z.string(), z.number(), z.record(z.string(), z.union([z.string(), z.number()]))]);

export const CopyZ = z.object({
  sourceEntity: EntityZ,
  targetEntity: EntityZ,
  // ponytail: one read per source through the agent; 50 caps the burst, batch if lists merge more.
  docEntries: z.array(z.number().int()).min(1).max(50),
});
export const CopyInputZ = CopyZ.extend({
  header: CopyHeaderZ.optional(),
  lines: z.array(z.object({ baseEntry: z.number().int(), baseLine: z.number().int(), quantity: z.number().positive() })).min(1).optional(),
});
export type CopyInput = z.infer<typeof CopyInputZ>;

/** A copy's flow and its source documents, read from B1 — for the draft and for the post alike. */
async function copySources(b1: B1Transport, input: z.infer<typeof CopyZ>) {
  const flow = findFlow(input.sourceEntity, input.targetEntity);
  if (!flow)
    throw new ORPCError("BAD_REQUEST", { message: t("COPY_NO_FLOW", input.sourceEntity, input.targetEntity) });
  const read = await Promise.all([...new Set(input.docEntries)].map((n) =>
    viaB1(() => b1.readEntity(flow.source, n, { select: COPY_SELECT }))));
  return { flow, sources: read.map((r) => r.data as Record<string, unknown>) };
}

/** A part line and the item it goes on: its own code, or SAP's spelling of an item made since. */
type Part = PartLine & { item: string };
/** An item a copy creates: `from` is the generic item it duplicates. */
type NewItem = { code: string; name: string; from: string };

/**
 * A copy and what it has to make first (doc-copy.ts, "configured parts"): the sources as they will be
 * once each part line is on its item, those lines, and the items still to create. A code that is an
 * item by now — made by hand, or by a copy that failed after it — is used, not made again. A configured line
 * with no part code has no item to become: refused, naming it, before the draft page is drawn.
 */
export async function planCopy(b1: B1Transport, input: z.infer<typeof CopyZ> & { lines?: CopyInput["lines"] }) {
  const { flow, sources } = await copySources(b1, input);
  if (flow.source === "Quotations") {
    const uncoded = uncodedConfigured(sources, input.lines);
    if (uncoded.length) throw new ORPCError("BAD_REQUEST", { message: t("CONFIGURED_NO_PART_CODE", uncoded.join("; ")) });
  }
  const lines = flow.source === "Quotations" ? partLines(sources, input.lines) : [];
  const codes = [...new Map(lines.map((l) => [l.code.toUpperCase(), l])).values()];
  const found = await Promise.all(codes.map((l) => viaB1(() => b1.readEntity("Items", l.code, { select: ["ItemCode"] })
    .then((r) => (r.data as { ItemCode?: unknown }).ItemCode, (e) => {
      if (e instanceof B1Error && e.status === 404) return undefined;
      throw e;
    }))));
  const have = new Map(codes.flatMap((l, i) => typeof found[i] === "string" ? [[l.code.toUpperCase(), found[i]] as const] : []));
  const parts: Part[] = lines.map((l) => ({ ...l, item: have.get(l.code.toUpperCase()) ?? l.code }));
  const make: NewItem[] = codes.filter((l) => !have.has(l.code.toUpperCase())).map((l) => ({ code: l.code, name: l.name, from: l.generic }));
  return { flow, sources: onItems(sources, parts), parts, make };
}

/** Before the copy posts: each item made as a duplicate of its generic one, then each quotation's
 *  part lines put on their items — read whole for the ETag, and a line already on its item (a retry
 *  after a failure) left alone. B1 merges the PATCHed lines by LineNum and keeps the rest. */
async function makeParts(ctx: WriteCtx, parts: Part[], make: NewItem[]): Promise<void> {
  for (const m of make) {
    const generic = await viaB1(() => ctx.b1.readEntity("Items", m.from));
    await viaB1(() => ctx.b1.createEntity("Items", duplicateItem(generic.data as Record<string, unknown>, m.code, m.name), { prefer: "no-content" }));
  }
  for (const docEntry of new Set(parts.map((p) => p.docEntry))) {
    const q = await viaB1(() => ctx.b1.readEntity("Quotations", docEntry));
    const lines = ((q.data as { DocumentLines?: Record<string, unknown>[] }).DocumentLines ?? []);
    const swap = parts.filter((p) => p.docEntry === docEntry).flatMap((p) => {
      const l = lines.find((x) => x.LineNum === p.lineNum);
      return l && String(l.ItemCode).toUpperCase() !== p.item.toUpperCase() ? [swapLine(l, p.item)] : [];
    });
    if (!swap.length) continue;
    if (!q.etag) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_NO_ETAG", "Quotations") });
    await viaB1(() => ctx.b1.updateEntity("Quotations", docEntry, { DocumentLines: swap }, { etag: q.etag }));
  }
}

// --- names ---------------------------------------------------------------------------------------

/** The real names closest to a wrong one: the same name in another case, else names it starts or
 *  ends inside, else a shared stem. A guess costs the model one retry, not a schema read up front. */
export function closestNames(wrong: string, names: string[], max = 5): string[] {
  const w = wrong.toLowerCase();
  const exact = names.filter((n) => n.toLowerCase() === w);
  if (exact.length) return exact;
  const near = names.filter((n) => { const l = n.toLowerCase(); return l.startsWith(w) || w.startsWith(l) || l.includes(w); });
  if (near.length) return near.slice(0, max);
  const stem = w.slice(0, Math.max(3, Math.ceil(w.length / 2)));
  return names.filter((n) => n.toLowerCase().startsWith(stem)).slice(0, max);
}

/** "Not on Orders: Foo (did you mean FooBar?), Baz. See b1_schema." */
export function unknownNames(entity: string, wrong: { name: string; among: string[] }[], tool = "b1_schema"): ORPCError<"BAD_REQUEST", unknown> {
  const parts = wrong.map(({ name, among }) => {
    const leaf = name.replace(/^.*\./, "");
    const close = closestNames(leaf, among);
    return close.length ? t("ENTITY_FIELD_CLOSEST", name, close.join(", ")) : name;
  });
  return new ORPCError("BAD_REQUEST", { message: t("ENTITY_FIELDS_UNKNOWN", entity, parts.join("; "), tool) });
}

/** The schema rule: every name the data uses is the schema's, a collection's lines included. */
function checkSchemaNames(schema: B1EntitySchema, data: Record<string, unknown>): void {
  const byName = new Map(schema.fields.map((f) => [f.name, f]));
  const all = [...byName.keys()];
  const wrong: { name: string; among: string[] }[] = [];
  for (const [k, v] of Object.entries(data)) {
    const f = byName.get(k);
    if (!f) { wrong.push({ name: k, among: all }); continue; }
    if (f.kind !== "collection") continue;
    if (!Array.isArray(v) || v.some((l) => !l || typeof l !== "object" || Array.isArray(l)))
      throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_LINES_SHAPE", k) });
    const lineNames = (f.fields ?? []).map((x) => x.name);
    const lineSet = new Set(lineNames);
    const seen = new Set<string>();
    for (const line of v as Record<string, unknown>[])
      for (const lk of Object.keys(line))
        if (!lineSet.has(lk) && !seen.has(lk)) { seen.add(lk); wrong.push({ name: `${k}.${lk}`, among: lineNames }); }
  }
  if (wrong.length) throw unknownNames(schema.name, wrong);
}

/** The data as the field rule lets it through: the profile's allowlist, or every schema name. */
function ruled(rule: FieldRule, profile: EntityProfile, schema: B1EntitySchema, entity: string, data: Record<string, unknown>, create: boolean) {
  // A business partner's name is always upper case, whoever writes it (the page shows it so as typed).
  if (entity === "BusinessPartners" && typeof data.CardName === "string") data = { ...data, CardName: data.CardName.toUpperCase() };
  if (create) {
    const missing = missingRequired(profile, data);
    if (missing.length) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_NEEDS", entity, missing.join(", ")) });
  }
  if (rule === "schema") {
    checkSchemaNames(schema, data);
    return data;
  }
  const { payload, rejected } = pickEditable(profile, data, { create });
  if (rejected.length)
    throw new ORPCError("BAD_REQUEST", { message: t(create ? "ENTITY_NOT_SETTABLE" : "ENTITY_NOT_EDITABLE", entity, rejected.join(", ")) });
  return payload;
}

// --- a document's lines ---------------------------------------------------------------------------

type Line = Record<string, unknown>;

/** What SAP derives on a document line: never sent. */
export const DERIVED_LINE: ReadonlySet<string> = new Set([
  "LineNum", "LineTotal", "VisualOrder", "LineStatus", "RemainingOpenQuantity", "Price", "GrossTotal", "OpenAmount", "DocEntry",
]);

const empty = (v: unknown) => v === undefined || v === null || v === "";
/** One value as the grid and SAP write it: empty is empty, a day is its date (the grid's `YYYY-MM-DD`, SAP's
 *  `YYYY-MM-DDT00:00:00Z`). */
const sameValue = (a: unknown, b: unknown) => {
  if (empty(a) && empty(b)) return true;
  if (typeof a === "string" && typeof b === "string" && /^\d{4}-\d{2}-\d{2}/.test(a) && /^\d{4}-\d{2}-\d{2}/.test(b))
    return a.slice(0, 10) === b.slice(0, 10);
  return a === b;
};
const lineNo = (l: Line) => String(typeof l.VisualOrder === "number" ? l.VisualOrder + 1 : l.LineNum);

/**
 * The lines a page holds as B1's replace PATCH (document-lines-edit spec §6.2), against the document as read now
 * (`before`): a line with a LineNum becomes `{ LineNum, ...what differs }`, one without is new, and every line not
 * sent is deleted by SAP. A sent line may be whole or only its changes: a field it leaves out is untouched. A cleared
 * text is sent as "" (SAP keeps what it is sent null for), a cleared number as 0, a cleared UnitPrice not at all:
 * with another item SAP prices the line, as it does a new one. Refused, naming the line: a LineNum the document no
 * longer has (SAP would add it as new), a moved-on line left out or changed (SAP lets both happen, §4), a line added
 * to a closed document.
 */
function replaceLines(before: Line, key: string, sent: Line[]): Line[] {
  const have = new Map(((before[key] as Line[] | undefined) ?? []).map((l) => [l.LineNum, l]));
  const closed = before.DocumentStatus === "bost_Close";
  const out = sent.map((l): Line => {
    if (empty(l.LineNum)) {
      if (closed) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_LINE_CLOSED_DOC") });
      return Object.fromEntries(Object.entries(l).filter(([k, v]) => !DERIVED_LINE.has(k) && !k.startsWith("#") && !empty(v)));
    }
    const b = have.get(l.LineNum);
    if (!b) throw new ORPCError("CONFLICT", { message: t("ENTITY_LINE_GONE", lineNo(l)) });
    const changed: Line = {};
    for (const [k, v] of Object.entries(l)) {
      // A nested collection (a line's batches, its tax rows) is never the page's to write.
      if (DERIVED_LINE.has(k) || k.startsWith("#") || (v !== null && typeof v === "object") || sameValue(v, b[k])) continue;
      if (!empty(v)) changed[k] = v;
      else if (typeof b[k] === "string") changed[k] = "";
      // ponytail: a price cleared on the same item is not sent, so SAP keeps the old one; SAP re-prices only
      // a line whose item changes. Send the price list's price here if users expect a cleared price re-priced.
      else if (typeof b[k] === "number" && k !== "UnitPrice") changed[k] = 0;
    }
    if (Object.keys(changed).length && movedOn(b)) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_LINE_MOVED_ON", lineNo(b)) });
    return { LineNum: l.LineNum, ...changed };
  });
  const kept = new Set(sent.map((l) => l.LineNum));
  for (const b of have.values())
    if (!kept.has(b.LineNum) && movedOn(b)) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_LINE_MOVED_ON", lineNo(b)) });
  return out;
}

// --- prepare / post -------------------------------------------------------------------------------

export type WriteRequest =
  | { op: "create"; entity: string; data: Record<string, unknown> }
  | { op: "update"; entity: string; key: Key; etag?: string; data: Record<string, unknown> }
  | { op: "copy"; input: CopyInput };

/** A checked write, ready to post. `before` is the row now (an update read for its changes). */
export type Prepared =
  | { op: "create"; entity: string; keys: string[]; payload: Record<string, unknown> }
  | {
    op: "update"; entity: string; keys: string[]; key: Key; etag: string; payload: Record<string, unknown>; before?: Record<string, unknown>;
    /** its collections are whole (replaceLines): posted with B1S-ReplaceCollectionsOnPatch */
    replace?: boolean;
  }
  | { op: "copy"; entity: string; keys: string[]; input: CopyInput; payload: Record<string, unknown>; parts: Part[]; make: NewItem[] };

const schemaOf = (ctx: WriteCtx, entity: string) => viaB1(() => entitySchema(ctx.tenantId, ctx.b1, entity)).catch(bad);

/** A copy reads its source and writes its target (spec enforcement table): both refusals in one throw.
 *  The draft page needs the same, so its form is never drawn for a target the user cannot post. */
export function assertCopyAccess(access: SapAccess, c: { sourceEntity: string; targetEntity: string }): void {
  const refused = [...(canRead(access, c.sourceEntity) ? [] : [c.sourceEntity]), ...(canWrite(access, c.targetEntity) ? [] : [c.targetEntity])];
  if (refused.length) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", refused.join(", ")) });
}

/**
 * Check a write and gather what posting it needs. `readBefore`: read the record now (an update),
 * for its changes and its ETag — the model's `etag`, when given, must still be the current one, so a
 * decision made on an older read answers CONFLICT here rather than after a click.
 */
export async function prepareWrite(ctx: WriteCtx, rule: FieldRule, w: WriteRequest, o: { readBefore?: boolean } = {}): Promise<Prepared> {
  // The one SAP-access check of every write (pages, tools, MCP, a proposal's Post), before any SAP read —
  // readBefore's included, so no Read-less member sees a before-image. Every refused set in one throw.
  if (w.op === "copy") assertCopyAccess(ctx.access, w.input);
  else if (!canWrite(ctx.access, w.entity)) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", w.entity) });
  if (w.op === "copy") {
    // A copy keeps its header allowlist (CopyHeaderZ) under either rule: its targets include
    // DeliveryNotes and Invoices, which have no page profile.
    const { flow, sources, parts, make } = await planCopy(ctx.b1, w.input);
    let payload: Record<string, unknown>;
    try {
      payload = buildCopy(flow, sources, { header: w.input.header, lines: w.input.lines });
    } catch (e) {
      return bad(e);
    }
    return { op: "copy", entity: flow.target, keys: ["DocEntry"], input: w.input, payload, parts, make };
  }

  const profile = profileOf(w.entity);
  const schema = await schemaOf(ctx, w.entity);
  if (w.op === "create") return { op: "create", entity: w.entity, keys: schema.keys, payload: ruled(rule, profile, schema, w.entity, w.data, true) };

  const payload = ruled(rule, profile, schema, w.entity, w.data, false);
  if (!Object.keys(payload).length) throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_NOTHING_TO_UPDATE") });
  let key: Key;
  try { key = coerceKey(schema, w.key); } catch (e) { return bad(e); }
  // A page's lines are whole: read the document for what they change and delete (replaceLines). The tools merge.
  const lineSets = rule === "profile" ? profile.editableCollections.filter((k) => k in payload) : [];
  let before: Record<string, unknown> | undefined;
  let etag = w.etag;
  if (o.readBefore || lineSets.length) {
    const now = await viaB1(() => ctx.b1.readEntity(w.entity, key));
    before = now.data as Record<string, unknown>;
    if (etag && now.etag && etag !== now.etag) throw new ORPCError("CONFLICT", { message: t("ENTITY_CHANGED_SINCE_READ", w.entity) });
    etag ??= now.etag;
  }
  // No If-Match is a silent overwrite of a concurrent edit, and there is no force path: a wildcard
  // (a hand-made request's `*`) is no ETag either.
  if (!etag || etag === "*") throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_NO_ETAG", w.entity) });
  for (const k of lineSets) {
    if (!Array.isArray(payload[k]) || payload[k].some((l) => !l || typeof l !== "object" || Array.isArray(l)))
      throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_LINES_SHAPE", k) });
    payload[k] = replaceLines(before!, k, payload[k] as Line[]);
  }
  return {
    op: "update", entity: w.entity, keys: schema.keys, key, etag, payload, ...(before ? { before } : {}), ...(lineSets.length ? { replace: true } : {}),
  };
}

export type Posted = { entity: string; key: Key | null; row: Record<string, unknown>; etag: string | null };

const keyOfRow = (keys: string[], row: Record<string, unknown>): Key | null => {
  const vals = keys.map((k) => row[k]);
  if (!keys.length || vals.some((v) => typeof v !== "string" && typeof v !== "number")) return null;
  return keys.length === 1 ? (vals[0] as string | number) : Object.fromEntries(keys.map((k, i) => [k, vals[i] as string | number]));
};

/** Send a prepared write. An update carries If-Match (a stale one is B1's 412 → CONFLICT) and is
 *  read again for its new ETag — unless `reread: false` (a bulk post needs no row; a BusinessPartner is
 *  still read, for the portal's copy of its language); a create answers the document. `replaceCollections`:
 *  the update's collections are whole — B1 deletes the lines it was not sent (B1S-ReplaceCollectionsOnPatch). */
export async function postWrite(ctx: WriteCtx, p: Prepared, o: { reread?: boolean; replaceCollections?: boolean } = {}): Promise<Posted> {
  if (p.op !== "update") {
    // Item, quotation line, then the order: the only order in which each step can be done again.
    if (p.op === "copy" && p.parts.length) await makeParts(ctx, p.parts, p.make);
    const res = await viaB1(() => ctx.b1.createEntity(p.entity, p.payload, { prefer: "representation" }));
    const row = res.data as Record<string, unknown>;
    if (p.op === "copy") background(() => stepAfterCopy(ctx, p.input, p.entity));
    return { entity: p.entity, key: keyOfRow(p.keys, row), row, etag: res.etag ?? null };
  }
  await viaB1(() => ctx.b1.updateEntity(p.entity, p.key, p.payload, { etag: p.etag, ...(o.replaceCollections || p.replace ? { replaceCollections: true } : {}) }));
  if (o.reread === false && p.entity !== "BusinessPartners") return { entity: p.entity, key: p.key, row: {}, etag: null };
  // B1's PATCH answers 204; re-read so the caller gets the new ETag rather than a stale one.
  const fresh = await viaB1(() => ctx.b1.readEntity(p.entity, p.key));
  const row = fresh.data as Record<string, unknown>;
  // A portal company keeps its BP's language for its mail: an edit here is one of the reads that
  // keep the copy current. No row = the BP is not on the portal, and nothing changes.
  if (p.entity === "BusinessPartners" && typeof row.CardCode === "string") {
    await db.update(portalCompany)
      .set({ languageCode: typeof row.LanguageCode === "number" ? row.LanguageCode : null })
      .where(and(eq(portalCompany.tenantId, ctx.tenantId), eq(portalCompany.cardCode, row.CardCode)));
  }
  return { entity: p.entity, key: p.key, row, etag: fresh.etag ?? null };
}

const STEP_OF = new Set(["Orders", "DeliveryNotes", "Invoices"]);

/** A copy is SAP's next step for the quotations its sources descend from — an order of any of a quotation's
 *  lines makes it `ordered`: the Confire sides behind its sources, in the agent's company, are walked again
 *  (advanceSapSteps). A SAP-made quotation with no side gets none: a copy is not a write that needs one (§5.1).
 *  Off the request path, so it never fails a post that went through; the next SAP read would find it too. */
async function stepAfterCopy(ctx: WriteCtx, input: CopyInput, entity: string) {
  if (!STEP_OF.has(entity) || !ctx.companyDb) return;
  const quotations = await viaB1(() => quotationsBehind(ctx.b1,
    input.docEntries.map((docEntry) => ({ entity: input.sourceEntity as ChainEntity, docEntry }))));
  if (!quotations.length) return;
  const sides = await db.select({ id: quotation.id }).from(quotation).where(and(
    eq(quotation.tenantId, ctx.tenantId), eq(quotation.b1Company, ctx.companyDb), inArray(quotation.b1DocEntry, quotations),
  ));
  // The copier made the copy's document; anything else the walk finds is SAP's own.
  await advanceSapSteps(ctx.tenantId, sides.map((s) => s.id), ctx.userId ? { userId: ctx.userId, entity: entity as ChainEntity } : null);
}

/** A collection's fields, for b1.schema. */
export const collectionOf = (schema: B1EntitySchema, name: string): B1Field | undefined =>
  schema.fields.find((f) => f.name === name && f.kind === "collection");
