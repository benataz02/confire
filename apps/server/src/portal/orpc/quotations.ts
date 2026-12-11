import { z } from "zod";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db, quotation, request, ListQueryZ, type DocLine, type QuotationHeader, type RequestStatus } from "@confire/db";
import { escapeLiteral, readPages } from "@confire/b1";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";
import { portalMemberProcedure } from "./base.ts";
import { docSchema, ownDoc, withNames } from "./docs.ts";
import { ALWAYS, DOC_DEFAULTS, isDenied, projectRow } from "../doc-fields.ts";
import { loadPortalSettings } from "../settings.ts";
import { quotationView } from "../../quotations/view.ts";
import { stepViewOf } from "../../lifecycle/lifecycle-sql.ts";
import { actorOf, type Seat } from "../proof.ts";
import { readRows } from "../../entities/entity-read.ts";
import { printDocument } from "../../documents/print.ts";
import { DEFAULT_PAGE, tenantCompany, tenantConnector, viaB1 } from "../../sap/b1.ts";

// The customer's quotations (spec 2026-12-11-no-quotation-table-design.md §4.4): every SAP quotation of its CardCode,
// whoever made it, by its DocEntry, live, fenced by SAP's CardCode. The session's company is the only CardCode here
// (portal/orpc/base.ts), never an input. One posted from the company's own request names it (`requestId`, `status`):
// the request carries where the order stands, its answer and its timeline (requests.ts).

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
  const v = await quotationView(c.tenantId, actorOf(c), docEntry);
  const fields = (await loadPortalSettings(c.tenantId)).docFields?.Quotations ?? DOC_DEFAULTS;
  const keep = new Set([...ALWAYS, ...fields.header, "CardCode", "CardName"].filter((k) => !isDenied(k)));
  const header = Object.fromEntries(Object.entries(v.header).filter(([k]) => keep.has(k))) as QuotationHeader & { DocTotal?: number; DocumentStatus?: string };
  return { ...v, header, lines: v.lines.map((l) => portalLine(l, (f) => fields.lines.includes(f))) };
}

// --- the list --------------------------------------------------------------------------------------------

/** The company's requests posted as these SAP quotations, in the agent's company, by DocEntry: a row joins one only
 *  when the request's locked CardCode is the seat's — a quotation SAP moved to this company never reveals another
 *  customer's request. */
async function ownRequests(c: Seat, company: string | null, docEntries: number[]): Promise<Map<number, { id: string; status: RequestStatus }>> {
  if (!company || !docEntries.length) return new Map();
  const rows = await db.select({ id: request.id, status: request.status, docEntry: request.b1DocEntry }).from(request).where(and(
    eq(request.tenantId, c.tenantId), eq(request.cardCode, c.cardCode), eq(request.b1Company, company), inArray(request.b1DocEntry, docEntries),
  ));
  return new Map(rows.map((r) => [r.docEntry!, { id: r.id, status: r.status }]));
}

/** Retired: the home's (portal/orpc/home.ts) until Task 6. ponytail: a side is proven among its company's newest 500 SAP quotations (one read); an older one leaves the board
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
  /** The company's SAP quotations newest first, read live under the CardCode fence as Documents reads them; one
   *  posted from the company's request names it (`requestId`) and where it stands (`status`). */
  rows: portalMemberProcedure
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      const { b1, companyDb } = await tenantConnector(context.tenantId);
      const schema = await docSchema(context.tenantId, b1, "Quotations");
      // The page's sales employee column is the name (docFeature), so read the code it is named by.
      const query = input.query.select.includes("SalesPersonName")
        ? { ...input.query, select: [...input.query.select, "SalesPersonCode"] } : input.query;
      const page = await readRows(b1, schema, "Quotations", { ...input, query, pageSize: DEFAULT_PAGE },
        { tenantId: context.tenantId, key: `portal:${context.cardCode}` }, `CardCode eq '${escapeLiteral(context.cardCode)}'`);
      const sap = await withNames(b1, page.rows.map((r) => projectRow(schema, r as Record<string, unknown>)));
      const own = await ownRequests(context, companyDb, sap.map((r) => Number(r.DocEntry)));
      return {
        rows: sap.map((r) => {
          const req = own.get(Number(r.DocEntry));
          return { ...r, Key: String(r.DocEntry), requestId: req?.id ?? null, status: req?.status ?? null };
        }),
        keys: KEYS, nextCursor: page.nextCursor, total: page.total,
      };
    }),

  /** One SAP quotation of the company; `requestId`: the company's request it was posted as, whose page shows it. */
  get: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
    const v = await portalView(context, input.docEntry);
    const own = await ownRequests(context, await tenantCompany(context.tenantId), [input.docEntry]);
    return { ...v, requestId: own.get(input.docEntry)?.id ?? null };
  }),

  /** The SAP quotation's print layout, after the CardCode check. */
  print: portalMemberProcedure.input(DocEntryZ).handler(async ({ input, context }) => {
    const { b1 } = await tenantConnector(context.tenantId);
    const row = await ownDoc(b1, context, "Quotations", input.docEntry, ["CardCode", "DocType"]);
    return printDocument(context.tenantId, "Quotations", input.docEntry, row);
  }),
};
