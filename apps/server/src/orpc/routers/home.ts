import { openapi } from "@orpc/openapi";
import { and, count, eq, sql } from "drizzle-orm";
import { canRead, db, configMasterdata, configModel, configuration, invitation } from "@confire/db";
import { userProcedure } from "../base.ts";
import { openInvitation, portalInvitationOf } from "../../portal/members.ts";
import { viaB1 } from "../../b1.ts";
import { openCounts } from "../../open-counts.ts";
import { header } from "../../sap-cache.ts";
import { stepFields, tenantPipelines } from "../../pipeline-sql.ts";

// The workspace home: the caller's own figures (its Quick actions), and one to-do count per tile.
// Postgres only — a home page that waited on the agent would be down whenever the agent is.
// Each count is what its tile's list shows under the filter the tile links with.

const n = (cond: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${cond})::int`;

export const homeRouter = {
  overview: userProcedure
    .meta(openapi({
      summary: "The caller's month at a glance",
      description: "The caller's own figures: their drafts (their configurations on their pipeline's first step), the requests they hold whose move is staff's, what they quoted this month (count and value), plus the workspace's drafts and the client requests nobody holds yet. Postgres only, so it answers with SAP offline.",
    }))
    .handler(async ({ context: { tenantId, userId } }) => {
    const pipelines = await tenantPipelines(tenantId);
    // The pure rules, per (pipeline, step), as the lists filter them (`first`, `ours`): the tiles link there.
    const { first: { col: first }, ours: { col: staffMove } } = stepFields(pipelines);
    const internal = sql`${configuration.portalCardCode} is null`;
    const request = sql`${configuration.portalCardCode} is not null and not ${configuration.clientPrivate}`;
    const mine = sql`${configuration.createdBy} = ${userId}`;
    // Mine = an internal configuration I started, or a client's request I hold.
    const myQuote = sql`((${internal} and ${mine}) or ${configuration.assigneeId} = ${userId})`;
    // ponytail: the month is the database's (UTC), not the user's; a user's time zone if it ever matters.
    const thisMonth = sql`${configuration.quotedAt} >= date_trunc('month', now())`;

    const [[p], [models], [md], [inv]] = await Promise.all([
      db.select({
        myDrafts: n(sql`${internal} and ${mine} and ${first} = 'yes'`),
        myInReview: n(sql`${request} and ${configuration.assigneeId} = ${userId} and ${staffMove} = 'yes'`),
        myQuoted: n(sql`${myQuote} and ${thisMonth}`),
        myQuotedValue: sql<number>`coalesce(sum(${configuration.quotedValue}) filter (where ${myQuote} and ${thisMonth}), 0)::float8`,
        drafts: n(sql`${internal} and ${first} = 'yes'`),
        newRequests: n(sql`${request} and ${configuration.assigneeId} is null and ${staffMove} = 'yes'`),
      }).from(configuration).where(eq(configuration.tenantId, tenantId)),
      db.select({ n: count() }).from(configModel).where(eq(configModel.tenantId, tenantId)),
      db.select({ syncErrors: count(header(tenantId, "masterdata", sql`${configMasterdata.id}::text`).error) }).from(configMasterdata)
        .where(eq(configMasterdata.tenantId, tenantId)),
      db.select({ n: count() }).from(invitation).where(and(portalInvitationOf(tenantId), openInvitation())),
    ]);
    return { ...p!, models: models!.n, syncErrors: md!.syncErrors, openInvitations: inv!.n };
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
