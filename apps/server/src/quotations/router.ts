import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { canRead, ListQueryZ, type ListQuery } from "@confire/db";
import { allows } from "@confire/db/license";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { entitySchema } from "../entities/entity-meta.ts";
import { bad as badQuery, readRows } from "../entities/entity-read.ts";
import { DEFAULT_PAGE, tenantConnector, viaB1 } from "../sap/b1.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { sapDocuments } from "../requests/timeline.ts";
import { duplicateQuotation } from "./duplicate.ts";
import { PostZ, postQuotation, previewLines, updateQuotation, UpdateZ } from "./post.ts";

// SAP's quotations, staff side (spec 2026-12-11-no-quotation-table-design.md §4.4): Confire stores none. The list is
// SAP's, live, keyed by DocEntry; SAP's create form's Save (post, a customer's request too); a posted one's edit;
// Duplicate (the form filled from a SAP quotation); what a quotation became. Where a portal customer's order stands is
// its request's (requests/). Quotations are base; a configured line needs the Configurator. Every procedure needs the
// user's Read on SAP's Quotations (sap-access.ts: Confire is the only fence); post and update check Write themselves
// (post.ts).

const readsQuotations = requireSap("read").adaptInput(() => "Quotations");
const quotationsProcedure = userProcedure.use(readsQuotations);
const DocEntryZ = z.object({ docEntry: z.number().int().positive() });

/** What `rows` answers: one page, `Key` (the DocEntry) on every row (`keys`). */
type RowsPage = { rows: Record<string, unknown>[]; keys: string[]; total?: number; nextCursor?: string; sapError?: string };
const KEYS = ["Key"];

/** The caller's "mine" as the list's SalesPersonCode filter (ui-views.ts withMine), read only when asked for. */
const mineOf = async (tenantId: string, userId: string, q: ListQuery) =>
  q.filter.some((c) => c.field === "mine") ? withMine(q, await salesPersonOf(tenantId, userId)) : q;

export const quotationsRouter = {
  rows: quotationsProcedure
    .meta(openapi({
      summary: "List the quotations",
      description: "SAP's Sales Quotations newest first, read live. Fields are SAP's names (DocEntry, DocNum, CardCode, CardName, DocDate, DocTotal, DocumentStatus, SalesPersonCode…), plus `mine` (yes: the caller's sales employee). `Key` is the DocEntry. Page on with `cursor`. A portal customer's request, and where it stands, is `requests.rows`.",
    }))
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      const query = await mineOf(context.tenantId, context.userId, input.query);
      const conn = await tenantConnector(context.tenantId);
      const schema = await viaB1(() => entitySchema(context.tenantId, conn.b1, "Quotations")).catch(badQuery);
      const page = await readRows(conn.b1, schema, "Quotations", { query, cursor: input.cursor, count: input.count, pageSize: DEFAULT_PAGE },
        { tenantId: context.tenantId, key: "quotations" });
      return { rows: page.rows.map((r) => ({ ...r, Key: String(r.DocEntry) })), keys: KEYS, nextCursor: page.nextCursor, total: page.total };
    }),

  duplicate: quotationsProcedure
    .meta(openapi({ summary: "Copy a quotation into a new one", description: "The SAP quotation's header (newly dated) and lines, to fill a new quotation with: each of its configurations copied as a new one, its lines tagged with the copy. Without the Configurator, its configured lines are left out. Nothing is posted." }))
    .input(DocEntryZ)
    // A configured line needs the Configurator (§5.10): without it the copy carries the plain lines only.
    .handler(({ input, context }) =>
      duplicateQuotation(context.tenantId, context.userId, input.docEntry, { configurator: allows(context.license, "configurator") })),

  post: quotationsProcedure
    .meta(openapi({ summary: "Post a quotation to SAP", description: "Creates the SAP Sales Quotation from a header and lines (SAP's field names). A configured line is tagged `U_CF_Config` with its configuration (`configs.create`), whose lines it must be: its price, and its alternative lines for the configuration's extra quantities, are set here from the configuration, while a UnitPrice typed over the calculated one (`U_CF_CalcPrice`) stays. Refused, naming the line: a configurable item outside a configuration, a configuration not calculated or with no design picked among several, or another quotation's. `commandId` is the caller's own key for this quotation: a retry with it never makes a second document. `requestId` posts a portal customer's request (its header's CardCode), which moves to quoted; `dealId` links the quotation to a CRM deal; `notify` sends it to the customer from the workspace's mailbox. Answers the SAP `docEntry` and `docNum`." }))
    .input(PostZ)
    .handler(({ input, context }) => postQuotation(context.tenantId, context.userId, input)),

  /** Save a posted quotation's edit: its changed header fields and every line it keeps, as one SAP update under its
   *  ETag (post.ts updateQuotation). The quotation page's Save; the tools write through b1.write. */
  update: quotationsProcedure
    .input(UpdateZ)
    .handler(({ input, context }) => updateQuotation(context.tenantId, context.userId, input)),

  /** The lines as a post would price them now: each configured line its configuration's price, its alternatives
   *  added. What a post proposal shows before the user confirms it. */
  priceLines: quotationsProcedure
    .input(PostZ.pick({ lines: true, requestId: true }))
    .handler(async ({ input, context }) => ({ lines: await previewLines(context.tenantId, input.lines, input.requestId ?? null) })),

  /** Live SAP: what the quotation became — its orders, deliveries, invoices (and Beas' work orders, reclamations) —
   *  only the sets the user may read. The staff quotation page's. */
  documents: quotationsProcedure
    .input(DocEntryZ)
    .handler(async ({ input, context }) => {
      const [a, docs] = await Promise.all([context.sapAccess(), sapDocuments(context.tenantId, input.docEntry, () => true)]);
      return { quotations: docs.quotations.map((q) => ({ ...q, chain: q.chain.filter((d) => canRead(a, d.entity)) })) };
    }),
};
