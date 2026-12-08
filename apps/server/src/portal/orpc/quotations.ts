import { z } from "zod";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, quotation, lifecycleOf, ListQueryZ, type DocLine, type QuotationHeader } from "@confire/db";
import { escapeLiteral, readPages } from "@confire/b1";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";
import { portalBuyerProcedure, portalMemberProcedure } from "./base.ts";
import { docSchema, ownDoc, withNames } from "./docs.ts";
import { ALWAYS, DOC_DEFAULTS, isDenied, projectRow } from "../doc-fields.ts";
import { loadPortalSettings } from "../settings.ts";
import { quotationView } from "../../quotations/view.ts";
import { quotationDocuments, quotationProgress, timelineEvents } from "../../quotations/timeline.ts";
import { addComment, beasOf, move, sidesOf } from "../../lifecycle/lifecycle.ts";
import { stepViewOf } from "../../lifecycle/lifecycle-sql.ts";
import { sideFor } from "../../lifecycle/walk.ts";
import { actorOf, proof, type Seat } from "../proof.ts";
import { readRows } from "../../entities/entity-read.ts";
import { printDocument } from "../../documents/print.ts";
import { compileQuery, type SqlFields } from "../../platform/list-sql.ts";
import { DEFAULT_PAGE, tenantConnector, viaB1 } from "../../sap/b1.ts";

// The customer's quotations (quotations spec §5.7): every SAP quotation of its CardCode, whoever made it, by its
// DocEntry, fenced by a live SAP read of its CardCode (`proof`), never by Confire's list fields, with Confire's step.
// The session's company is the only CardCode here (portal/orpc/base.ts), never an input. Reads are any seat's,
// answers a buyer's or owner's. What the customer asks for before a quotation exists is a request (requests.ts).

const DocEntryZ = z.object({ docEntry: z.number().int().positive() });

// --- the view --------------------------------------------------------------------------------------------

/** The line fields a customer ever reads: what its own grid writes (PORTAL_LINE_FIELDS) and the line's place, kind
 *  and money — a SAP line carries far more (costs, profit, warehouses' stock), which never leaves. */
const LINE_FIELDS = new Set([...PORTAL_LINE_FIELDS, "LineNum", "LineType", "UnitPrice", "LineTotal", "U_CF_ItemCode"]);

/** A line as the customer may read it: the allowlist above, then the supplier's document fields (Settings → Portal,
 *  doc-fields.ts) say which of ItemCode, UnitPrice and LineTotal show; a hidden ItemCode is "" and the part code
 *  (U_CF_ItemCode, the item a configured line becomes) goes with it. */
function portalLine(l: DocLine, shows: (field: string) => boolean): DocLine {
  const kept = Object.fromEntries(Object.entries(l).filter(([k]) => LINE_FIELDS.has(k)
    && !(k === "U_CF_ItemCode" && !shows("ItemCode")) && !(k === "UnitPrice" && !shows("UnitPrice")) && !(k === "LineTotal" && !shows("LineTotal"))));
  return { ...kept, ItemCode: shows("ItemCode") ? l.ItemCode : "", Quantity: l.Quantity } as DocLine;
}

/** The quotation's view (quotations/view.ts), cut for the customer: its header and lines through the supplier's
 *  document fields — staff may have written Comments, and B1's remarks often hold internal notes. */
async function portalView(c: Seat, docEntry: number) {
  const v = await quotationView(c.tenantId, actorOf(c), { docEntry });
  const fields = (await loadPortalSettings(c.tenantId)).docFields?.Quotations ?? DOC_DEFAULTS;
  const keep = new Set([...ALWAYS, ...fields.header, "CardCode", "CardName"].filter((k) => !isDenied(k)));
  const header = Object.fromEntries(Object.entries(v.header).filter(([k]) => keep.has(k))) as QuotationHeader & { DocTotal?: number; DocumentStatus?: string };
  return { ...v, header, lines: v.lines.map((l) => portalLine(l, (f) => fields.lines.includes(f))) };
}

// --- the list --------------------------------------------------------------------------------------------

const yesNo = (c: SQL) => sql<string>`case when ${c} then 'yes' else 'no' end`;
/** Confire's fields of a side. `mine` is per caller (its request, posted); `FromPortal` is the home tiles'
 *  (home.ts figuresOf). A side's dates and reference are SAP's, read with its proof, never mirrored. */
const sideFields = (userId: string): SqlFields => ({
  Step: { col: quotation.step, kind: "enum" },
  FromPortal: { col: yesNo(sql`${quotation.fromPortal}`), kind: "enum" },
  mine: { col: yesNo(sql`${quotation.createdBy} = ${userId}`), kind: "enum" },
  updatedAt: { col: quotation.updatedAt, kind: "date" },
});
/** Fields only Confire has: a filter on one lists the company's quotations Confire has a side of. */
const CONFIRE_ONLY = new Set(["Step", "FromPortal", "mine"]);
/** ponytail: a side is proven among its company's newest 500 SAP quotations (one read); an older one leaves the board
 *  and the home, never the list — read more pages if a company keeps quoting past that. */
const PROOF_CAP = 500;

const sideCols = {
  QuotationId: quotation.id, Step: quotation.step, fromPortal: quotation.fromPortal, DocEntry: quotation.b1DocEntry,
  stepAt: quotation.stepAt, sapStepAt: quotation.sapStepAt, updatedAt: quotation.updatedAt,
};

const sideQuery = (tenantId: string, company: string, docEntries: number[], where: SQL | undefined, orderBy: SQL[]) =>
  db.select(sideCols).from(quotation).where(and(eq(quotation.tenantId, tenantId),
    eq(quotation.b1Company, company), inArray(quotation.b1DocEntry, docEntries), where))
    .orderBy(...orderBy, desc(quotation.updatedAt), quotation.id);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);
/** A side with SAP's header fields from the proving read. */
export type SideRow = Awaited<ReturnType<typeof sideQuery>>[number] & {
  DocNum: number | null; DocDate: string | null; DocTotal: number | null; DocCurrency: string | null;
  DocumentStatus: string | null;
};
export const listRow = (r: SideRow) => ({ ...r, Key: String(r.DocEntry), stepView: stepViewOf({ step: r.Step }) });

/** The company's quotations Confire has a side of: those SAP says are its CardCode's, with SAP's header fields from
 *  that same read. A down agent costs them all (`sapUnavailable`). */
export async function companySides(c: Seat, where?: SQL, orderBy: SQL[] = [], select: string[] = ALWAYS):
  Promise<{ rows: SideRow[]; sapUnavailable?: true }> {
  try {
    const conn = await tenantConnector(c.tenantId);
    const sap = await viaB1(() => readPages(conn.b1, "Quotations", {
      filter: `CardCode eq '${escapeLiteral(c.cardCode)}'`, select, orderby: "DocEntry desc", maxPageSize: PROOF_CAP,
    }, { maxPages: 1 }));
    const byEntry = new Map(sap.rows.map((r) => [Number(r.DocEntry), r]));
    if (!conn.companyDb || !byEntry.size) return { rows: [] };
    const sides = await sideQuery(c.tenantId, conn.companyDb, [...byEntry.keys()], where, orderBy);
    return {
      rows: sides.map((r): SideRow => {
        const d = byEntry.get(r.DocEntry!)!;
        return {
          ...r, DocNum: num(d.DocNum), DocDate: str(d.DocDate)?.slice(0, 10) ?? null,
          DocTotal: num(d.DocTotal), DocCurrency: str(d.DocCurrency), DocumentStatus: str(d.DocumentStatus),
        };
      }),
    };
  } catch (e) {
    console.warn(`[portal quotations] ${c.tenantId}: quotations not proven:`, e instanceof Error ? e.message : e);
    return { rows: [], sapUnavailable: true };
  }
}

/** The company's quotations Confire has a side of, as SAP proves them: the home's walk. The proof reads DocEntry
 *  alone — the overview's own read carries the header fields. */
export async function provenPosted(c: Seat): Promise<string[]> {
  const { rows } = await companySides(c, undefined, [], ["DocEntry"]);
  return rows.map((r) => r.QuotationId);
}

// --- the router ------------------------------------------------------------------------------------------

/** What `rows` answers: one page, `Key` (the DocEntry) on every row. */
type RowsPage = { rows: Record<string, unknown>[]; keys: string[]; total?: number; nextCursor?: string; sapUnavailable?: true };
const KEYS = ["Key"];

export const quotationsRouter = {
  /** The company's SAP quotations newest first, read live under the CardCode fence as Documents reads them,
   *  Confire's step joined by DocEntry. A filter on Step, FromPortal or mine lists the company's quotations Confire
   *  has a side of. */
  rows: portalMemberProcedure
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      if (input.query.filter.some((c) => CONFIRE_ONLY.has(c.field))) {
        const { where, orderBy } = compileQuery(sideFields(context.user.id), input.query);
        const { rows, sapUnavailable } = await companySides(context, where, orderBy);
        return { rows: rows.map(listRow), keys: KEYS, total: rows.length, ...(sapUnavailable ? { sapUnavailable } : {}) };
      }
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
        rows: sap.map((r) => {
          const s = sides.get(Number(r.DocEntry));
          return { ...r, Key: String(r.DocEntry), QuotationId: s?.id ?? null, Step: s?.step ?? null, stepView: s ? stepViewOf(s) : null };
        }),
        keys: KEYS, nextCursor: page.nextCursor, total: page.total,
      };
    }),

  /** The board: the company's quotations Confire has a side of, by step, with `beas` (the Beas steps are columns). */
  board: portalMemberProcedure.handler(async ({ context }) => {
    const [{ rows, sapUnavailable }, beas] = await Promise.all([companySides(context), beasOf(db, context.tenantId)]);
    return { rows: rows.map(listRow), beas, ...(sapUnavailable ? { sapUnavailable } : {}) };
  }),

  /** The steps a quotation can be on, for the list's Step filter: the active ones (the Beas steps only with Beas). */
  steps: portalMemberProcedure.handler(async ({ context }) =>
    lifecycleOf({ beas: await beasOf(db, context.tenantId) }).steps.map(({ key }) => ({ key }))),

  get: portalMemberProcedure.input(DocEntryZ).handler(({ input, context }) => portalView(context, input.docEntry)),

  /** Accept or decline a quotation posted from the company's request (movesFor): final either way. Nothing is
   *  written to SAP: staff copy an accepted one to an order. */
  answer: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), accept: z.boolean(), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const { proven } = await proof(context, { id: input.id });
      const r = await move(context.tenantId, input.id, input.accept ? "accepted" : "declined", actorOf(context), { note: input.note, proven });
      return { step: r.to };
    }),

  /** How far SAP has taken it (the walk): the page refetches `get` when it moved. */
  progress: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
    const { side, proven } = await proof(context, input);
    return side ? quotationProgress(context.tenantId, side.id, actorOf(context), proven) : { changed: false };
  }),

  /** The SAP quotation's print layout, after the CardCode check. */
  print: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
    const { b1 } = await tenantConnector(context.tenantId);
    const row = await ownDoc(b1, context, "Quotations", input.docEntry, ["CardCode", "DocType"]);
    return printDocument(context.tenantId, "Quotations", input.docEntry, row);
  }),

  /** The timeline, customer side: external events only (timelineEvents' SQL is the fence) and the SAP documents of
   *  its CardCode. Every seat may comment, viewers included; a customer's comment is always external. */
  timeline: {
    list: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
      const { side, proven } = await proof(context, input);
      return side ? timelineEvents(context.tenantId, { quotationId: side.id }, actorOf(context), proven) : { events: [], labels: {} };
    }),

    /** Live SAP, apart from `list`, so a down agent costs these rows only. */
    documents: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
      const { side } = await proof(context, input);
      // ponytail: a SAP-made quotation without a side lists no documents until something gives it one; walk its
      // DocEntry directly if customers miss them.
      return side ? quotationDocuments(context.tenantId, side.id, actorOf(context)) : { quotations: [] };
    }),

    /** A SAP-made quotation gets its side now (sideFor) — only after `proof`. */
    comment: portalMemberProcedure
      .input(DocEntryZ.extend({ note: z.string().trim().min(1).max(4000) }))
      .handler(async ({ input, context }) => {
        const p = await proof(context, input);
        const id = p.side?.id ?? await sideFor(context.tenantId, input.docEntry, context.user.id);
        return { id: await addComment(context.tenantId, { quotationId: id }, actorOf(context), input.note, false, p.proven) };
      }),
  },
};
