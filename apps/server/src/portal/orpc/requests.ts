import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, configModel, configuration, request, quotationEvent, RequestLineZ, PortalHeaderZ, type FrozenInputs } from "@confire/db";
import { portalBuyerProcedure, portalMemberProcedure } from "./base.ts";
import { orderedBefore } from "../ordered-before.ts";
import { toPortalPrices } from "../projection.ts";
import { bad, createRequest, deleteRequest, hasReference, patchRequest } from "../../requests/requests.ts";
import { requestView } from "../../requests/view.ts";
import { REQUEST_FIELDS, requestCols, withStepView } from "../../requests/fields.ts";
import { requestDocuments, requestProgress, timelineEvents } from "../../requests/timeline.ts";
import { addComment, answer, fencedRequest, submit, withdraw } from "../../lifecycle/lifecycle.ts";
import { actorOf, type Seat } from "../proof.ts";
import { batchesOf } from "../../configurator/config-project.ts";
import { compileQuery, ListPageZ, listPage, TOTAL } from "../../platform/list-sql.ts";
import { t } from "../../platform/i18n/index.ts";

// The customer's requests (spec 2026-12-08-requests-design.md; configure-lines spec §5.8; no-quotation-table spec
// §4.4): its company's, through their whole lifecycle, fenced by the CardCode its creation locked — the session's
// company, never an input (portal/orpc/base.ts). Their SAP part (the quotation, its chain) only while SAP's live
// CardCode is the company's too (requests/timeline.ts). Reads are any
// seat's, writes a buyer's or owner's; configured lines need the Configurator besides the Portal. The rules are the
// staff side's own modules — requests/ (the writer, the view), lifecycle/ (submit, withdraw) — this file fences and
// shapes.

const IdZ = z.object({ id: z.uuid() });
const yesNo = (c: ReturnType<typeof sql>) => sql<string>`case when ${c} then 'yes' else 'no' end`;

/** What the customer last sent (its latest `submitted` event's payload), or null. */
export async function lastSubmitted(requestId: string): Promise<FrozenInputs | null> {
  const [e] = await db.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.requestId, requestId), eq(quotationEvent.kind, "submitted")))
    .orderBy(desc(quotationEvent.at)).limit(1);
  return (e?.payload as FrozenInputs | null | undefined) ?? null;
}

/**
 * The customer sends its draft (configure-lines spec §5.8), checked here, at the trust boundary, on the
 * request it read (`expectUpdatedAt`; lifecycle.ts' submit re-checks it under the lock): at least one line; every
 * item one its own company ordered before (one live read), or a published model's quote item on a configured line;
 * every configuration calculated. A refusal names what to fix. The submit freezes each indicative configuration's
 * figures — what the customer saw.
 */
async function submitRequest(c: Seat, id: string, expectUpdatedAt: Date) {
  const actor = actorOf(c);
  const [found] = await db.select().from(request).where(and(eq(request.id, id), eq(request.tenantId, c.tenantId))).limit(1);
  const row = fencedRequest(found, actor);
  if (row.updatedAt.getTime() !== expectUpdatedAt.getTime()) throw new ORPCError("CONFLICT", { message: t("REQUEST_STALE") });
  const lines = row.lines;
  if (!hasReference(row.header)) throw bad("REQUEST_NO_REFERENCE");
  if (!lines.length) throw bad("QUOTE_EMPTY");
  const configs = await db.select({
    id: configuration.id, name: configuration.name, candidates: configuration.candidates, batches: configuration.batches,
    tables: configuration.tables, calculatedAt: configuration.calculatedAt, portalPricing: configModel.portalPricing,
  }).from(configuration).innerJoin(configModel, eq(configModel.id, configuration.modelId))
    .where(and(eq(configuration.requestId, id), eq(configuration.tenantId, c.tenantId)));
  // patchRequest keeps every tag on its configuration's quote item; a model unpublished since still quotes.
  const byId = new Map(configs.map((x) => [x.id, x]));
  const plain = [...new Set(lines.flatMap((l) => (l.U_CF_Config && byId.has(l.U_CF_Config) ? [] : [l.ItemCode])))];
  if (plain.length) {
    const known = new Set((await orderedBefore(c.tenantId, c.cardCode)).map((i) => i.ItemCode));
    const unknown = plain.filter((code) => !known.has(code));
    if (unknown.length) throw bad("QUOTE_ITEM_NOT_ORDERED", unknown.join(", "));
  }
  const open = configs.filter((b) => b.calculatedAt === null || !b.candidates.length);
  if (open.length) throw bad("QUOTE_CONFIG_NOT_CALCULATED", open.map((b) => b.name.trim() || "—").join(", "));
  const prices = Object.fromEntries(configs.filter((b) => b.portalPricing === "indicative")
    .map((b) => [b.id, toPortalPrices(b.candidates, batchesOf(b))]));
  const { NumAtCard, Comments } = row.header;
  await submit(c.tenantId, id, actor, { expectUpdatedAt, prices, header: { NumAtCard, Comments } });
  return requestView(c.tenantId, actor, id);
}

export const requestsRouter = {
  /** The company's requests, newest first, every status: its drafts, those it sent, and where each stands since.
   *  `mine`: made by the caller. */
  rows: portalMemberProcedure.input(ListPageZ).handler(async ({ input, context }) => {
    const fields = { ...REQUEST_FIELDS, mine: { col: yesNo(sql`${request.createdBy} = ${context.user.id}`), kind: "enum" as const } };
    const { where, orderBy } = compileQuery(fields, input.query);
    const raw = await db.select({ ...requestCols, _total: TOTAL }).from(request)
      .where(and(eq(request.tenantId, context.tenantId), eq(request.cardCode, context.cardCode), where))
      .orderBy(...orderBy, desc(request.updatedAt), request.id).limit(input.top).offset(input.skip ?? 0);
    const page = listPage(raw, input.top, input.skip);
    return { ...page, rows: page.rows.map(withStepView) };
  }),

  get: portalMemberProcedure.input(IdZ).handler(({ input, context }) => requestView(context.tenantId, actorOf(context), input.id)),

  /** A new draft request of the company, on the create form's Save: the customer's reference, comments and lines;
   *  the rest of its header is the server's (createRequest). */
  create: portalBuyerProcedure
    .input(z.object({ header: PortalHeaderZ.strict(), lines: z.array(RequestLineZ).max(500) }))
    .handler(({ input, context }) => createRequest(context.tenantId, actorOf(context), input)),

  /** The customer's reference and comments, and the lines (SAP DocumentLines with the portal's fields; a configured
   *  line tagged with one of the request's configurations or the seat's drafts, which this links). */
  patch: portalBuyerProcedure
    .input(z.object({
      id: z.uuid(), header: PortalHeaderZ.strict().optional(), lines: z.array(RequestLineZ).max(500).optional(),
      expectUpdatedAt: z.coerce.date(),
    }))
    .handler(({ input, context }) => patchRequest(context.tenantId, input.id, actorOf(context), input)),

  /** A draft only: once sent, it is the supplier's record too. */
  remove: portalBuyerProcedure.input(IdZ).handler(async ({ input, context }) => {
    await deleteRequest(context.tenantId, input.id, actorOf(context));
    return { id: input.id };
  }),

  submit: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), expectUpdatedAt: z.coerce.date() }))
    .handler(({ input, context }) => submitRequest(context, input.id, input.expectUpdatedAt)),

  /** The customer's undo of a submit, while nothing has happened since. */
  withdraw: portalBuyerProcedure.input(IdZ).handler(async ({ input, context }) => {
    await withdraw(context.tenantId, input.id, actorOf(context));
    return requestView(context.tenantId, actorOf(context), input.id);
  }),

  /** Accept or decline the quotation the request was posted as: final either way. Nothing is written to SAP: staff
   *  copy an accepted one to an order. */
  answer: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), to: z.enum(["accepted", "declined"]), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      await answer(context.tenantId, input.id, input.to, actorOf(context), input.note);
      return requestView(context.tenantId, actorOf(context), input.id);
    }),

  /** How far SAP has taken it (the walk), on the page's open: it refetches `get` when it moved. */
  progress: portalMemberProcedure.input(IdZ)
    .handler(({ input, context }) => requestProgress(context.tenantId, input.id, actorOf(context))),

  /** Live SAP, apart from `get`, so a down agent costs these rows only: the quotation it was posted as and its
   *  documents of the company's CardCode — NOT_FOUND once SAP names another customer on it. */
  documents: portalMemberProcedure.input(IdZ)
    .handler(({ input, context }) => requestDocuments(context.tenantId, input.id, actorOf(context))),

  /** The timeline, customer side: external events only (timelineEvents' SQL is the fence). Every seat may comment,
   *  viewers included; a customer's comment is always external. */
  timeline: {
    list: portalMemberProcedure.input(IdZ)
      .handler(({ input, context }) => timelineEvents(context.tenantId, { requestId: input.id }, actorOf(context))),
    comment: portalMemberProcedure.input(IdZ.extend({ note: z.string().trim().min(1).max(4000) }))
      .handler(async ({ input, context }) => ({
        id: await addComment(context.tenantId, { requestId: input.id }, actorOf(context), input.note, false),
      })),
  },
};

/** What the company may quote as an existing item (ordered-before.ts): its own orders' items, read live. */
export const orderedBeforeProcedure = portalMemberProcedure.handler(({ context }) => orderedBefore(context.tenantId, context.cardCode));
