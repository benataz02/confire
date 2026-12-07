import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  canRead, db, DraftHeaderPatchZ, DraftLineZ, FilterCondZ, ListQueryZ, movesFor, portalCompany, quotation, type ListQuery,
} from "@confire/db";
import { allows } from "@confire/db/license";
import { configuratorProcedure, requireSap, userProcedure } from "../orpc/base.ts";
import { licenseError } from "../platform/license-fence.ts";
import { compileListSql, compileQuery, type SqlFields } from "../platform/list-sql.ts";
import { addComment, beasOf, lifecycleFor, move, sidesOf, staffVisible, stateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { listedIn, stepFields, stepViewOf } from "../lifecycle/lifecycle-sql.ts";
import { advanceSapSteps } from "../lifecycle/walk.ts";
import { entitySchema } from "../entities/entity-meta.ts";
import { bad as badQuery, readRows } from "../entities/entity-read.ts";
import { DEFAULT_PAGE, tenantCompany, tenantConnector, viaB1 } from "../sap/b1.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { addBlock, createDraft, deleteDraft, duplicateBlock, duplicateQuotation, patchDraft, removeBlock } from "./drafts.ts";
import { postQuotation } from "./post.ts";
import { quotationDocuments, timelineEvents } from "./timeline.ts";
import { quotationView } from "./view.ts";

// The quotation, staff side (spec 2026-12-06-quotations-design.md §5.8, §5.9): one list over every SAP quotation
// and Confire's drafts, the draft's form, its writes and its post, a portal customer's answers and the timeline. A
// posted quotation is SAP's, edited on its SAP document page (entities.*). Quotations are base; a configured block
// needs the Configurator. Every procedure needs the user's Read on SAP's Quotations (sap-access.ts: Confire is the
// only fence); post checks Write itself (post.ts).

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
const blocksProcedure = configuratorProcedure.use(readsQuotations);
const IdZ = z.object({ id: z.uuid() });

// --- the list --------------------------------------------------------------------------------------------

const header = (k: string) => sql<string | null>`${quotation.draft}->'header'->>${k}`;
const steps = stepFields();
/** A draft's DocumentStatus: Confire's, beside SAP's BoStatus members. */
const DRAFT = "draft";
/** Confire's sides with SAP's field names, so one list query reads drafts, sides and SAP alike. A posted side's
 *  dates and reference are not mirrored (§5.1). A draft's DocumentStatus is `draft`, Confire's value beside SAP's
 *  (`sapQuery`); a posted side's is read off its step, so the default Open view keeps posted sides beside the
 *  drafts: open until a document descends from it (SAP closes a quotation it copies to an order). ponytail: a quotation closed by hand in SAP reads open here until its step moves; mirror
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
    col: sql<string>`case when ${quotation.draft} is not null then 'draft' when ${quotation.step} in ('draft', 'quoted', 'accepted', 'declined') then 'bost_Open' else 'bost_Close' end`,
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

/** The query SAP is asked: `draft` dropped from its DocumentStatus conditions (no SAP quotation is a draft, and SAP
 *  refuses a member it does not know). Undefined when a condition allows drafts alone: SAP has no row for it. */
function sapQuery(q: ListQuery): ListQuery | undefined {
  const filter: ListQuery["filter"] = [];
  for (const c of q.filter) {
    if (c.field !== "DocumentStatus" || (c.op !== "eq" && c.op !== "in" && c.op !== "ne")) { filter.push(c); continue; }
    if (c.op === "ne") { if (c.value !== DRAFT) filter.push(c); continue; }
    const rest = [c.value].flat().filter((v) => v !== DRAFT);
    if (!rest.length) return undefined;
    filter.push(c.op === "in" ? { ...c, value: rest } : c);
  }
  return { ...q, filter };
}

/** Staff-visible quotations as list rows, newest first after the query's own order: drafts, and with `posted`
 *  the sides of SAP quotations in the agent's company. */
async function sideRows(tenantId: string, where: SQL | undefined, orderBy: SQL[], posted: string | null | false) {
  const rows = await db.select({
    QuotationId: quotation.id, Step: quotation.step, inStep: steps.inStep.col, FromPortal: quotation.fromPortal,
    DocEntry: quotation.b1DocEntry, DocNum: quotation.docNum, CardCode: quotation.cardCode, CardName: quotation.cardName,
    SalesPersonCode: quotation.salesPersonCode, DocTotal: SIDE_FIELDS.DocTotal!.col as SQL<number | null>, DocCurrency: quotation.currency,
    DocumentStatus: SIDE_FIELDS.DocumentStatus!.col as SQL<string>,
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
      description: "Every quotation: Confire's drafts first (page 1 only), then SAP's Sales Quotations newest first, read live, each with `QuotationId` and `Step` (Confire's step key, null when Confire has no side of it yet). Fields are SAP's names (DocEntry, DocNum, CardCode, CardName, DocDate, DocTotal, DocumentStatus, SalesPersonCode…); a draft's DocumentStatus is `draft`, beside SAP's bost_Open and bost_Close. Plus `mine` (yes: the caller's sales employee). A filter on `Step`, `FromPortal` (yes/no), `outcome` (open, won, lost), `turn` (staff, client), `inStep`, `first` or `ours` lists only quotations Confire has a side of. A draft has no DocEntry; `Key` identifies every row (DocEntry, or a draft's QuotationId). Page on with `cursor`. When SAP does not answer, page 1 still lists the drafts and says so in `sapError`.",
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
      const sap = sapQuery(query);
      if (!sap) return input.cursor ? { rows: [], keys: KEYS } : { rows: drafts, keys: KEYS, total: drafts.length };
      try {
        const conn = await tenantConnector(context.tenantId);
        const schema = await viaB1(() => entitySchema(context.tenantId, conn.b1, "Quotations")).catch(badQuery);
        const page = await readRows(conn.b1, schema, "Quotations", { query: sap, cursor: input.cursor, count: input.count, pageSize: DEFAULT_PAGE },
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
      description: "One quotation as its form shows it, by Confire `id`: header (SAP's field names), lines (item, new item, or a configured block with its lines), step, the answers allowed now (`moves`), and `commandId` / `updatedAt` for the next write. A draft reads from Confire; a posted quotation live from SAP (read and edit it as a SAP Quotations record by its `docEntry`).",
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
    .input(z.object({ id: z.uuid(), modelId: z.uuid(), name: z.string().trim().max(200), batches: z.array(z.number().int().min(1)).max(20).optional() }))
    .handler(({ input, context }) =>
      addBlock(context.tenantId, input.id, staff(context.userId), { modelId: input.modelId, name: input.name, batches: input.batches })),

  removeBlock: blocksProcedure
    .input(z.object({ id: z.uuid(), configId: z.uuid() }))
    .handler(({ input, context }) => removeBlock(context.tenantId, input.id, staff(context.userId), input.configId)),

  duplicateBlock: blocksProcedure
    .input(z.object({ id: z.uuid(), configId: z.uuid() }))
    .handler(({ input, context }) => duplicateBlock(context.tenantId, input.id, staff(context.userId), input.configId)),

  remove: quotationsProcedure
    .input(IdZ)
    .handler(async ({ input, context }) => {
      await deleteDraft(context.tenantId, input.id, staff(context.userId));
      return { id: input.id };
    }),

  duplicate: quotationsProcedure
    .input(IdZ)
    // A configured block needs the Configurator (§5.9): without it the copy carries the plain lines only.
    .handler(({ input, context }) => duplicateQuotation(context.tenantId, input.id, staff(context.userId), { blocks: allows(context.license, "configurator") })),

  move: quotationsProcedure
    .meta(openapi({ summary: "Record a portal customer's answer", description: "A quotation a portal customer made: once quoted, record its answer — accepted or declined; while it is a draft the customer sent, decline it. Nothing else is moved by hand and nothing goes back to draft: SAP documents move the rest. `get` (or `moves` by DocEntry) lists the allowed `moves`." }))
    .input(z.object({ id: z.uuid(), to: z.string().min(1), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      const r = await move(context.tenantId, input.id, input.to, staff(context.userId), { note: input.note });
      return { step: r.to };
    }),

  post: quotationsProcedure
    .meta(openapi({ summary: "Post a draft quotation to SAP", description: "Creates the SAP Sales Quotation from the draft: its header, its plain lines, each configured block's lines. `commandId` is the one `get` answered (a retry with it never makes a second document). `notify` sends it to the customer from the workspace's mailbox." }))
    .input(z.object({ id: z.uuid(), commandId: z.string().min(1), notify: z.boolean().optional() }))
    .handler(({ input, context }) => postQuotation(context.tenantId, context.userId, input)),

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
      .handler(({ input, context }) => timelineEvents(context.tenantId, input.id, staff(context.userId))),

    comment: quotationsProcedure
      .input(z.object({ id: z.uuid(), note: z.string().trim().min(1).max(4000), internal: z.boolean().default(true) }))
      .handler(async ({ input, context }) => ({
        id: await addComment(context.tenantId, input.id, staff(context.userId), input.note, input.internal),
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
