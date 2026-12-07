import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { ORPCError } from "@orpc/server";
import {
  allowedMove, canRead, db, DraftHeaderPatchZ, DraftLineZ, FilterCondZ, ListQueryZ, quotation, QuotationHeaderZ, SAP_MADE, type ListQuery,
} from "@confire/db";
import { allows } from "@confire/db/license";
import { configuratorProcedure, requireSap, userProcedure } from "../orpc/base.ts";
import { licenseError } from "../platform/license-fence.ts";
import { compileListSql, compileQuery, type SqlFields } from "../platform/list-sql.ts";
import { addComment, beasOf, lifecycleFor, move, sidesOf, staffVisible, type Actor } from "../lifecycle/lifecycle.ts";
import { stepText, t } from "../platform/i18n/index.ts";
import { listedIn, stepFields, stepViewOf } from "../lifecycle/lifecycle-sql.ts";
import { advanceSapSteps, sideFor } from "../lifecycle/walk.ts";
import { entitySchema } from "../entities/entity-meta.ts";
import { bad as badQuery, readRows } from "../entities/entity-read.ts";
import { DEFAULT_PAGE, tenantCompany, tenantConnector, viaB1 } from "../sap/b1.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { addBlock, createDraft, deleteDraft, duplicateBlock, duplicateQuotation, patchDraft, removeBlock } from "./drafts.ts";
import { postQuotation, updateQuotation } from "./post.ts";
import { quotationDocuments, quotationProgress, timelineEvents } from "./timeline.ts";
import { quotationView, refOf, refZ } from "./view.ts";

// The quotation, staff side (spec 2026-12-06-quotations-design.md §5.8, §5.9): one list over every SAP quotation
// and Confire's drafts, the form's one view, the draft writes, post and update, the step and the timeline.
// Quotations are base; a configured block needs the Configurator. Every procedure needs the user's Read on SAP's
// Quotations (sap-access.ts: Confire is the only fence); post and update check Write themselves (post.ts).

const staff = (userId: string): Actor => ({ userId, side: "internal" });
const readsQuotations = requireSap("read").adaptInput(() => "Quotations");
const quotationsProcedure = userProcedure.use(readsQuotations);
const blocksProcedure = configuratorProcedure.use(readsQuotations);

/** The side a write needs: a SAP-made quotation gets one now (sideFor), the first time anything needs it — unless
 *  `adoptable` refuses the write on a SAP-made quotation's state (SAP_MADE) first, so a refused write leaves none. */
const sideOf = (c: { tenantId: string; userId: string }, r: { id?: string; docEntry?: number }, adoptable?: () => Promise<void>) =>
  r.id ?? sideFor(c.tenantId, r.docEntry!, c.userId, adoptable);

// --- the list --------------------------------------------------------------------------------------------

const header = (k: string) => sql<string | null>`${quotation.draft}->'header'->>${k}`;
const steps = stepFields();
/** Confire's sides with SAP's field names, so one list query reads drafts, sides and SAP alike. A posted side's
 *  dates and reference are not mirrored (§5.1). Its DocumentStatus is read off its step, so the default Open view
 *  keeps posted sides beside the drafts: open until a document descends from it (SAP closes a quotation it copies
 *  to an order). ponytail: a quotation closed by hand in SAP reads open here until its step moves; mirror
 *  DocumentStatus in the list fields if that ever misleads. */
const SIDE_FIELDS: SqlFields = {
  DocEntry: { col: quotation.b1DocEntry, kind: "number" },
  DocNum: { col: quotation.docNum, kind: "number" },
  CardCode: { col: quotation.cardCode, kind: "string" },
  CardName: { col: quotation.cardName, kind: "string" },
  SalesPersonCode: { col: quotation.salesPersonCode, kind: "number" },
  DocTotal: { col: sql<number | null>`${quotation.docTotal}::float8`, kind: "number" },
  DocCurrency: { col: quotation.currency, kind: "string" },
  NumAtCard: { col: header("NumAtCard"), kind: "string" },
  DocDate: { col: sql`(${header("DocDate")})::date`, kind: "date" },
  DocDueDate: { col: sql`(${header("DocDueDate")})::date`, kind: "date" },
  DocumentStatus: {
    col: sql<string>`case when ${quotation.draft} is not null or ${quotation.step} in ('draft', 'quoted', 'accepted', 'declined') then 'bost_Open' else 'bost_Close' end`,
    kind: "enum",
  },
  Step: steps.step,
  FromPortal: { col: sql<string>`case when ${quotation.fromPortal} then 'yes' else 'no' end`, kind: "enum" },
  outcome: steps.outcome, turn: steps.turn, inStep: steps.inStep, first: steps.first, ours: steps.ours,
};
/** Fields only Confire has: a filter on one reads Confire's sides alone (§5.8). */
const CONFIRE_ONLY = new Set(["Step", "FromPortal", "outcome", "turn", "inStep", "first", "ours"]);
/** ponytail: the board's cap and page 1's drafts; page them once a workspace keeps more open at once. */
const SIDE_CAP = 500;

/** Staff-visible quotations as list rows, newest first after the query's own order: drafts, and with `posted`
 *  the sides of SAP quotations in the agent's company. */
async function sideRows(tenantId: string, where: SQL | undefined, orderBy: SQL[], posted: string | null | false) {
  const rows = await db.select({
    QuotationId: quotation.id, Step: quotation.step, inStep: steps.inStep.col, FromPortal: quotation.fromPortal,
    DocEntry: quotation.b1DocEntry, DocNum: quotation.docNum, CardCode: quotation.cardCode, CardName: quotation.cardName,
    SalesPersonCode: quotation.salesPersonCode, DocTotal: SIDE_FIELDS.DocTotal!.col as SQL<number | null>, DocCurrency: quotation.currency,
    NumAtCard: header("NumAtCard"), DocDate: header("DocDate"), DocDueDate: header("DocDueDate"), updatedAt: quotation.updatedAt,
  }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), staffVisible,
    listedIn(posted === false ? null : posted),
    where,
  )).orderBy(...orderBy, desc(quotation.updatedAt), quotation.id).limit(SIDE_CAP);
  return rows.map((r) => ({ ...r, Key: keyOf(r), stepView: stepViewOf({ step: r.Step }) }));
}

/** A list row's identity: SAP's DocEntry once posted, Confire's id for a draft (a uuid never reads as a number). */
const keyOf = (r: { QuotationId: string | null; DocEntry: unknown }) => (r.DocEntry == null ? r.QuotationId! : String(r.DocEntry));
/** What `rows` answers: one page, `Key` on every row (`keys`). */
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
      description: "Every quotation: Confire's drafts first (page 1 only), then SAP's Sales Quotations newest first, read live, each with `QuotationId` and `Step` (Confire's step key, null when Confire has no side of it yet). Fields are SAP's names (DocEntry, DocNum, CardCode, CardName, DocDate, DocTotal, DocumentStatus, SalesPersonCode…), plus `mine` (yes: the caller's sales employee). A filter on `Step`, `FromPortal` (yes/no), `outcome` (open, won, lost), `turn` (staff, client), `inStep`, `first` or `ours` lists only quotations Confire has a side of. A draft has no DocEntry; `Key` identifies every row (DocEntry, or a draft's QuotationId). Page on with `cursor`. When SAP does not answer, page 1 still lists the drafts and says so in `sapError`.",
    }))
    .input(z.object({ query: ListQueryZ, cursor: z.string().optional(), count: z.boolean().optional() }))
    .handler(async ({ input, context }): Promise<RowsPage> => {
      const query = await mineOf(context.tenantId, context.userId, input.query);
      if (query.filter.some((c) => CONFIRE_ONLY.has(c.field))) {
        const { where, orderBy } = compileQuery(SIDE_FIELDS, query);
        const rows = await sideRows(context.tenantId, where, orderBy, await tenantCompany(context.tenantId));
        return { rows, keys: KEYS, total: rows.length };
      }
      // Drafts answer the fields they have; a query naming another one (SAP's alone) lists no draft.
      let drafts: Awaited<ReturnType<typeof sideRows>> = [];
      if (!input.cursor) {
        let c: ReturnType<typeof compileListSql> | undefined;
        try { c = compileListSql(SIDE_FIELDS, query); } catch { c = undefined; }
        if (c) drafts = await sideRows(context.tenantId, c.where, c.orderBy, false);
      }
      try {
        const conn = await tenantConnector(context.tenantId);
        const schema = await viaB1(() => entitySchema(context.tenantId, conn.b1, "Quotations")).catch(badQuery);
        const page = await readRows(conn.b1, schema, "Quotations", { query, cursor: input.cursor, count: input.count, pageSize: DEFAULT_PAGE },
          { tenantId: context.tenantId, key: "quotations" });
        const sides = await sidesOf(context.tenantId, conn.companyDb, page.rows.map((r) => Number(r.DocEntry)));
        const rows = page.rows.map((r) => {
          const s = sides.get(Number(r.DocEntry));
          return { ...r, Key: String(r.DocEntry), QuotationId: s?.id ?? null, Step: s?.step ?? null, stepView: s ? stepViewOf(s) : null };
        });
        return {
          rows: [...drafts, ...rows], keys: KEYS, nextCursor: page.nextCursor,
          total: page.total === undefined ? undefined : page.total + drafts.length,
        };
      } catch (e) {
        // A down agent costs SAP's rows, never the drafts (§2); past page 1 there is nothing else to show.
        if (input.cursor) throw e;
        return { rows: drafts, keys: KEYS, sapError: e instanceof Error ? e.message : String(e) };
      }
    }),

  /** The board: every quotation Confire has a side of (drafts and posted, in the agent's company), with `beas`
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
      description: "One quotation as its form shows it, by Confire `id` or SAP `docEntry`: header (SAP's field names), lines (item, new item, or a configured block with its lines), step, the moves allowed now, and `commandId` / `updatedAt` / `etag` for the next write. A draft reads from Confire; a posted quotation live from SAP.",
    }))
    .input(refZ({}))
    .handler(({ input, context }) =>
      quotationView(context.tenantId, staff(context.userId), refOf(input))),

  create: quotationsProcedure
    .meta(openapi({
      summary: "Start a draft quotation",
      description: "A new draft quotation, dated today and valid 30 days, with the caller's sales employee; `cardCode` sets the customer (an SAP customer's CardCode). `block` starts it with a configured product of a model (see `configs.models`), named: its `configId` is in the answer, to fill with `configs.calculate`. Answers the quotation's `id`.",
    }))
    .input(z.object({
      cardCode: z.string().min(1).max(15).optional().describe("The customer's CardCode"),
      block: z.object({
        modelId: z.uuid().describe("The model to configure"),
        name: z.string().trim().min(1).max(200).describe("The configured product's name on the quotation"),
      }).optional().describe("A configured product to start with"),
    }))
    .handler(({ input, context }) => {
      if (input.block && !allows(context.license, "configurator")) throw licenseError("configurator");
      // Who made it, on its `created` event: the context fields no request can fill (orpc/base.ts).
      const via = context.mcpUserId ? "mcp" : context.assistantThreadId ? "assistant" : undefined;
      return createDraft(context.tenantId, staff(context.userId), input, via);
    }),

  patch: quotationsProcedure
    .meta(openapi({ summary: "Edit a draft quotation", description: "Header fields merged over the draft's (null clears CardCode, DocDate, DocDueDate or SalesPersonCode); `lines` replaces the lines whole, each configured block's `{ kind: \"block\", configId }` line kept once. `expectUpdatedAt` is the `updatedAt` read: a change since is a CONFLICT." }))
    .input(z.object({
      id: z.uuid(), header: DraftHeaderPatchZ.optional(), lines: z.array(DraftLineZ).max(500).optional(), expectUpdatedAt: z.coerce.date(),
    }))
    .handler(({ input, context }) => patchDraft(context.tenantId, input.id, staff(context.userId), input)),

  addBlock: blocksProcedure
    .input(refZ({ modelId: z.uuid(), name: z.string().trim().max(200), batches: z.array(z.number().int().min(1)).max(20).optional() }))
    .handler(async ({ input, context }) =>
      addBlock(context.tenantId, await sideOf(context, input, async () => {
        // At `quoted` nobody edits (canEdit): a block goes onto a reopened quotation, which has a side.
        throw new ORPCError("CONFLICT", { message: t("QUOTATION_LOCKED", stepText(SAP_MADE.step)) });
      }), staff(context.userId), { modelId: input.modelId, name: input.name, batches: input.batches })),

  removeBlock: blocksProcedure
    .input(z.object({ id: z.uuid(), configId: z.uuid() }))
    .handler(({ input, context }) => removeBlock(context.tenantId, input.id, staff(context.userId), input.configId)),

  duplicateBlock: blocksProcedure
    .input(z.object({ id: z.uuid(), configId: z.uuid() }))
    .handler(({ input, context }) => duplicateBlock(context.tenantId, input.id, staff(context.userId), input.configId)),

  remove: quotationsProcedure
    .input(z.object({ id: z.uuid() }))
    .handler(async ({ input, context }) => {
      await deleteDraft(context.tenantId, input.id, staff(context.userId));
      return { id: input.id };
    }),

  duplicate: quotationsProcedure
    .input(z.object({ id: z.uuid() }))
    // A configured block needs the Configurator (§5.9): without it the copy carries the plain lines only.
    .handler(({ input, context }) => duplicateQuotation(context.tenantId, input.id, staff(context.userId), { blocks: allows(context.license, "configurator") })),

  move: quotationsProcedure
    .meta(openapi({ summary: "Move a quotation to another step", description: "Move a quotation to another custom step: accepted (the customer said yes), declined, or back to draft from quoted (a reopen: Update then sends the change to SAP). Steps tied to SAP documents are never moved by hand; `get` lists the allowed `moves`." }))
    .input(refZ({ to: z.string().min(1), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const id = await sideOf(context, input, async () => {
        if (!allowedMove(await lifecycleFor(db, context.tenantId, SAP_MADE), SAP_MADE, "staff", input.to))
          throw new ORPCError("CONFLICT", { message: t("QUOTATION_MOVED_ON", stepText(SAP_MADE.step)) });
      });
      const r = await move(context.tenantId, id, input.to, staff(context.userId), { note: input.note });
      return { step: r.to };
    }),

  post: quotationsProcedure
    .meta(openapi({ summary: "Post a draft quotation to SAP", description: "Creates the SAP Sales Quotation from the draft: its header, its plain lines, each configured block's lines. `commandId` is the one `get` answered (a retry with it never makes a second document). `notify` sends it to the customer from the workspace's mailbox." }))
    .input(z.object({ id: z.uuid(), commandId: z.string().min(1), notify: z.boolean().optional() }))
    .handler(({ input, context }) => postQuotation(context.tenantId, context.userId, input)),

  update: quotationsProcedure
    .input(z.object({
      id: z.uuid(), commandId: z.string().min(1), header: QuotationHeaderZ.partial().optional(),
      // The ETag `get` answered: a change made in SAP since that read is a CONFLICT, never overwritten. Required
      // with any edit (header, lines, add); a bare re-quote of changed blocks needs none.
      etag: z.string().min(1).optional(),
      lines: z.array(z.object({ lineNum: z.number().int().nonnegative(), Quantity: z.number().positive().optional(), UnitPrice: z.number().nonnegative().optional(), ItemDescription: z.string().max(100).optional() })).max(500).optional(),
      add: z.array(DraftLineZ).max(500).optional(),
    }))
    .handler(({ input, context }) => updateQuotation(context.tenantId, context.userId, input)),

  /** How far SAP has taken this quotation: the page refetches `get` when it moved. */
  progress: quotationsProcedure
    .input(z.object({ id: z.uuid() }))
    .handler(({ input, context }) => quotationProgress(context.tenantId, input.id, staff(context.userId))),

  /** The same for the board's cards, in one walk; `due`: id → when goods on their way are due. */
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
      .input(z.object({ id: z.uuid() }))
      .handler(({ input, context }) => timelineEvents(context.tenantId, input.id, staff(context.userId))),

    comment: quotationsProcedure
      .input(refZ({ note: z.string().trim().min(1).max(4000), internal: z.boolean().default(true) }))
      .handler(async ({ input, context }) => ({
        id: await addComment(context.tenantId, await sideOf(context, input), staff(context.userId), input.note, input.internal),
      })),

    /** Live SAP: the quotations it has been and what they became, only the sets the user may read. Apart from
     *  `list`, so a down agent costs these rows only. */
    documents: quotationsProcedure
      .input(z.object({ id: z.uuid() }))
      .handler(async ({ input, context }) => {
        const [a, docs] = await Promise.all([context.sapAccess(), quotationDocuments(context.tenantId, input.id, staff(context.userId))]);
        return { quotations: docs.quotations.map((q) => ({ ...q, chain: q.chain.filter((d) => canRead(a, d.entity)) })) };
      }),
  },
};
