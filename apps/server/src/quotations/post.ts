import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  canWrite, db, configuration, quotation, quotationEvent, DraftLineZ, QuotationHeaderZ,
  type ConfigCandidate, type ConfigSelection, type DraftLine, type Quotation, type QuotationDraft, type QuotationHeader,
  type QuotedPayload,
} from "@confire/db";
import type { TableRows } from "@confire/config-engine";
import { B1Error, rowsOf, type B1Transport } from "@confire/b1";
import { CONFIG_UDF, DEDUP_UDF, effectiveSelection, quoteBlock, sapItemsOf, type ConfigurationRow } from "../configurator/config-quote.ts";
import { liveEngine } from "../configurator/config-project.ts";
import { assertWritable, enterFixed, inputsOf, listFieldsOf, quotedEvent, type Actor } from "../lifecycle/lifecycle.ts";
import { postWrite, prepareWrite, type WriteCtx } from "../entities/entity-write.ts";
import { ITEM_UDF } from "../entities/doc-copy.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { tenantConnector, tenantCurrency, viaB1 } from "../sap/b1.ts";
import { newItemCodeOf } from "../sap/new-item.ts";
import { canonicalJson } from "../platform/canon.ts";
import { afterPost, type MailAnswer } from "../documents/document-mail.ts";
import { bad, freshDates, issues } from "./drafts.ts";
import { t } from "../platform/i18n/index.ts";

// A quotation into SAP (spec 2026-12-06-quotations-design.md §5.2, §5.3): the ONLY writer of SAP quotations
// Confire makes or changes, through entity-write.ts (the SAP access check, the profile's fields). Posting sends
// the draft — plain lines as stored, each block expanded in place by buildQuoteLines — with the U_CF_Key
// check-then-create; updating a reopened quotation rewrites the blocks changed since it was quoted and sends
// every other line back by its LineNum, with the ETag. Either ends in `enterFixed(quoted)`, which links the
// quotation and freezes its blocks' inputs.

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
type Line = Record<string, unknown>;

// --- keys ------------------------------------------------------------------------------------------------

/** What a block's lines are built from. */
type BlockState = { configId: string; candidates: ConfigCandidate[]; selection: ConfigSelection[]; tables: TableRows; margin?: number | null };
const stateOf = (b: ConfigurationRow): BlockState =>
  ({ configId: b.id, candidates: b.candidates, selection: effectiveSelection(b), tables: b.tables, margin: b.margin });

/** It hashes each pick's *assignment*, not its `candidateIdx`: indices only mean something against the candidate
 *  list that produced them, and a recalculation replaces it. Row data decides how many lines there are and what
 *  is on them; the margin, their prices. */
const blockPart = (b: BlockState) => ({
  configId: b.configId,
  sel: [...b.selection]
    .sort((x, y) => x.candidateIdx - y.candidateIdx || x.batchQty - y.batchQty)
    .map((s) => ({ assignment: b.candidates[s.candidateIdx]?.assignment ?? null, batchQty: s.batchQty })),
  tables: b.tables,
  margin: b.margin ?? null,
});
/** A block's key: changes exactly when its lines would. Frozen at each quote (`QuotedPayload.blockKeys`). */
const blockKey = (b: BlockState) => sha(canonicalJson(blockPart(b)));

/**
 * The command id of posting or updating this quotation as it stands, and the U_CF_Key a post writes: the same
 * state retried yields the same id (a retry must never make a second SAP document), a changed one a new id.
 * Keyed on what is quoted, never a counter: the draft (header and lines), every block's state in any order, the
 * quotation itself (two identical drafts are two quotations), and `replaces` — the SAP quotation a reopened one
 * updates or replaces, so the create path's check never finds that one. A posted quotation has no draft.
 */
export function quotationCommandId(input: {
  tenantId: string; quotationId: string; draft: QuotationDraft | null; blocks: BlockState[]; replaces?: number;
}): string {
  const blocks = [...input.blocks].sort((a, b) => a.configId.localeCompare(b.configId)).map(blockPart);
  return sha(`${input.tenantId}|${canonicalJson({ quotationId: input.quotationId, draft: input.draft, blocks, replaces: input.replaces })}`);
}

const commandIdFor = (tenantId: string, q: Quotation, blocks: ConfigurationRow[]) => quotationCommandId({
  tenantId, quotationId: q.id, draft: q.draft, blocks: blocks.map(stateOf), replaces: q.draft ? undefined : q.b1DocEntry ?? undefined,
});

async function load(tenantId: string, id: string) {
  const [q] = await db.select().from(quotation).where(and(eq(quotation.id, id), eq(quotation.tenantId, tenantId))).limit(1);
  if (!q) throw new ORPCError("NOT_FOUND");
  const blocks = await db.select().from(configuration).where(eq(configuration.quotationId, id))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));
  return { q, blocks };
}

/** The command id the form posts or updates with (QuotationView.commandId). The caller has fenced the quotation. */
export async function currentCommandId(tenantId: string, id: string): Promise<string> {
  const { q, blocks } = await load(tenantId, id);
  return commandIdFor(tenantId, q, blocks);
}

// --- the payload -----------------------------------------------------------------------------------------

/** A plain line as SAP takes it. An empty description is SAP's (the item's name). A new item posts on the
 *  workspace's generic new item, its own code in U_CF_ItemCode — what the order copy makes the real item of. */
function plainLine(l: Exclude<DraftLine, { kind: "block" }>, newItemCode: string | null): Line {
  const common = {
    ...(l.ItemDescription ? { ItemDescription: l.ItemDescription } : {}), Quantity: l.Quantity,
    ...(l.UnitPrice === undefined ? {} : { UnitPrice: l.UnitPrice }),
  };
  if (l.kind === "item") return { ItemCode: l.ItemCode, ...common };
  if (!newItemCode) throw bad("NEW_ITEM_NOT_SET");
  return { ItemCode: newItemCode, ...common, ...(l.code ? { [ITEM_UDF]: l.code } : {}) };
}

/** A block's lines and engineered totals, priced live; a refusal names the block. */
async function blockLines(tenantId: string, b1: B1Transport, block: ConfigurationRow) {
  try {
    const { model, lookups } = await liveEngine(tenantId, block);
    const sapItems = await viaB1(() => sapItemsOf(b1, block, model.definition));
    return quoteBlock(block, model.definition, lookups, sapItems);
  } catch (e) {
    if (e instanceof ORPCError) throw new ORPCError(e.code, { message: `${block.name}: ${e.message}`, data: e.data });
    throw e;
  }
}

type Totals = Map<string, { value: number; cost: number }>;

/**
 * A draft as a Quotations create body: its header as stored (but CardName: SAP names the partner from CardCode,
 * and the Quotations profile does not take it), its plain lines, and each block's lines where its line stands.
 * `totals`: each block's engineered value and cost. Blocks are priced in the company's local currency, so a
 * quotation with one is in it unless the draft says otherwise; one of plain lines alone keeps SAP's default.
 */
async function buildPayload(tenantId: string, b1: B1Transport, q: Quotation, blocks: ConfigurationRow[]):
  Promise<{ body: Record<string, unknown>; totals: Totals }> {
  if (!q.draft) throw bad("DRAFT_POSTED");
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const placed = q.draft.lines.flatMap((l) => (l.kind === "block" ? [byId.get(l.configId)] : []));
  if (placed.some((b) => !b)) throw bad("DRAFT_BLOCKS");
  const built = new Map(await Promise.all(placed.map(async (b) => [b!.id, await blockLines(tenantId, b1, b!)] as const)));
  const newItemCode = q.draft.lines.some((l) => l.kind === "new") ? await newItemCodeOf(tenantId) : null;
  const lines = q.draft.lines.flatMap((l) => (l.kind === "block" ? built.get(l.configId)!.lines : [plainLine(l, newItemCode)]));
  const { CardName: _name, ...header } = q.draft.header;
  const currency = header.DocCurrency ?? (built.size ? await tenantCurrency(tenantId) : null);
  return {
    body: { ...header, ...(currency ? { DocCurrency: currency } : {}), DocumentLines: lines },
    totals: new Map([...built].map(([id, r]) => [id, { value: r.value, cost: r.cost }])),
  };
}

// --- SAP reads -------------------------------------------------------------------------------------------

/** What `enterFixed`'s list fields and the mail read off a quotation found by its key. */
const FOUND_SELECT = ["DocEntry", "DocNum", "CardCode", "CardName", "SalesPersonCode", "DocTotal", "DocCurrency"];

/** The quotation an earlier call wrote with `key` — we POSTed, B1 created it, the answer never arrived — but
 *  `not` (a closed predecessor, which an update may have stamped with this very key). */
async function foundByKey(b1: B1Transport, key: string, not?: number): Promise<Line | undefined> {
  const filter = `${DEDUP_UDF} eq '${key}'${not === undefined ? "" : ` and DocEntry ne ${not}`}`;
  const res = await viaB1(() => b1.readEntitySet("Quotations", { filter, select: FOUND_SELECT, top: 1 }).catch((e) => {
    // Only a 400 means "no such property"; an unreachable agent or a rejected session keeps its own status.
    if (e instanceof B1Error && e.status === 400) throw bad("QUOTE_CHECK_NO_UDF", DEDUP_UDF, e.message);
    throw e;
  }));
  return rowsOf(res.data)[0] as Line | undefined;
}

/** The quotation read whole, with its ETag: one document, and $select on DocumentLines is not something to bet
 *  a write on. Its key says whether a write of ours already landed. */
async function readQuotation(b1: B1Transport, docEntry: number) {
  const res = await viaB1(() => b1.readEntity("Quotations", docEntry));
  const row = res.data as Line;
  if (!(DEDUP_UDF in row)) throw bad("QUOTE_REQUOTE_NO_UDF", DEDUP_UDF);
  return { row, etag: res.etag, key: row[DEDUP_UDF], lines: (row.DocumentLines as Line[] | undefined) ?? [] };
}

/** The quotation's last entry into `quoted`: the blocks it carried then (`inputs`' keys) and their keys. */
async function lastQuoted(quotationId: string): Promise<Partial<QuotedPayload>> {
  const [e] = await db.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, quotationId), quotedEvent)).orderBy(desc(quotationEvent.at)).limit(1);
  return (e?.payload ?? {}) as Partial<QuotedPayload>;
}

// --- quoted ----------------------------------------------------------------------------------------------

/** The quotation enters `quoted` linked to `doc` — its draft gone, its list fields SAP's — with every block's
 *  inputs and key frozen, and the blocks priced for this write freezing their pick and figures in the same
 *  transaction. `wrote`: this call made the SAP write, from the quotation as it stood at `q.updatedAt`. */
async function enterQuoted(tenantId: string, userId: string, q: Quotation, blocks: ConfigurationRow[], totals: Totals,
  doc: Line, o: { mode: "created" | "updated"; company: string | null; wrote: boolean }) {
  const docEntry = Number(doc.DocEntry);
  if (!Number.isFinite(docEntry)) throw new ORPCError("BAD_GATEWAY", { message: t("QUOTE_NO_DOCENTRY") });
  const docNum = doc.DocNum === undefined || doc.DocNum === null ? null : Number(doc.DocNum);
  const value = typeof doc.DocTotal === "number" ? doc.DocTotal : [...totals.values()].reduce((a, x) => a + x.value, 0);
  const moved = await enterFixed(tenantId, q.id, "quoted", {
    docEntry, docNum, value, mode: o.mode, company: o.company,
    inputs: Object.fromEntries(blocks.map((b) => [b.id, inputsOf(b)])),
    blockKeys: Object.fromEntries(blocks.map((b) => [b.id, blockKey(stateOf(b))])),
  }, userId, { draft: null, b1DocEntry: docEntry, b1Company: o.company, quotedAt: new Date(), ...listFieldsOf(doc) }, async (tx, before) => {
    // An edit landing between `assertUnchanged` and this lock is not in the SAP document. SAP has the document, so
    // it is recorded all the same; the edit is reported, never dropped in silence. A customer's Withdraw in that
    // window is undone the same way: refusing would leave the SAP quotation orphaned and the draft private, out of
    // staff's reach; instead it is quoted, which the `quoted` event tells the customer.
    if (o.wrote && before.updatedAt.getTime() !== q.updatedAt.getTime())
      console.warn(`[quotations] ${q.id} changed while SAP quotation ${docEntry} was written: that change is not in it`);
    for (const b of blocks) {
      const total = totals.get(b.id);
      if (total) await tx.update(configuration).set({
        selection: effectiveSelection(b), quotedValue: total.value.toFixed(4), quotedCost: total.cost.toFixed(4),
      }).where(eq(configuration.id, b.id));
    }
  });
  return { docEntry, docNum };
}

/** The quotation and its blocks still as read (every writer of either bumps `updated_at`): a draft edit or a block
 *  change after the payload was built is refused here, before SAP has anything — the cheap place to catch it. */
async function assertUnchanged(q: Quotation) {
  const [r] = await db.select({ updatedAt: quotation.updatedAt }).from(quotation).where(eq(quotation.id, q.id));
  if (r?.updatedAt.getTime() !== q.updatedAt.getTime()) throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
}

/** Totals for adopting a document a lost answer left in SAP: the blocks priced if they still price, else none —
 *  they then keep their last frozen figures. The document is what was quoted, and its DocTotal is read off it;
 *  a block become unquotable since must not stop the adoption. */
const bestEffort = (p: Promise<{ totals: Totals }>): Promise<Totals> => p.then((r) => r.totals, () => new Map());

const stale = () => new ORPCError("CONFLICT", { message: t("QUOTE_STATE_CHANGED"), data: { reason: "STATE_CHANGED" } });

/** A staff writer's start: the user's SAP access (fails closed for a customer), the quotation as `assertWritable`
 *  found it, and one connector for the whole write — so a company switch mid-way is the agent's 409, never a
 *  write to another company's DocEntry. */
async function begin(tenantId: string, userId: string, id: string) {
  const access = await staffAccessOf(tenantId, userId);
  // Every post and update, its recoveries included (§5.3): checked before any read, never only in prepareWrite.
  if (!canWrite(access, "Quotations")) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", "Quotations") });
  const actor: Actor = { userId, side: "internal" };
  const w = await assertWritable(tenantId, id, actor);
  const [{ q, blocks }, conn] = await Promise.all([load(tenantId, id), tenantConnector(tenantId)]);
  const ctx: WriteCtx = { tenantId, b1: conn.b1, companyDb: conn.companyDb, userId, access };
  return { w, q, blocks, ctx };
}

// --- post ------------------------------------------------------------------------------------------------

/** One find-then-create per U_CF_Key at a time, across processes: two posts of one draft at once would both miss
 *  `foundByKey` and both create, leaving a second SAP quotation with the same key. The later one waits here, then
 *  finds the first's document and adopts it. A transaction-scoped advisory lock held over the SAP round trip (and a
 *  pooled connection with it): only posts of the same draft wait on it. */
async function oneWriter<T>(key: string, run: () => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    return run();
  });
}

/**
 * Post a staff-visible draft to SAP as a Sales Quotation (§5.3): the customer required, the SAP access checked
 * (`prepareWrite`), the U_CF_Key check-then-create, then `quoted`. `notify`: a quotation of staff's own goes to
 * the customer from the workspace's mailbox, as any posted document; a client's is answered through the portal
 * (the `quoted` event's notification), never from the mailbox.
 */
export async function postQuotation(tenantId: string, userId: string, input: { id: string; commandId: string; notify?: boolean }):
  Promise<{ docEntry: number; docNum: number | null; mail: MailAnswer }> {
  const { w, q, blocks, ctx } = await begin(tenantId, userId, input.id);
  if (w.posted || !q.draft) throw bad("DRAFT_POSTED");
  if (!q.draft.header.CardCode) throw bad("QUOTE_NEEDS_CUSTOMER");
  const commandId = commandIdFor(tenantId, q, blocks);
  if (commandId !== input.commandId) throw stale();
  const { prior, doc, posted } = await oneWriter(commandId, async () => {
    // A lost answer first (or a post of the same draft that won the lock): SAP has the quotation, and adopting it
    // needs no payload built again.
    const prior = await foundByKey(ctx.b1, commandId);
    let doc: Line;
    let totals: Totals;
    if (prior) {
      doc = prior;
      totals = await bestEffort(buildPayload(tenantId, ctx.b1, q, blocks));
    } else {
      const built = await buildPayload(tenantId, ctx.b1, q, blocks);
      const prepared = await prepareWrite(ctx, "profile", { op: "create", entity: "Quotations", data: { ...built.body, [DEDUP_UDF]: commandId } });
      await assertUnchanged(q);
      doc = (await postWrite(ctx, prepared)).row;
      totals = built.totals;
    }
    return { prior, doc, posted: await enterQuoted(tenantId, userId, q, blocks, totals, doc, { mode: "created", company: ctx.companyDb, wrote: !prior }) };
  });
  const mail: MailAnswer = input.notify && !q.fromPortal ? await afterPost({
    tenantId, userId, b1: ctx.b1, companyDb: ctx.companyDb, entity: "Quotations",
    doc: prior ? { DocEntry: posted.docEntry } : doc, // the dedup path read a few fields: afterPost reads it
    quotations: async () => [q.id],
  }) : null;
  return { ...posted, mail };
}

// --- update ----------------------------------------------------------------------------------------------

const LinePatchZ = z.object({
  lineNum: z.number().int().nonnegative(),
  Quantity: z.number().positive().optional(),
  UnitPrice: z.number().nonnegative().optional(),
  ItemDescription: z.string().max(100).optional(),
}).strict();
const EditsZ = z.object({
  header: QuotationHeaderZ.optional(),
  lines: z.array(LinePatchZ).max(500).optional(),
  add: z.array(DraftLineZ).max(500).optional(),
});
type LinePatch = z.infer<typeof LinePatchZ>;

/** What a SAP line keeps when a closed quotation's lines are carried into its replacement. */
const CARRIED = new Set([
  "ItemCode", "ItemDescription", "Quantity", "UnitPrice", "DiscountPercent", "LineType", "WarehouseCode", "TaxCode", "VatGroup", "FreeText",
]);
const carried = (l: Line): Line =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => v !== null && v !== undefined && (CARRIED.has(k) || k.startsWith("U_"))));
const HEADER_CARRIED = ["CardCode", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"] as const;

/**
 * Send a reopened quotation's changes to SAP and re-enter `quoted` (§5.3). Read whole with its ETag; then:
 * - a block changed since the last quote (its key), or added since, is rewritten: its lines go, its fresh
 *   buildQuoteLines lines are appended; a block removed since loses its lines — only a tag naming a block this
 *   quotation carried at its last quote: a line Confire cannot prove its own (copied in the SAP client) stays;
 * - every other line goes back as `{ LineNum }` — `lines` patched — and `add` is appended;
 * - `B1S-ReplaceCollectionsOnPatch`, U_CF_Key rewritten, If-Match: an edit in the SAP client since the read is
 *   a CONFLICT, unless the key says the write that moved the ETag was this one (a lost answer).
 * A quotation SAP has closed cannot change: it is re-quoted as a new SAP quotation carrying the kept lines
 * (today's §7.3 rule), found again by its key on a retry.
 */
export async function updateQuotation(tenantId: string, userId: string, input: {
  id: string; commandId: string; header?: Partial<QuotationHeader>; etag?: string;
  lines?: { lineNum: number; Quantity?: number; UnitPrice?: number; ItemDescription?: string }[]; add?: DraftLine[];
}): Promise<{ docEntry: number; mode: "updated" | "created" }> {
  const parsed = EditsZ.safeParse({ header: input.header, lines: input.lines, add: input.add });
  if (!parsed.success) throw bad("PATCH_NOT_ACCEPTED", issues(parsed.error));
  const edits = parsed.data;
  const added = (edits.add ?? []).filter((l): l is Exclude<DraftLine, { kind: "block" }> => l.kind !== "block");
  if (added.length !== (edits.add?.length ?? 0)) throw bad("PATCH_NOT_ACCEPTED", "add: block");
  const patches = new Map<number, Omit<LinePatch, "lineNum">>((edits.lines ?? []).map(({ lineNum, ...p }) => [lineNum, p]));
  const { CardName, CardCode, ...header } = edits.header ?? {};

  const { w, q, blocks, ctx } = await begin(tenantId, userId, input.id);
  if (!w.posted || q.b1DocEntry === null) throw bad("QUOTATION_NOT_POSTED");
  const docEntry = q.b1DocEntry;
  const commandId = commandIdFor(tenantId, q, blocks);
  if (commandId !== input.commandId) throw stale();
  // The edits are part of what is written: a retry with other edits is another write, not this one done.
  const edited = Object.keys(edits.header ?? {}).length || patches.size || added.length;
  // Edits are made on a read: without its ETag an edit made in SAP since would be overwritten, and a line patched by
  // LineNum could land on another line. An update with no edits (a changed block re-quoted) writes from a fresh read.
  if (edited && !input.etag) throw bad("PATCH_NOT_ACCEPTED", "etag");
  const key = edited ? sha(`${commandId}|${canonicalJson(edits)}`) : commandId;
  if (ctx.companyDb !== q.b1Company) throw new ORPCError("CONFLICT", { message: t("QUOTATION_OTHER_COMPANY", q.b1Company ?? "?") });

  const [cur, frozen] = await Promise.all([readQuotation(ctx.b1, docEntry), lastQuoted(q.id)]);
  // The partner of a quotation does not change on an update: a new one is a new quotation.
  if (CardName !== undefined || (CardCode !== undefined && CardCode !== cur.row.CardCode)) throw bad("PATCH_NOT_EDITABLE", "CardCode");
  const current = new Set(blocks.map((b) => b.id));
  const rewrite = blocks.filter((b) => frozen.blockKeys?.[b.id] !== blockKey(stateOf(b)));
  const rewritten = new Set(rewrite.map((b) => b.id));
  const removed = new Set(Object.keys(frozen.inputs ?? {}).filter((id) => !current.has(id)));
  const tag = (l: Line) => String(l[CONFIG_UDF] ?? "");
  const dropped = (l: Line) => rewritten.has(tag(l)) || removed.has(tag(l));
  const kept = cur.lines.filter((l) => !dropped(l));
  for (const n of patches.keys()) {
    // A block's lines are its configuration's: read-only here.
    const l = kept.find((x) => x.LineNum === n);
    if (!l || current.has(tag(l))) throw bad("PATCH_NOT_EDITABLE", `${n + 1}`);
  }

  const priced = async () => {
    const built = await Promise.all(rewrite.map(async (b) => [b.id, await blockLines(tenantId, ctx.b1, b)] as const));
    return { built, totals: new Map(built.map(([id, r]) => [id, { value: r.value, cost: r.cost }])) as Totals };
  };
  const quoted = (doc: Line, mode: "created" | "updated", totals: Totals, wrote: boolean) =>
    enterQuoted(tenantId, userId, q, blocks, totals, doc, { mode, company: ctx.companyDb, wrote }).then((r) => ({ docEntry: r.docEntry, mode }));

  // ponytail: unverified (spec §16) — a quotation whose lines were partly copied to an order may still say
  // bost_Open, so a closed line this update would replace counts as closed too. Check both against a live B1.
  const isOpen = cur.row.DocumentStatus === "bost_Open" && cur.lines.filter(dropped).every((l) => l.LineStatus !== "bost_Close");
  // A lost answer: the write landed, its key says so — adopted, its blocks' figures priced only if they still price.
  if (isOpen && cur.key === key) return quoted(cur.row, "updated", await bestEffort(priced()), false);
  const prior = isOpen ? undefined : await foundByKey(ctx.b1, key, docEntry);
  if (prior) return quoted(prior, "created", await bestEffort(priced()), false);
  // The page's edits were made on the read it names: SAP changed since (in the SAP client) is the user's to see.
  if (input.etag && cur.etag && input.etag !== cur.etag) throw new ORPCError("CONFLICT", { message: t("CODE_CONFLICT") });

  const { built, totals } = await priced();
  const newItemCode = added.some((l) => l.kind === "new") ? await newItemCodeOf(tenantId) : null;
  const appended = [...built.flatMap(([, r]) => r.lines), ...added.map((l) => plainLine(l, newItemCode))];
  if (isOpen) {
    const lines = [...kept.map((l) => ({ LineNum: l.LineNum, ...patches.get(Number(l.LineNum)) })), ...appended];
    const prepared = await prepareWrite(ctx, "profile", {
      op: "update", entity: "Quotations", key: docEntry, etag: cur.etag, data: { ...header, DocumentLines: lines, [DEDUP_UDF]: key },
    });
    await assertUnchanged(q);
    let row: Line;
    try {
      // ponytail: unverified (spec §16) — that B1S-ReplaceCollectionsOnPatch deletes the lines it was not sent
      // and keeps a `{ LineNum }`-only line unchanged, and that U_CF_Key can be rewritten in the same PATCH.
      row = (await postWrite(ctx, prepared, { replaceCollections: true })).row;
    } catch (e) {
      // 412: the ETag moved. If our own PATCH moved it and the answer was lost, the key says so.
      if (!(e instanceof ORPCError && e.code === "CONFLICT")) throw e;
      const again = await readQuotation(ctx.b1, docEntry);
      if (again.key !== key) throw e;
      row = again.row;
    }
    return quoted(row, "updated", totals, true);
  }

  // Closed: a new quotation for the same partner, dated today, carrying what stays.
  const body: Line = {
    ...Object.fromEntries(HEADER_CARRIED.flatMap((k) => (cur.row[k] === undefined || cur.row[k] === null ? [] : [[k, cur.row[k]]]))),
    ...freshDates(), ...header,
    DocumentLines: [...kept.map((l) => ({ ...carried(l), ...patches.get(Number(l.LineNum)) })), ...appended],
    [DEDUP_UDF]: key,
  };
  const prepared = await prepareWrite(ctx, "profile", { op: "create", entity: "Quotations", data: body });
  await assertUnchanged(q);
  return quoted((await postWrite(ctx, prepared)).row, "created", totals, true);
}
