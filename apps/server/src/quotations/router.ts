import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  canRead, db, FilterCondZ, ListQueryZ, movesFor, portalCompany, quotation, type ListQuery,
} from "@confire/db";
import { allows } from "@confire/db/license";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { compileListSql, compileQuery, type SqlFields } from "../platform/list-sql.ts";
import { addComment, beasOf, lifecycleFor, move, sidesOf, stateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { listedIn, stepFields, stepViewOf } from "../lifecycle/lifecycle-sql.ts";
import { advanceSapSteps } from "../lifecycle/walk.ts";
import { entitySchema } from "../entities/entity-meta.ts";
import { bad as badQuery, readRows } from "../entities/entity-read.ts";
import { DEFAULT_PAGE, tenantCompany, tenantConnector, viaB1 } from "../sap/b1.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { duplicateQuotation } from "./duplicate.ts";
import { PostZ, postQuotation, previewLines, updateQuotation, UpdateZ } from "./post.ts";
import { quotationDocuments, timelineEvents } from "./timeline.ts";
import { quotationView } from "./view.ts";

// The quotation, staff side (spec 2026-12-07-configure-lines-design.md §5.2, §5.6): the list of SAP's quotations
// with Confire's step, SAP's create form's Save (post, a customer's request too), Duplicate (the form filled from a
// SAP quotation), a portal customer's answers and the timeline. Staff store no draft; a posted quotation is SAP's,
// edited on its SAP document page (entities.*). Quotations are base; a configured line needs the Configurator.
// Every procedure needs the user's Read on SAP's Quotations (sap-access.ts: Confire is the only fence); post checks
// Write itself (post.ts).

const staff = (userId: string): Actor => ({ userId, side: "internal" });
/** The customer has a portal company: only then is there anyone to hold the timeline's conversation with. */
async function onPortal(tenantId: string, cardCode: string | null | undefined): Promise<boolean> {
  if (!cardCode) return false;
  const [row] = await db.select({ c: portalCompany.cardCode }).from(portalCompany)
    .where(and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, cardCode))).limit(1);
  return !!row;
}
const readsQuotations = requireSap("read").adaptInput(() => "Quotations");
const quotationsProcedure = userProcedure.use(readsQuotations);
const IdZ = z.object({ id: z.uuid() });

// --- the list --------------------------------------------------------------------------------------------

const steps = stepFields();
/** Confire's sides with SAP's field names, so a list query filtered on Confire's fields reads them as it would SAP.
 *  A side's dates and reference are not mirrored (§5.1). Its DocumentStatus is read off its step: open until a
 *  document descends from it (SAP closes a quotation it copies to an order). ponytail: a quotation closed by hand in
 *  SAP reads open here until its step moves; mirror DocumentStatus in the list fields if that ever misleads. */
const SIDE_FIELDS: SqlFields = {
  DocEntry: { col: quotation.b1DocEntry, kind: "number" },
  DocNum: { col: quotation.docNum, kind: "number" },
  CardCode: { col: quotation.cardCode, kind: "string" },
  CardName: { col: quotation.cardName, kind: "string" },
  SalesPersonCode: { col: quotation.salesPersonCode, kind: "number" },
  DocTotal: { col: sql<number | null>`${quotation.docTotal}::float8`, kind: "number" },
  DocCurrency: { col: quotation.currency, kind: "string" },
  DocumentStatus: {
    col: sql<string>`case when ${quotation.step} in ('quoted', 'accepted', 'declined') then 'bost_Open' else 'bost_Close' end`,
    kind: "enum",
  },
  Step: steps.step,
  FromPortal: { col: sql<string>`case when ${quotation.fromPortal} then 'yes' else 'no' end`, kind: "enum" },
  outcome: steps.outcome, turn: steps.turn, inStep: steps.inStep, ours: steps.ours,
};
/** Fields only Confire has: a filter on one reads Confire's sides alone (§5.8). */
const CONFIRE_ONLY = new Set(["Step", "FromPortal", "outcome", "turn", "inStep", "ours"]);
/** ponytail: the board's cap; page it once a workspace keeps more open at once. */
const SIDE_CAP = 500;

/** The sides of SAP quotations in the agent's company as list rows, newest first after the query's own order. */
async function sideRows(tenantId: string, where: SQL | undefined, orderBy: SQL[], company: string | null) {
  const rows = await db.select({
    QuotationId: quotation.id, Step: quotation.step, inStep: steps.inStep.col, FromPortal: quotation.fromPortal,
    DocEntry: quotation.b1DocEntry, DocNum: quotation.docNum, CardCode: quotation.cardCode, CardName: quotation.cardName,
    SalesPersonCode: quotation.salesPersonCode, DocTotal: SIDE_FIELDS.DocTotal!.col as SQL<number | null>, DocCurrency: quotation.currency,
    DocumentStatus: SIDE_FIELDS.DocumentStatus!.col as SQL<string>, updatedAt: quotation.updatedAt,
  }).from(quotation).where(and(eq(quotation.tenantId, tenantId), listedIn(company), where))
    .orderBy(...orderBy, desc(quotation.updatedAt), quotation.id).limit(SIDE_CAP);
  return rows.map((r) => ({ ...r, Key: String(r.DocEntry), stepView: stepViewOf({ step: r.Step }) }));
}

/** What `rows` answers: one page, `Key` (the DocEntry) on every row (`keys`). */
type RowsPage = { rows: Record<string, unknown>[]; keys: string[]; total?: number; nextCursor?: string; sapError?: string };
const KEYS = ["Key"];

/** The caller's "mine" as the list's SalesPersonCode filter (ui-views.ts withMine), read only when asked for. */
const mineOf = async (tenantId: string, userId: string, q: ListQuery) =>
  q.filter.some((c) => c.field === "mine") ? withMine(q, await salesPersonOf(tenantId, userId)) : q;

// --- the router ------------------------------------------------------------------------------------------

export const quotationsRouter = {
  rows: quotationsProcedure
    .meta(openapi({
      summary: "List the quotations",
      description: "SAP's Sales Quotations newest first, read live, each with `QuotationId` and `Step` (Confire's step key, null when Confire has no side of it yet). Fields are SAP's names (DocEntry, DocNum, CardCode, CardName, DocDate, DocTotal, DocumentStatus, SalesPersonCode…), plus `mine` (yes: the caller's sales employee). A filter on `Step`, `FromPortal` (yes/no), `outcome` (open, won, lost), `turn` (staff, client), `inStep` or `ours` lists only quotations Confire has a side of. `Key` is the DocEntry. Page on with `cursor`. A portal customer's request not yet posted is not here: `requests.rows`.",
    }))
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      const query = await mineOf(context.tenantId, context.userId, input.query);
      if (query.filter.some((c) => CONFIRE_ONLY.has(c.field))) {
        const { where, orderBy } = compileQuery(SIDE_FIELDS, query);
        const rows = await sideRows(context.tenantId, where, orderBy, await tenantCompany(context.tenantId));
        return { rows, keys: KEYS, total: rows.length };
      }
      const conn = await tenantConnector(context.tenantId);
      const schema = await viaB1(() => entitySchema(context.tenantId, conn.b1, "Quotations")).catch(badQuery);
      const page = await readRows(conn.b1, schema, "Quotations", { query, cursor: input.cursor, count: input.count, pageSize: DEFAULT_PAGE },
        { tenantId: context.tenantId, key: "quotations" });
      const sides = await sidesOf(context.tenantId, conn.companyDb, page.rows.map((r) => Number(r.DocEntry)));
      const rows = page.rows.map((r) => {
        const s = sides.get(Number(r.DocEntry));
        return { ...r, Key: String(r.DocEntry), QuotationId: s?.id ?? null, Step: s?.step ?? null, stepView: s ? stepViewOf(s) : null };
      });
      return { rows, keys: KEYS, nextCursor: page.nextCursor, total: page.total };
    }),

  /** The board: every quotation Confire has a side of (in the agent's company), with `beas`
   *  (whether the Beas steps are columns). */
  board: quotationsProcedure
    .input(z.object({ filter: z.array(FilterCondZ).max(20).optional(), search: z.string().max(200).optional() }))
    .handler(async ({ input, context }) => {
      const query = await mineOf(context.tenantId, context.userId, {
        select: [], filter: input.filter ?? [], orderby: [], ...(input.search ? { search: input.search } : {}),
      });
      const { where, orderBy } = compileQuery(SIDE_FIELDS, query);
      const [rows, beas] = await Promise.all([
        sideRows(context.tenantId, where, orderBy, await tenantCompany(context.tenantId)), beasOf(db, context.tenantId),
      ]);
      return { rows, beas };
    }),

  get: quotationsProcedure
    .meta(openapi({
      summary: "Read a quotation",
      description: "One quotation by Confire `id`, live from SAP: header and lines (SAP's field names; a configured line tagged `U_CF_Config`), step, the answers allowed now (`moves`) and `updatedAt`. Read and edit it as a SAP Quotations record by its `docEntry`.",
    }))
    .input(IdZ)
    .handler(async ({ input, context }) => {
      const v = await quotationView(context.tenantId, staff(context.userId), input);
      return { ...v, onPortal: v.fromPortal || await onPortal(context.tenantId, v.header.CardCode) };
    }),

  /** The answers staff may record on a SAP quotation's page (a portal customer's, once quoted: accepted, declined)
   *  and Confire's id to record them on; none for a quotation Confire has no side of. */
  moves: quotationsProcedure
    .input(z.object({ docEntry: z.number().int().positive() }))
    .handler(async ({ input, context }) => {
      const company = await tenantCompany(context.tenantId);
      const [side] = company ? await db.select().from(quotation).where(and(
        eq(quotation.tenantId, context.tenantId), eq(quotation.b1Company, company), eq(quotation.b1DocEntry, input.docEntry),
      )).limit(1) : [];
      if (!side) return { id: null, moves: [] };
      const state = await stateOf(db, side);
      return { id: side.id, moves: movesFor(await lifecycleFor(db, context.tenantId, state), state, "staff") };
    }),

  duplicate: quotationsProcedure
    .meta(openapi({ summary: "Copy a quotation into a new one", description: "The SAP quotation's header (newly dated) and lines, to fill a new quotation with: each of its configurations copied as a new one, its lines tagged with the copy. Without the Configurator, its configured lines are left out. Nothing is posted." }))
    .input(z.object({ docEntry: z.number().int().positive() }))
    // A configured line needs the Configurator (§5.10): without it the copy carries the plain lines only.
    .handler(({ input, context }) =>
      duplicateQuotation(context.tenantId, context.userId, input.docEntry, { configurator: allows(context.license, "configurator") })),

  move: quotationsProcedure
    .meta(openapi({ summary: "Record a portal customer's answer", description: "A quotation posted from a portal customer's request: record its answer — accepted or declined. Nothing else is moved by hand: SAP documents move the rest. `get` (or `moves` by DocEntry) lists the allowed `moves`. A request staff will not quote is declined with `requests.decline`." }))
    .input(z.object({ id: z.uuid(), to: z.string().min(1), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const r = await move(context.tenantId, input.id, input.to, staff(context.userId), { note: input.note });
      return { step: r.to };
    }),

  post: quotationsProcedure
    .meta(openapi({ summary: "Post a quotation to SAP", description: "Creates the SAP Sales Quotation from a header and lines (SAP's field names). A configured line is tagged `U_CF_Config` with its configuration (`configs.create`), whose lines it must be: its price, and its alternative lines for the configuration's extra quantities, are set here from the configuration, while a UnitPrice typed over the calculated one (`U_CF_CalcPrice`) stays. Refused, naming the line: a configurable item outside a configuration, a configuration not calculated or with no design picked among several, or another quotation's. `commandId` is the caller's own key for this quotation: a retry with it never makes a second document. `requestId` posts a portal customer's request (its header's CardCode); `dealId` links the quotation to a CRM deal; `notify` sends it to the customer from the workspace's mailbox." }))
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

  /** How far SAP has taken the board's cards, in one walk: the board refetches when a step moved; `due`: id → when
   *  goods on their way are due. */
  sync: quotationsProcedure
    .input(z.object({ ids: z.array(z.uuid()).min(1).max(SIDE_CAP) }))
    .handler(async ({ input, context }) => {
      // A read only finds SAP's documents: the viewer is never their actor.
      const { changed, due } = await advanceSapSteps(context.tenantId, input.ids);
      return { changed: changed > 0, due };
    }),

  timeline: {
    list: quotationsProcedure
      .meta(openapi({ summary: "A quotation's history", description: "Every event on a quotation, oldest first: created, moved (to which step, by staff, the customer or a SAP document), submitted, withdrawn, a block revised, comments, files, sent documents, with who and when. Internal notes included (staff only)." }))
      .input(IdZ)
      .handler(({ input, context }) => timelineEvents(context.tenantId, { quotationId: input.id }, staff(context.userId))),

    comment: quotationsProcedure
      .input(z.object({ id: z.uuid(), note: z.string().trim().min(1).max(4000), internal: z.boolean().default(true) }))
      .handler(async ({ input, context }) => ({
        id: await addComment(context.tenantId, { quotationId: input.id }, staff(context.userId), input.note, input.internal),
      })),

    /** Live SAP: the quotations it has been and what they became, only the sets the user may read (a deal's
     *  documents). Apart from `list`, so a down agent costs these rows only. */
    documents: quotationsProcedure
      .input(IdZ)
      .handler(async ({ input, context }) => {
        const [a, docs] = await Promise.all([context.sapAccess(), quotationDocuments(context.tenantId, input.id, staff(context.userId))]);
        return { quotations: docs.quotations.map((q) => ({ ...q, chain: q.chain.filter((d) => canRead(a, d.entity)) })) };
      }),
  },
};
