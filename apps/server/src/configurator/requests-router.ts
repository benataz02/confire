import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { canRead, db, configModel, configuration, portalCompany, user } from "@confire/db";
import { configuratorProcedure, requestsProcedure } from "../orpc/base.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { staffOf } from "../notifications/notifications.ts";
import { addComment, assign, beasOf, staffVisible } from "../lifecycle/lifecycle.ts";
import { stepFields, stepViewOf } from "../lifecycle/lifecycle-sql.ts";
import { projectDocuments, timelineEvents } from "../quotations/timeline.ts";

// Portal → Requests (spec §10, §11): the clients' requests from their first submit on. Staff move them
// with configs.move (accept, send back, decline are moves, lifecycle spec 2026-11-29); quote stays
// configs.createQuote (create-or-modify, §7.3). Any member: the rules are the lifecycle's, not a role's.

const VALUE = sql<number | null>`${configuration.quotedValue}::float8`;

/** The list's columns. `mine` is per caller, so the fields are too. */
const fieldsFor = (userId: string, steps: ReturnType<typeof stepFields>): SqlFields => ({
  name: { col: configuration.name, kind: "string" },
  cardName: { col: portalCompany.cardName, kind: "string" },
  cardCode: { col: portalCompany.cardCode, kind: "string" },
  modelName: { col: configModel.name, kind: "string" },
  ...steps,
  assignee: { col: user.name, kind: "string" },
  mine: { col: sql<string>`case when ${configuration.assigneeId} = ${userId} then 'yes' else 'no' end`, kind: "enum" },
  held: { col: sql<string>`case when ${configuration.assigneeId} is null then 'no' else 'yes' end`, kind: "enum" },
  value: { col: VALUE, kind: "number" },
  updatedAt: { col: configuration.updatedAt, kind: "date" },
});

export const requestsRouter = {
  rows: requestsProcedure
    .meta(openapi({
      summary: "List the clients' requests",
      description: "One page of the portal requests: clients' configurations from their first submit on. Fields: name, cardName and cardCode (the client company), modelName, step (the step's key: draft, submitted, in_review, quoted, accepted, ordered, in_production, delivered, invoiced, reclamation, declined), outcome (open, won, lost), turn (staff, client), inStep (days in the step), first (yes on its first step, the draft), ours (yes when it is staff's move on a custom step), assignee, mine (yes when the caller holds it), held (yes when someone holds it), value (the quoted value), updatedAt. Filter with `query.filter` (eq, in, contains…), search with `query.search`; newest first. Answers `rows`, `total`, `nextSkip` and `beas` (whether the Beas steps are active: the board's columns).",
    }))
    .input(ListPageZ).handler(async ({ input, context }) => {
    const steps = stepFields();
    const { where, orderBy } = compileQuery(fieldsFor(context.userId, steps), input.query);
    const raw = await db
      .select({
        id: configuration.id, name: configuration.name, step: configuration.step,
        stepAt: configuration.stepAt, inStep: steps.inStep.col,
        cardCode: portalCompany.cardCode, cardName: portalCompany.cardName, modelName: configModel.name,
        assignee: user.name, value: VALUE, updatedAt: configuration.updatedAt, _total: TOTAL,
      })
      .from(configuration)
      .innerJoin(portalCompany, and(eq(portalCompany.tenantId, configuration.tenantId), eq(portalCompany.cardCode, configuration.portalCardCode)))
      .innerJoin(configModel, eq(configModel.id, configuration.modelId))
      .leftJoin(user, eq(user.id, configuration.assigneeId))
      // A client's own draft is private (rule 5): a request shows from its first submit, or once staff sent it back.
      .where(and(eq(configuration.tenantId, context.tenantId), isNotNull(configuration.portalCardCode), staffVisible, where))
      .orderBy(...orderBy, sql`${configuration.updatedAt} desc`, configuration.id)
      .limit(input.top)
      .offset(input.skip ?? 0);
    const page = listPage(raw, input.top, input.skip);
    return { ...page, beas: await beasOf(db, context.tenantId), rows: page.rows.map((r) => ({ ...r, portal: true, stepView: stepViewOf({ step: r.step, portal: true }) })) };
  }),

  /** Reassign (notifications spec §6): any staff member may hand a request to any other. */
  assign: requestsProcedure
    .input(z.object({ configId: z.uuid(), userId: z.string().min(1) }))
    .handler(({ input, context }) =>
      assign(context.tenantId, input.configId, { userId: context.userId, side: "internal" }, input.userId)),

  /** Who a request can be assigned to: the workspace's staff, for the Reassign picker. */
  assignable: requestsProcedure.handler(({ context }) => staffOf(context.tenantId)),
};

/** The project timeline, staff side (spec §8): every event, internal notes included. */
export const timelineRouter = {
  list: configuratorProcedure
    .meta(openapi({
      summary: "A configuration's history",
      description: "Every event on a configuration or request, oldest first: created, moved (to which step, from which, by staff, the client or a SAP document), revised, comments, files, reassignments, sent documents, with who did it and when. Internal notes included (staff only).",
    }))
    .input(z.object({ configId: z.uuid().describe("The configuration's id") })).handler(({ input, context }) =>
    timelineEvents(context.tenantId, input.configId, { userId: context.userId, side: "internal" })),

  /** Live SAP: the quotations and what they became. Separate from `list` so a down agent costs
   *  these rows only. */
  documents: configuratorProcedure.input(z.object({ configId: z.uuid() })).handler(async ({ input, context }) => {
    const a = await context.sapAccess();
    const docs = await projectDocuments(context.tenantId, input.configId, { userId: context.userId, side: "internal" });
    // A live SAP read like entities.*: only the sets the user may read (the portal's fence is CardCode).
    if (!canRead(a, "Quotations")) return { quotations: [] };
    return { quotations: docs.quotations.map((q) => ({ ...q, chain: q.chain.filter((d) => canRead(a, d.entity)) })) };
  }),

  comment: configuratorProcedure
    .input(z.object({ configId: z.uuid(), note: z.string().trim().min(1).max(4000), internalOnly: z.boolean().default(false) }))
    .handler(async ({ input, context }) => ({
      id: await addComment(context.tenantId, input.configId, { userId: context.userId, side: "internal" }, input.note, input.internalOnly),
    })),
};
