import { openapi } from "@orpc/openapi";
import { and, count, eq, sql } from "drizzle-orm";
import { canRead, db, configMasterdata, configModel, invitation, quotation, request } from "@confire/db";
import { userProcedure } from "../orpc/base.ts";
import { openInvitation, portalInvitationOf } from "../portal/members.ts";
import { tenantCompany, viaB1 } from "../sap/b1.ts";
import { openCounts } from "./open-counts.ts";
import { header } from "../sap/sap-cache.ts";
import { listedIn } from "../lifecycle/lifecycle-sql.ts";
import { salesPersonOf } from "../views/ui-views.ts";

// The workspace home: the caller's own figures (its Quick actions), and one to-do count per tile.
// Postgres only — a home page that waited on the agent would be down whenever the agent is.
// Each count is what its tile's list shows under the filter the tile links with.

const n = (cond: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${cond})::int`;

export const homeRouter = {
  overview: userProcedure
    .meta(openapi({
      summary: "The caller's month at a glance",
      description: "The caller's own quotations (their sales employee's): quoted and awaiting the customer, accepted (to copy to an order), and what they quoted this month (count and value); plus the customers' requests waiting to be quoted (`requests`, and `myRequests` for the caller's sales employee). Postgres only, so it answers with SAP offline.",
    }))
    .handler(async ({ context: { tenantId, userId, license, sapAccess } }) => {
    const [sp, company, access] = await Promise.all([salesPersonOf(tenantId, userId), tenantCompany(tenantId), sapAccess()]);
    // Mine = the quotation's sales employee is the caller's own (§5.5); none picked, nothing is mine.
    const mine = sp === undefined ? sql`false` : sql`${quotation.salesPersonCode} = ${sp}`;
    const step = (s: string) => sql`${quotation.step} = ${s}`;
    // ponytail: the month is the database's (UTC), not the user's; a user's time zone if it ever matters.
    const thisMonth = sql`${quotation.quotedAt} >= date_trunc('month', now())`;

    const myRequest = sp === undefined ? sql`false` : sql`${request.salesPersonCode} = ${sp}`;
    const [[q], [r], [models], [md], [inv]] = await Promise.all([
      db.select({
        awaitingCustomer: n(sql`${step("quoted")} and ${mine}`),
        accepted: n(sql`${step("accepted")} and ${mine}`),
        myQuoted: n(sql`${mine} and ${thisMonth}`),
        myQuotedValue: sql<number>`coalesce(sum(${quotation.docTotal}) filter (where ${mine} and ${thisMonth}), 0)::float8`,
      }).from(quotation).where(and(eq(quotation.tenantId, tenantId), listedIn(company))),
      // The customers' requests waiting to be quoted.
      db.select({ requests: count(), myRequests: n(myRequest) }).from(request)
        .where(and(eq(request.tenantId, tenantId), eq(request.status, "submitted"))),
      db.select({ n: count() }).from(configModel).where(eq(configModel.tenantId, tenantId)),
      db.select({ syncErrors: count(header(tenantId, "masterdata", sql`${configMasterdata.id}::text`).error) }).from(configMasterdata)
        .where(eq(configMasterdata.tenantId, tenantId)),
      db.select({ n: count() }).from(invitation).where(and(portalInvitationOf(tenantId), openInvitation())),
    ]);
    // Quotations mirror SAP's: the caller's Read on them is the fence (sap-access.ts). The figures of an add-on the
    // workspace lacks read zero (the shape stays).
    return {
      ...(canRead(access, "Quotations") ? q! : { awaitingCustomer: 0, accepted: 0, myQuoted: 0, myQuotedValue: 0 }),
      ...(license.portal && canRead(access, "Quotations") ? r! : { requests: 0, myRequests: 0 }),
      models: license.configurator ? models!.n : 0, syncErrors: md!.syncErrors, openInvitations: license.portal ? inv!.n : 0,
    };
  }),

  /** The SAP document tiles' open counts, by entity set: the one home read that goes to SAP, kept apart
   *  so the figures above never wait on it. One SQL query, shared by the workspace (open-counts.ts);
   *  each caller gets only the counts of the sets it may read. */
  openCounts: userProcedure.handler(async ({ context }) => {
    const access = await context.sapAccess();
    const counts = await viaB1(() => openCounts(context.tenantId));
    return Object.fromEntries(Object.entries(counts).filter(([set]) => canRead(access, set)));
  }),
};
