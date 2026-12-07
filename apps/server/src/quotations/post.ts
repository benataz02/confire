import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  canWrite, db, configuration, quotation,
  type ConfigCandidate, type ConfigSelection, type DraftLine, type Quotation, type QuotationDraft,
} from "@confire/db";
import type { TableRows } from "@confire/config-engine";
import { B1Error, rowsOf, type B1Transport } from "@confire/b1";
import { DEDUP_UDF, effectiveSelection, quoteBlock, sapItemsOf, type ConfigurationRow } from "../configurator/config-quote.ts";
import { liveEngine } from "../configurator/config-project.ts";
import { assertWritable, enterFixed, inputsOf, listFieldsOf, type Actor } from "../lifecycle/lifecycle.ts";
import { postWrite, prepareWrite, type WriteCtx } from "../entities/entity-write.ts";
import { ITEM_UDF } from "../entities/doc-copy.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { tenantConnector, tenantCurrency, viaB1 } from "../sap/b1.ts";
import { newItemCodeOf } from "../sap/new-item.ts";
import { canonicalJson } from "../platform/canon.ts";
import { afterPost, type MailAnswer } from "../documents/document-mail.ts";
import { bad } from "./drafts.ts";
import { t } from "../platform/i18n/index.ts";

// A draft into SAP (spec 2026-12-06-quotations-design.md §5.2, §5.3): the ONLY writer of the SAP quotations
// Confire posts, through entity-write.ts (the SAP access check, the profile's fields). Posting sends the draft —
// plain lines as stored, each block expanded in place by buildQuoteLines — with the U_CF_Key check-then-create,
// then `enterFixed(quoted)` links the quotation and freezes its blocks' inputs. From then on the quotation is
// SAP's: it is edited on its SAP document page (entities.update), never from here.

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
/**
 * The command id of posting this draft as it stands, and the U_CF_Key the post writes: the same state retried
 * yields the same id (a retry must never make a second SAP document), a changed one a new id. Keyed on what is
 * quoted, never a counter: the draft (header and lines), every block's state in any order, and the quotation
 * itself (two identical drafts are two quotations).
 */
export function quotationCommandId(input: {
  tenantId: string; quotationId: string; draft: QuotationDraft | null; blocks: BlockState[];
}): string {
  const blocks = [...input.blocks].sort((a, b) => a.configId.localeCompare(b.configId)).map(blockPart);
  return sha(`${input.tenantId}|${canonicalJson({ quotationId: input.quotationId, draft: input.draft, blocks })}`);
}

const commandIdFor = (tenantId: string, q: Quotation, blocks: ConfigurationRow[]) =>
  quotationCommandId({ tenantId, quotationId: q.id, draft: q.draft, blocks: blocks.map(stateOf) });

async function load(tenantId: string, id: string) {
  const [q] = await db.select().from(quotation).where(and(eq(quotation.id, id), eq(quotation.tenantId, tenantId))).limit(1);
  if (!q) throw new ORPCError("NOT_FOUND");
  const blocks = await db.select().from(configuration).where(eq(configuration.quotationId, id))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));
  return { q, blocks };
}

/** The command id the form posts with (QuotationView.commandId). The caller has fenced the quotation. */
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

/** The quotation an earlier call wrote with `key`: we POSTed, B1 created it, the answer never arrived. */
async function foundByKey(b1: B1Transport, key: string): Promise<Line | undefined> {
  const filter = `${DEDUP_UDF} eq '${key}'`;
  const res = await viaB1(() => b1.readEntitySet("Quotations", { filter, select: FOUND_SELECT, top: 1 }).catch((e) => {
    // Only a 400 means "no such property"; an unreachable agent or a rejected session keeps its own status.
    if (e instanceof B1Error && e.status === 400) throw bad("QUOTE_CHECK_NO_UDF", DEDUP_UDF, e.message);
    throw e;
  }));
  return rowsOf(res.data)[0] as Line | undefined;
}

// --- quoted ----------------------------------------------------------------------------------------------

/** The quotation enters `quoted` linked to `doc` — its draft gone, its list fields SAP's — with every block's
 *  inputs frozen, and the blocks priced for this write freezing their pick and figures in the same transaction.
 *  `wrote`: this call made the SAP write, from the quotation as it stood at `q.updatedAt`. */
async function enterQuoted(tenantId: string, userId: string, q: Quotation, blocks: ConfigurationRow[], totals: Totals,
  doc: Line, o: { company: string | null; wrote: boolean }) {
  const docEntry = Number(doc.DocEntry);
  if (!Number.isFinite(docEntry)) throw new ORPCError("BAD_GATEWAY", { message: t("QUOTE_NO_DOCENTRY") });
  const docNum = doc.DocNum === undefined || doc.DocNum === null ? null : Number(doc.DocNum);
  const value = typeof doc.DocTotal === "number" ? doc.DocTotal : [...totals.values()].reduce((a, x) => a + x.value, 0);
  await enterFixed(tenantId, q.id, "quoted", {
    docEntry, docNum, value, company: o.company, inputs: Object.fromEntries(blocks.map((b) => [b.id, inputsOf(b)])),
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

/** Totals for adopting a document a lost answer left in SAP: the blocks priced if they still price, else none.
 *  The document is what was quoted, and its DocTotal is read off it; a block become unquotable since must not stop
 *  the adoption. */
const bestEffort = (p: Promise<{ totals: Totals }>): Promise<Totals> => p.then((r) => r.totals, () => new Map());

const stale = () => new ORPCError("CONFLICT", { message: t("QUOTE_STATE_CHANGED"), data: { reason: "STATE_CHANGED" } });

// --- post ------------------------------------------------------------------------------------------------

/** The poster's start: the user's SAP access (fails closed for a customer), a draft still writable
 *  (`assertWritable`), and one connector for the whole write — so a company switch mid-way is the agent's 409,
 *  never a write to another company. */
async function begin(tenantId: string, userId: string, id: string) {
  const access = await staffAccessOf(tenantId, userId);
  // Every post, its recovery included (§5.3): checked before any read, never only in prepareWrite.
  if (!canWrite(access, "Quotations")) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", "Quotations") });
  const actor: Actor = { userId, side: "internal" };
  await assertWritable(tenantId, id, actor);
  const [{ q, blocks }, conn] = await Promise.all([load(tenantId, id), tenantConnector(tenantId)]);
  const ctx: WriteCtx = { tenantId, b1: conn.b1, companyDb: conn.companyDb, userId, access };
  return { q, blocks, ctx };
}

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
  const { q, blocks, ctx } = await begin(tenantId, userId, input.id);
  if (!q.draft) throw bad("DRAFT_POSTED");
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
    return { prior, doc, posted: await enterQuoted(tenantId, userId, q, blocks, totals, doc, { company: ctx.companyDb, wrote: !prior }) };
  });
  const mail: MailAnswer = input.notify && !q.fromPortal ? await afterPost({
    tenantId, userId, b1: ctx.b1, companyDb: ctx.companyDb, entity: "Quotations",
    doc: prior ? { DocEntry: posted.docEntry } : doc, // the dedup path read a few fields: afterPost reads it
    quotations: async () => [q.id],
  }) : null;
  return { ...posted, mail };
}
