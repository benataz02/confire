import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, desc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import {
  db, configModel, configuration, quotation, quotationEvent, canEdit, canSubmit, canWithdraw, journeyOf, lifecycleOf,
  DraftLineZ, ListQueryZ, PortalHeaderZ,
  type FrozenInputs, type PortalPrice, type Quotation, type QuotationHeader, type QuotationState, type ViewLine,
} from "@confire/db";
import { escapeLiteral, readPages } from "@confire/b1";
import { formState, referencedTables } from "@confire/config-engine";
import { portalBuyerProcedure, portalMemberProcedure, requirePortalConfigurator } from "./base.ts";
import { docSchema, ownDoc, withNames } from "./docs.ts";
import { ALWAYS, DOC_DEFAULTS, isDenied, projectRow } from "../doc-fields.ts";
import { loadPortalSettings } from "../settings.ts";
import { orderedBefore } from "../ordered-before.ts";
import { nextSql } from "../journey.ts";
import {
  declaresWhere, toPortalForm, toPortalLookups, toPortalModelDef, toPortalPage, toPortalPrices, toPortalRows,
} from "../projection.ts";
import { quotationView, refOf, refZ, type QuotationRef } from "../../quotations/view.ts";
import { addBlock, bad, createDraft, deleteDraft, patchDraft, removeBlock } from "../../quotations/drafts.ts";
import { quotationDocuments, quotationProgress, timelineEvents } from "../../quotations/timeline.ts";
import {
  addComment, beasOf, fenced, lifecycleFor, move, sidesOf, stateOf, submit, withdraw, type Actor,
} from "../../lifecycle/lifecycle.ts";
import { stepViewOf } from "../../lifecycle/lifecycle-sql.ts";
import { sideFor } from "../../lifecycle/walk.ts";
import {
  keepsCandidates, liveProject, loadModel, QueryPageZ, queryTablePage, writableBlock, writeBlock,
} from "../../configurator/config-project.ts";
import { PatchZ, defaultQuantities, patchColumns, patchProblems, touchesEngine } from "../../configurator/config-patch.ts";
import { readRows } from "../../entities/entity-read.ts";
import { printDocument } from "../../documents/print.ts";
import { compileListSql, compileQuery, type SqlFields } from "../../platform/list-sql.ts";
import { DEFAULT_PAGE, tenantConnector, viaB1 } from "../../sap/b1.ts";
import { t } from "../../platform/i18n/index.ts";

// The customer's quotations (quotations spec §5.7): its company's drafts, and every SAP quotation of its CardCode
// whoever made it, on one fence — a draft by the CardCode its creation locked (`draft.header.CardCode`), a posted
// one by a live SAP read of its CardCode (`proof`), never by Confire's list fields. The session's company is the
// only CardCode here (portal/orpc/base.ts), never an input. Reads are any seat's, writes a buyer's or owner's;
// configured blocks need the Configurator besides the Portal. The rules are the staff side's own modules —
// quotations/ (drafts, the view, the timeline), lifecycle/ (moves, submit, withdraw) — this file fences and shapes.

type Seat = { tenantId: string; cardCode: string; user: { id: string } };
const actorOf = (c: Seat): Actor => ({ userId: c.user.id, side: "external", cardCode: c.cardCode });

const configuratorReads = portalMemberProcedure.use(requirePortalConfigurator);
const configuratorWrites = portalBuyerProcedure.use(requirePortalConfigurator);

// --- the fence -------------------------------------------------------------------------------------------

/**
 * A quotation the customer may see, and `proven`: SAP's CardCode for a posted one, read now — what lifecycle.ts
 * takes as the customer's proof. A draft: fenced on its locked CardCode, no SAP call. A posted one (by its side or
 * by DocEntry): one SAP read in the agent's company; another company's, a DocEntry SAP lacks, or a side posted in
 * another SAP company is NOT_FOUND alike. `side`: undefined for a SAP quotation Confire has no side of yet.
 */
async function proof(c: Seat, ref: QuotationRef): Promise<{ side: Quotation | undefined; proven: string | undefined }> {
  const actor = actorOf(c);
  let side: Quotation | undefined;
  if ("id" in ref) {
    [side] = await db.select().from(quotation).where(and(eq(quotation.id, ref.id), eq(quotation.tenantId, c.tenantId))).limit(1);
    if (!side || side.b1DocEntry === null) return { side: fenced(side, actor), proven: undefined };
  }
  const conn = await tenantConnector(c.tenantId);
  if (side && side.b1Company !== conn.companyDb) throw new ORPCError("NOT_FOUND");
  const docEntry = side ? side.b1DocEntry! : (ref as { docEntry: number }).docEntry;
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry, { select: ["CardCode"] }))).data as Record<string, unknown>;
  if (doc.CardCode !== c.cardCode) throw new ORPCError("NOT_FOUND");
  if (!side && conn.companyDb) {
    [side] = await db.select().from(quotation).where(and(
      eq(quotation.tenantId, c.tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry),
    )).limit(1);
  }
  return { side: side && fenced(side, actor, c.cardCode), proven: c.cardCode };
}

/** The side a customer's write needs: a SAP-made quotation gets one now (sideFor) — only after `proof`. */
async function writableSide(c: Seat, ref: QuotationRef) {
  const p = await proof(c, ref);
  return { id: p.side?.id ?? await sideFor(c.tenantId, (ref as { docEntry: number }).docEntry, c.user.id), proven: p.proven };
}

/** The company's own drafts: made in the portal, not posted, the company's by the CardCode its creation locked. */
const ownDrafts = (cardCode: string) => and(
  eq(quotation.fromPortal, true), isNotNull(quotation.draft), sql`${quotation.draft}->'header'->>'CardCode' = ${cardCode}`,
)!;

// --- the view --------------------------------------------------------------------------------------------

/** A SAP-made quotation without a side is judged as one at `quoted` (view.ts movesOf). */
const SAP_MADE: QuotationState = { step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null };

/** A line as the customer may read it. A block's `issue` is staff's words (a formula's error, a price list's
 *  number) and never leaves: why a block is not ready is blocks.get's `calcError`. A block's lines are SAP's only
 *  (view.ts builds no parts for a customer). The supplier's document fields (Settings → Portal, doc-fields.ts) say
 *  which of ItemCode, UnitPrice and LineTotal show; a hidden ItemCode is "" on every kind of line. */
function portalLine(l: ViewLine, shows: (field: string) => boolean): ViewLine {
  const code = (c: string | null) => (shows("ItemCode") ? c : "");
  if (l.kind === "block") {
    return {
      ...l, issue: null,
      lines: l.lines.map((b) => ({
        ...b, ItemCode: code(b.ItemCode)!,
        UnitPrice: shows("UnitPrice") ? b.UnitPrice : null, LineTotal: shows("LineTotal") ? b.LineTotal : null,
      })),
    };
  }
  return {
    ...l, ItemCode: code(l.ItemCode),
    UnitPrice: shows("UnitPrice") ? l.UnitPrice : null, LineTotal: shows("LineTotal") ? l.LineTotal : null,
  };
}

/**
 * The quotation form's view (quotations/view.ts), cut for the customer: prices by the portal's rule (a draft's plain
 * lines none, a block's never per part; a posted quotation SAP's), no ETag or command id, and the customer's
 * journey and rights. Once the quotation is not the customer's to edit (sent, or posted), its header and lines go
 * through the supplier's document fields: staff may have written Comments, and B1's remarks often hold internal
 * notes. While it edits its own draft the customer reads everything it wrote.
 */
async function portalView(c: Seat, ref: QuotationRef) {
  const v = await quotationView(c.tenantId, actorOf(c), ref, { prices: "indicative" });
  const state = v.id
    ? await stateOf(db, { id: v.id, step: v.step!, clientPrivate: v.clientPrivate, fromPortal: v.fromPortal, b1DocEntry: v.docEntry })
    : SAP_MADE;
  const lc = await lifecycleFor(db, c.tenantId, state);
  const editable = canEdit(lc, state, "client");
  let header: QuotationHeader & { DocTotal?: number; DocumentStatus?: string } = v.header;
  let shows = (_: string) => true;
  if (!editable) {
    const fields = (await loadPortalSettings(c.tenantId)).docFields?.Quotations ?? DOC_DEFAULTS;
    const keep = new Set([...ALWAYS, ...fields.header, "CardCode", "CardName"].filter((k) => !isDenied(k)));
    header = Object.fromEntries(Object.entries(v.header).filter(([k]) => keep.has(k)));
    shows = (f) => fields.lines.includes(f);
  }
  return {
    ...v, header, lines: v.lines.map((l) => portalLine(l, shows)), etag: null, commandId: null,
    journey: journeyOf(lc, state),
    canEdit: editable, canSubmit: canSubmit(state, "client"), canWithdraw: canWithdraw(state, "client"),
  };
}

// --- the list --------------------------------------------------------------------------------------------

const header = (k: string) => sql<string | null>`${quotation.draft}->'header'->>${k}`;
/** Confire's sides with SAP's field names, so one query shape lists drafts and posted sides. `mine` is per caller
 *  (made by me), `next` the home tiles' journey filter (journey.ts). A posted side's dates and reference are SAP's,
 *  read with its proof, never mirrored. */
const sideFields = (userId: string): SqlFields => ({
  Step: { col: quotation.step, kind: "enum" },
  next: { col: nextSql(), kind: "enum" },
  mine: { col: sql<string>`case when ${quotation.createdBy} = ${userId} then 'yes' else 'no' end`, kind: "enum" },
  DocDate: { col: sql`(${header("DocDate")})::date`, kind: "date" },
  DocDueDate: { col: sql`(${header("DocDueDate")})::date`, kind: "date" },
  NumAtCard: { col: header("NumAtCard"), kind: "string" },
  DocumentStatus: { col: sql<string | null>`case when ${quotation.draft} is not null then 'bost_Open' end`, kind: "enum" },
  updatedAt: { col: quotation.updatedAt, kind: "date" },
});
/** Fields only Confire has: a filter on one lists the company's quotations Confire has a side of. */
const CONFIRE_ONLY = new Set(["Step", "next", "mine"]);
/** ponytail: the board's and the home's cap, and page 1's drafts; page them once a company keeps more open. */
const SIDE_CAP = 500;
/** shortcut: a posted side is proven among its company's newest 500 SAP quotations (one read); an older one leaves
 *  the board and the home, never the list — read more pages if a company keeps quoting past that. */
const PROOF_CAP = 500;

const sideCols = {
  QuotationId: quotation.id, Step: quotation.step, clientPrivate: quotation.clientPrivate, DocEntry: quotation.b1DocEntry,
  DocDate: header("DocDate"), DocDueDate: header("DocDueDate"), NumAtCard: header("NumAtCard"),
  stepAt: quotation.stepAt, sapStepAt: quotation.sapStepAt, updatedAt: quotation.updatedAt,
  // where a reclamation drops back to, which is where its bar stands (journeyOf)
  enteredFrom: sql<string | null>`case when ${quotation.step} = 'reclamation' then (select ${quotationEvent.payload}->>'from'
    from ${quotationEvent} where ${quotationEvent.quotationId} = ${quotation.id} and ${quotationEvent.kind} = 'moved'
    order by ${quotationEvent.at} desc limit 1) end`,
};

const sideQuery = (tenantId: string, scope: SQL, where: SQL | undefined, orderBy: SQL[]) =>
  db.select(sideCols).from(quotation).where(and(eq(quotation.tenantId, tenantId), scope, where))
    .orderBy(...orderBy, desc(quotation.updatedAt), quotation.id).limit(SIDE_CAP);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
type SideRow = Awaited<ReturnType<typeof sideQuery>>[number] & {
  DocNum: number | null; DocTotal: number | null; DocCurrency: string | null; DocumentStatus: string | null;
};
const listRow = (r: SideRow) => ({ ...r, Key: r.DocEntry === null ? r.QuotationId : String(r.DocEntry), stepView: stepViewOf({ step: r.Step }) });

async function draftRows(c: Seat, where?: SQL, orderBy: SQL[] = []): Promise<SideRow[]> {
  return (await sideQuery(c.tenantId, ownDrafts(c.cardCode), where, orderBy))
    .map((r) => ({ ...r, DocNum: null, DocTotal: null, DocCurrency: null, DocumentStatus: "bost_Open" }));
}

/** The company's quotations Confire has a side of: its drafts, then the posted ones SAP says are its CardCode's,
 *  with SAP's header fields from that same read. A down agent costs the posted ones (`sapUnavailable`), never the
 *  drafts. */
async function companySides(c: Seat, where?: SQL, orderBy: SQL[] = [], select: string[] = ALWAYS): Promise<{ rows: SideRow[]; sapUnavailable?: true }> {
  const drafts = await draftRows(c, where, orderBy);
  try {
    const conn = await tenantConnector(c.tenantId);
    const sap = await viaB1(() => readPages(conn.b1, "Quotations", {
      filter: `CardCode eq '${escapeLiteral(c.cardCode)}'`, select, orderby: "DocEntry desc", maxPageSize: PROOF_CAP,
    }, { maxPages: 1 }));
    const byEntry = new Map(sap.rows.map((r) => [Number(r.DocEntry), r]));
    if (!conn.companyDb || !byEntry.size) return { rows: drafts };
    const posted = await sideQuery(c.tenantId,
      and(eq(quotation.b1Company, conn.companyDb), inArray(quotation.b1DocEntry, [...byEntry.keys()]))!, where, orderBy);
    return {
      rows: [...drafts, ...posted.map((r) => {
        const d = byEntry.get(r.DocEntry!)!;
        return {
          ...r, DocNum: num(d.DocNum), DocDate: typeof d.DocDate === "string" ? d.DocDate.slice(0, 10) : null, DocTotal: num(d.DocTotal),
          DocCurrency: typeof d.DocCurrency === "string" ? d.DocCurrency : null,
          DocumentStatus: typeof d.DocumentStatus === "string" ? d.DocumentStatus : null,
        };
      })],
    };
  } catch (e) {
    console.warn(`[portal quotations] ${c.tenantId}: posted quotations not proven:`, e instanceof Error ? e.message : e);
    return { rows: drafts, sapUnavailable: true };
  }
}

/** The quotations the home and the board show: companySides with each one's journey. */
export async function companyJourneys(c: Seat) {
  const [{ rows, sapUnavailable }, beas] = await Promise.all([companySides(c), beasOf(db, c.tenantId)]);
  return {
    sapUnavailable,
    rows: rows.map((r) => ({
      ...listRow(r),
      journey: journeyOf(lifecycleOf({ beas, at: r.Step }), {
        step: r.Step, clientPrivate: r.clientPrivate, fromPortal: true, posted: r.DocEntry !== null, submitted: null,
        entered: r.enteredFrom ? { by: "sap", from: r.enteredFrom } : null,
      }),
    })),
  };
}

/** The company's posted quotations Confire has a side of, as SAP proves them: the home's walk. The proof reads
 *  DocEntry alone — the overview's own read carries the header fields. */
export async function provenPosted(c: Seat): Promise<string[]> {
  const { rows } = await companySides(c, isNotNull(quotation.b1DocEntry), [], ["DocEntry"]);
  return rows.map((r) => r.QuotationId);
}

/** Whether `id` is one of the company's quotations: its draft, or a side SAP proves (proof). */
export const assertOwn = (c: Seat, id: string) => proof(c, { id });

// --- submit ----------------------------------------------------------------------------------------------

/** The latest figures the customer sent for a block (its `submitted` event), or null. */
async function frozenPrices(quotationId: string, configId: string): Promise<PortalPrice[] | null> {
  const [e] = await db.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, quotationId), eq(quotationEvent.kind, "submitted")))
    .orderBy(desc(quotationEvent.at)).limit(1);
  return (e?.payload as FrozenInputs | null | undefined)?.prices?.[configId] ?? null;
}

/**
 * The customer sends its private draft (§5.7), checked here, at the trust boundary, on the draft it read
 * (`expectUpdatedAt`; lifecycle.ts' submit re-checks it under the lock): at least one line; every existing item
 * one its own company ordered before (one live read); every block calculated. A refusal names what to fix. The
 * submit freezes each indicative block's figures — what the customer saw.
 */
async function submitDraft(c: Seat, id: string, expectUpdatedAt: Date) {
  const actor = actorOf(c);
  const [row] = await db.select().from(quotation).where(and(eq(quotation.id, id), eq(quotation.tenantId, c.tenantId))).limit(1);
  fenced(row, actor);
  if (!row!.draft || row!.updatedAt.getTime() !== expectUpdatedAt.getTime())
    throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
  const lines = row!.draft.lines;
  if (!lines.length) throw bad("QUOTE_EMPTY");
  const items = [...new Set(lines.flatMap((l) => (l.kind === "item" ? [l.ItemCode] : [])))];
  if (items.length) {
    const known = new Set((await orderedBefore(c.tenantId, c.cardCode)).map((i) => i.ItemCode));
    const unknown = items.filter((code) => !known.has(code));
    if (unknown.length) throw bad("QUOTE_ITEM_NOT_ORDERED", unknown.join(", "));
  }
  const blocks = await db.select({
    id: configuration.id, name: configuration.name, candidates: configuration.candidates, batches: configuration.batches,
    calculatedAt: configuration.calculatedAt, portalPricing: configModel.portalPricing,
  }).from(configuration).innerJoin(configModel, eq(configModel.id, configuration.modelId))
    .where(and(eq(configuration.quotationId, id), eq(configuration.tenantId, c.tenantId)));
  const open = blocks.filter((b) => b.calculatedAt === null || !b.candidates.length);
  if (open.length) throw bad("QUOTE_BLOCK_NOT_CALCULATED", open.map((b) => b.name.trim() || "—").join(", "));
  const prices = Object.fromEntries(blocks.filter((b) => b.portalPricing === "indicative")
    .map((b) => [b.id, toPortalPrices(b.candidates, b.batches)]));
  await submit(c.tenantId, id, actor, { expectUpdatedAt, prices });
  return portalView(c, { id });
}

// --- blocks ----------------------------------------------------------------------------------------------

/**
 * A configured block as the portal configurator draws it (spec §7.1): the projection of its model, form and
 * lookups (projection.ts, the fence), never a candidate. Its quotation is fenced first. The read brings a stale
 * calculation up to date while the customer may write it (liveProject). `prices`: an indicative model's figures —
 * live while the customer edits, then those it sent; none once posted (the quotation shows SAP's).
 */
async function blockPayload(c: Seat, configId: string) {
  const [b] = await db.select({ quotationId: configuration.quotationId }).from(configuration)
    .where(and(eq(configuration.id, configId), eq(configuration.tenantId, c.tenantId))).limit(1);
  if (!b) throw new ORPCError("NOT_FOUND");
  const { proven } = await proof(c, { id: b.quotationId });
  const live = await liveProject(c.tenantId, and(eq(configuration.id, configId), eq(configuration.tenantId, c.tenantId))!, "external");
  const { row, model, lookups, prop, writable } = live;
  const def = model.definition;
  const indicative = model.portalPricing === "indicative";
  const form = toPortalForm(formState(def, lookups, prop, row.tables), indicative);
  // A failed calculation's message is the engine's (a formula's error) unless no candidate fits the inputs.
  const calc = live.calculation;
  return {
    block: {
      id: row.id, quotationId: b.quotationId, name: row.name, modelId: row.modelId, entries: row.entries, batches: row.batches,
      tables: toPortalRows(def, row.tables), calculatedAt: row.calculatedAt, updatedAt: row.updatedAt,
    },
    model: { id: model.id, name: model.name, portalPricing: model.portalPricing, definition: toPortalModelDef(def) },
    canEdit: writable,
    form,
    lookups: toPortalLookups(def, form, lookups),
    missing: live.missing,
    prices: !indicative || proven !== undefined ? null
      : writable ? toPortalPrices(row.candidates, row.batches) : await frozenPrices(b.quotationId, row.id),
    calcError: calc.state !== "failed" ? null : calc.noSolution ? calc.message ?? null : t("QUOTE_BLOCK_UNPRICED"),
  };
}

const BlockZ = z.object({ id: z.uuid() });

export const blocksRouter = {
  get: configuratorReads.input(BlockZ).handler(({ input, context }) => blockPayload(context, input.id)),

  /** The block's label on the quotation. */
  update: configuratorWrites.input(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200) }))
    .handler(async ({ input, context }) => {
      const w = await writableBlock(context.tenantId, input.id, actorOf(context));
      await writeBlock(context.tenantId, input.id, w, { name: input.name });
      return blockPayload(context, input.id);
    }),

  /** One edit is one call (§7.1): write what changed, emptying the candidates in the same statement, and answer
   *  the payload — which calculates once the inputs are complete. A broken rule keeps the last calculation. */
  calculate: configuratorWrites.input(z.object({ id: z.uuid(), ...PatchZ })).handler(async ({ input, context }) => {
    const { id, ...patch } = input;
    const w = await writableBlock(context.tenantId, id, actorOf(context));
    if (touchesEngine(patch)) {
      const [stored] = await db.select({
        modelId: configuration.modelId, name: configuration.name, batches: configuration.batches,
        entries: configuration.entries, tables: configuration.tables, margin: configuration.margin,
      }).from(configuration).where(and(eq(configuration.id, id), eq(configuration.tenantId, context.tenantId))).limit(1);
      const def = (await loadModel(context.tenantId, stored!.modelId)).definition;
      const problems = patchProblems(def, patch, "external");
      if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_EDITABLE", problems.join("; ")) });
      defaultQuantities(def, patch);
      const keep = await keepsCandidates(context.tenantId, stored!, patch);
      await writeBlock(context.tenantId, id, w, {
        ...patchColumns(patch), ...(keep ? {} : { candidates: [], selection: null, calculatedAt: null }),
      });
    }
    return blockPayload(context, id);
  }),

  /** Value help (§7.1): a table the model names, of a model the customer may use — published, or the model of a
   *  block on one of its company's drafts (unpublishing never breaks a draft). Hidden columns out. */
  queryPage: configuratorReads.input(QueryPageZ).handler(async ({ input, context }) => {
    const model = await loadModel(context.tenantId, input.modelId);
    const own = model.portal || (await db.select({ id: configuration.id }).from(configuration)
      .innerJoin(quotation, eq(quotation.id, configuration.quotationId))
      .where(and(eq(configuration.modelId, model.id), eq(quotation.tenantId, context.tenantId), ownDrafts(context.cardCode))).limit(1)).length > 0;
    if (!own || !referencedTables(model.definition).has(input.table)) throw new ORPCError("NOT_FOUND");
    // Only a filter the model declares: a free one on a column the portal hides would answer, row count by row
    // count, what that column holds.
    if (input.where && !declaresWhere(model.definition, input.table, input.where)) throw new ORPCError("NOT_FOUND");
    return toPortalPage(model.definition, input.table, await queryTablePage(context.tenantId, input));
  }),
};

// --- the router ------------------------------------------------------------------------------------------

/** What `rows` answers: one page, `Key` on every row (a posted one's DocEntry, a draft's QuotationId). */
type RowsPage = { rows: Record<string, unknown>[]; keys: string[]; total?: number; nextCursor?: string; sapUnavailable?: true };
const KEYS = ["Key"];

export const quotationsRouter = {
  /** The company's drafts (page 1), then its SAP quotations newest first, read live under the CardCode fence as
   *  Documents reads them, Confire's step joined by DocEntry. A filter on Step, next or mine lists the company's
   *  quotations Confire has a side of. */
  rows: portalMemberProcedure
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      const fields = sideFields(context.user.id);
      if (input.query.filter.some((c) => CONFIRE_ONLY.has(c.field))) {
        const { where, orderBy } = compileQuery(fields, input.query);
        const { rows, sapUnavailable } = await companySides(context, where, orderBy);
        return { rows: rows.map(listRow), keys: KEYS, total: rows.length, ...(sapUnavailable ? { sapUnavailable } : {}) };
      }
      // Drafts answer the fields they have; a query naming another one (SAP's alone) lists no draft.
      let drafts: ReturnType<typeof listRow>[] = [];
      if (!input.cursor) {
        let q: ReturnType<typeof compileListSql> | undefined;
        try { q = compileListSql(fields, input.query); } catch { q = undefined; }
        if (q) drafts = (await draftRows(context, q.where, q.orderBy)).map(listRow);
      }
      try {
        const { b1, companyDb } = await tenantConnector(context.tenantId);
        const schema = await docSchema(context.tenantId, b1, "Quotations");
        // The page's sales employee column is the name (docFeature), so read the code it is named by.
        const query = input.query.select.includes("SalesPersonName")
          ? { ...input.query, select: [...input.query.select, "SalesPersonCode"] } : input.query;
        const page = await readRows(b1, schema, "Quotations", { ...input, query, pageSize: DEFAULT_PAGE },
          { tenantId: context.tenantId, key: `portal:${context.cardCode}` }, `CardCode eq '${escapeLiteral(context.cardCode)}'`);
        const sap = await withNames(b1, page.rows.map((r) => projectRow(schema, r as Record<string, unknown>)));
        const sides = await sidesOf(context.tenantId, companyDb, sap.map((r) => Number(r.DocEntry)));
        return {
          rows: [...drafts, ...sap.map((r) => {
            const s = sides.get(Number(r.DocEntry));
            return { ...r, Key: String(r.DocEntry), QuotationId: s?.id ?? null, Step: s?.step ?? null, stepView: s ? stepViewOf(s) : null };
          })],
          keys: KEYS, nextCursor: page.nextCursor, total: page.total === undefined ? undefined : page.total + drafts.length,
        };
      } catch (e) {
        // A down agent costs SAP's rows, never the drafts (§2); past page 1 there is nothing else to show. A query
        // the list cannot run is the caller's to fix, not an outage.
        if (input.cursor || (e instanceof ORPCError && e.code === "BAD_REQUEST")) throw e;
        console.warn(`[portal quotations] ${context.tenantId}: SAP quotations not read:`, e instanceof Error ? e.message : e);
        return { rows: drafts, keys: KEYS, sapUnavailable: true };
      }
    }),

  /** The board: the company's quotations Confire has a side of, by step, with `beas` (the Beas steps are columns). */
  board: portalMemberProcedure.handler(async ({ context }) => {
    const [{ rows, sapUnavailable }, beas] = await Promise.all([companySides(context), beasOf(db, context.tenantId)]);
    return { rows: rows.map(listRow), beas, ...(sapUnavailable ? { sapUnavailable } : {}) };
  }),

  /** The steps a quotation can be on, for the list's Step filter: the active ones (the Beas steps only with Beas). */
  steps: portalMemberProcedure.handler(async ({ context }) =>
    lifecycleOf({ beas: await beasOf(db, context.tenantId) }).steps.map(({ key }) => ({ key }))),

  get: portalMemberProcedure.input(refZ({})).handler(({ input, context }) => portalView(context, refOf(input))),

  /** A new private draft of the company: its header is the server's (createDraft), never the customer's. */
  create: portalBuyerProcedure.handler(({ context }) => createDraft(context.tenantId, actorOf(context))),

  /** The customer's reference and comments, and the lines (existing items, new items, its blocks' places). */
  patch: portalBuyerProcedure
    .input(z.object({
      id: z.uuid(), header: PortalHeaderZ.strict().optional(), lines: z.array(DraftLineZ).max(500).optional(),
      expectUpdatedAt: z.coerce.date(),
    }))
    .handler(({ input, context }) => patchDraft(context.tenantId, input.id, actorOf(context), input)),

  addBlock: configuratorWrites
    .input(z.object({ id: z.uuid(), modelId: z.uuid(), name: z.string().trim().max(200) }))
    .handler(({ input, context }) => addBlock(context.tenantId, input.id, actorOf(context), { modelId: input.modelId, name: input.name })),

  removeBlock: configuratorWrites
    .input(z.object({ id: z.uuid(), configId: z.uuid() }))
    .handler(({ input, context }) => removeBlock(context.tenantId, input.id, actorOf(context), input.configId)),

  /** The private draft only: once sent, it is the supplier's record too. */
  remove: portalBuyerProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    await deleteDraft(context.tenantId, input.id, actorOf(context));
    return { id: input.id };
  }),

  submit: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), expectUpdatedAt: z.coerce.date() }))
    .handler(({ input, context }) => submitDraft(context, input.id, input.expectUpdatedAt)),

  /** The customer's undo of a submit, while nothing has happened since. */
  withdraw: portalBuyerProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    await withdraw(context.tenantId, input.id, actorOf(context));
    return portalView(context, { id: input.id });
  }),

  /** Accept a posted quotation (final) or ask for changes (back to draft, staff's), whoever made it. A SAP-made one
   *  gets its side now. Nothing is written to SAP: staff copy an accepted one to an order. */
  answer: portalBuyerProcedure
    .input(refZ({ accept: z.boolean(), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const { id, proven } = await writableSide(context, refOf(input));
      const r = await move(context.tenantId, id, input.accept ? "accepted" : "draft", actorOf(context), { note: input.note, proven });
      return { step: r.to };
    }),

  /** How far SAP has taken it (the walk): the page refetches `get` when it moved. */
  progress: portalMemberProcedure.input(refZ({})).handler(async ({ input, context }) => {
    const { side, proven } = await proof(context, refOf(input));
    return side ? quotationProgress(context.tenantId, side.id, actorOf(context), proven) : { changed: false };
  }),

  /** The SAP quotation's print layout, after the CardCode check. */
  print: portalMemberProcedure.input(z.object({ docEntry: z.number().int().positive() })).handler(async ({ input, context }) => {
    const { b1 } = await tenantConnector(context.tenantId);
    const row = await ownDoc(b1, context, "Quotations", input.docEntry, ["CardCode", "DocType"]);
    return printDocument(context.tenantId, "Quotations", input.docEntry, row);
  }),

  /** The timeline, customer side: external events only (timelineEvents' SQL is the fence) and the SAP documents of
   *  its CardCode. Every seat may comment, viewers included; a customer's comment is always external. */
  timeline: {
    list: portalMemberProcedure.input(refZ({})).handler(async ({ input, context }) => {
      const { side, proven } = await proof(context, refOf(input));
      return side ? timelineEvents(context.tenantId, side.id, actorOf(context), proven) : { events: [], labels: {} };
    }),

    /** Live SAP, apart from `list`, so a down agent costs these rows only. */
    documents: portalMemberProcedure.input(refZ({})).handler(async ({ input, context }) => {
      const { side } = await proof(context, refOf(input));
      // shortcut: a SAP-made quotation without a side lists no documents until something gives it one; walk its
      // DocEntry directly if customers miss them.
      return side ? quotationDocuments(context.tenantId, side.id, actorOf(context)) : { quotations: [] };
    }),

    comment: portalMemberProcedure
      .input(refZ({ note: z.string().trim().min(1).max(4000) }))
      .handler(async ({ input, context }) => {
        const { id, proven } = await writableSide(context, refOf(input));
        return { id: await addComment(context.tenantId, id, actorOf(context), input.note, false, proven) };
      }),
  },
};

/** The catalog (D21): every published model, for every company on the tenant. */
export const modelsRouter = {
  list: configuratorReads.handler(({ context }) =>
    db.select({
      id: configModel.id, name: configModel.name, portalPricing: configModel.portalPricing,
      description: sql<string | null>`${configModel.definition}->>'description'`,
    })
      .from(configModel)
      .where(and(eq(configModel.tenantId, context.tenantId), eq(configModel.portal, true)))
      .orderBy(configModel.name)),
};

/** What the company may quote as an existing item (ordered-before.ts): its own orders' items, read live. */
export const orderedBeforeProcedure = portalMemberProcedure.handler(({ context }) => orderedBefore(context.tenantId, context.cardCode));
