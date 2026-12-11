import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, desc, eq } from "drizzle-orm";
import { canRead, db, request } from "@confire/db";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { compileQuery, ListPageZ, listPage, TOTAL } from "../platform/list-sql.ts";
import { addComment, answer, decline, staffVisible, type Actor } from "../lifecycle/lifecycle.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { requestDocuments, requestProgress, timelineEvents } from "./timeline.ts";
import { REQUEST_FIELDS, requestCols, withStepView } from "./fields.ts";
import { requestView } from "./view.ts";

// The customers' requests, staff side (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md):
// every one sent, through its whole lifecycle — one to post (SAP's create form filled from it, whose Save is
// `quotations.post` with its `requestId`) or decline, the customer's answer to record once quoted, where SAP has taken
// it, and its timeline. Staff never edit a request. Read on SAP's Quotations, as every quotations procedure.

const staff = (userId: string): Actor => ({ userId, side: "internal" });
const requestsProcedure = userProcedure.use(requireSap("read").adaptInput(() => "Quotations"));
const IdZ = z.object({ id: z.uuid() });

export const requestsRouter = {
  rows: requestsProcedure
    .meta(openapi({
      summary: "List the customers' requests",
      description: "Portal customers' requests for a quotation, every one sent, newest first: `Key` (the request's id), CardCode, CardName, SalesPersonCode, NumAtCard, DocDate, DocDueDate and `Status` (submitted, quoted, accepted, declined, ordered, in_production, delivered, invoiced, reclamation), plus `mine` (yes: the caller's sales employee). Post a submitted one with `quotations.post` and its `requestId`.",
    }))
    .input(ListPageZ)
    .handler(async ({ input, context }) => {
      const query = input.query.filter.some((c) => c.field === "mine")
        ? withMine(input.query, await salesPersonOf(context.tenantId, context.userId)) : input.query;
      const { where, orderBy } = compileQuery(REQUEST_FIELDS, query);
      const raw = await db.select({ ...requestCols, _total: TOTAL }).from(request)
        .where(and(eq(request.tenantId, context.tenantId), staffVisible, where))
        .orderBy(...orderBy, desc(request.updatedAt), request.id).limit(input.top).offset(input.skip ?? 0);
      const page = listPage(raw, input.top, input.skip);
      return { ...page, rows: page.rows.map(withStepView) };
    }),

  get: requestsProcedure
    .meta(openapi({
      summary: "Read a customer's request",
      description: "One request by `id`: header and lines (SAP's field names; a configured line tagged `U_CF_Config`), `status`, whether it may be declined now (`canDecline`), the answers staff may record (`answers`), and once quoted `docEntry`, the SAP quotation it was posted as (read it with b1_read). Post a submitted one with `quotations.post`, its `requestId` and the header's CardCode.",
    }))
    .input(IdZ)
    .handler(({ input, context }) => requestView(context.tenantId, staff(context.userId), input.id)),

  decline: requestsProcedure
    .meta(openapi({ summary: "Decline a customer's request", description: "A sent request staff will not quote: declined, the customer told. Final." }))
    .input(z.object({ id: z.uuid(), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      await decline(context.tenantId, input.id, staff(context.userId), input.note);
      return requestView(context.tenantId, staff(context.userId), input.id);
    }),

  answer: requestsProcedure
    .meta(openapi({ summary: "Record a customer's answer", description: "A quoted request: record the customer's answer, accepted or declined. Final either way; SAP documents move the rest." }))
    .input(z.object({ id: z.uuid(), to: z.enum(["accepted", "declined"]), note: z.string().trim().max(2000).optional() }))
    .handler(async ({ input, context }) => {
      await answer(context.tenantId, input.id, input.to, staff(context.userId), input.note);
      return requestView(context.tenantId, staff(context.userId), input.id);
    }),

  /** How far SAP has taken it (the walk), on the page's open: it refetches `get` when it moved. */
  progress: requestsProcedure.input(IdZ)
    .handler(({ input, context }) => requestProgress(context.tenantId, input.id, staff(context.userId))),

  /** Live SAP: the quotation it was posted as and what it became, only the sets the user may read. Apart from `get`,
   *  so a down agent costs these rows only. */
  documents: requestsProcedure.input(IdZ)
    .handler(async ({ input, context }) => {
      const [a, docs] = await Promise.all([context.sapAccess(), requestDocuments(context.tenantId, input.id, staff(context.userId))]);
      return { quotations: docs.quotations.map((q) => ({ ...q, chain: q.chain.filter((d) => canRead(a, d.entity)) })) };
    }),

  timeline: {
    list: requestsProcedure.input(IdZ)
      .handler(({ input, context }) => timelineEvents(context.tenantId, { requestId: input.id }, staff(context.userId))),
    comment: requestsProcedure
      .input(z.object({ id: z.uuid(), note: z.string().trim().min(1).max(4000), internal: z.boolean().default(true) }))
      .handler(async ({ input, context }) => ({
        id: await addComment(context.tenantId, { requestId: input.id }, staff(context.userId), input.note, input.internal),
      })),
  },
};
