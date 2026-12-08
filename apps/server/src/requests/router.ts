import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, desc, eq } from "drizzle-orm";
import { db, request } from "@confire/db";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { compileQuery, ListPageZ, listPage, TOTAL } from "../platform/list-sql.ts";
import { addComment, decline, staffVisible, type Actor } from "../lifecycle/lifecycle.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { timelineEvents } from "../quotations/timeline.ts";
import { REQUEST_FIELDS, requestCols, withStepView } from "./fields.ts";
import { requestView } from "./view.ts";

// The customers' requests, staff side (spec 2026-12-08-requests-design.md): the list of those sent (and declined),
// one to post — SAP's create form filled from it, whose Save is `quotations.post` with its `requestId` — or decline,
// and its timeline. Staff never edit a request. Read on SAP's Quotations, as every quotations procedure.

const staff = (userId: string): Actor => ({ userId, side: "internal" });
const requestsProcedure = userProcedure.use(requireSap("read").adaptInput(() => "Quotations"));
const IdZ = z.object({ id: z.uuid() });

export const requestsRouter = {
  rows: requestsProcedure
    .meta(openapi({
      summary: "List the customers' requests",
      description: "Portal customers' requests for a quotation, sent or declined, newest first: `Key` (the request's id), CardCode, CardName, SalesPersonCode, NumAtCard, DocDate, DocDueDate and `Status` (submitted, declined), plus `mine` (yes: the caller's sales employee). Post one with `quotations.post` and its `requestId`.",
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
      description: "One request by `id`: header and lines (SAP's field names; a configured line tagged `U_CF_Config`), `status`, and whether it may be declined now (`canDecline`). Post it with `quotations.post`, its `requestId` and the header's CardCode.",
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
