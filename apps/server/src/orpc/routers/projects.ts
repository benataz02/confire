import { z } from "zod";
import { openapi } from "@orpc/openapi";
import { and, eq, sql } from "drizzle-orm";
import { db, configuration, project } from "@confire/db";
import { userProcedure } from "../base.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../../list-sql.ts";
import { addToProject, createProject, projectPage, removeProject, unfile, updateProject } from "../../projects.ts";

// Projects (pipelines spec §5.6, §5.7): folders of configurations. Staff, any member.

const Customer = z.object({ cardCode: z.string().min(1), cardName: z.string() });
const IdsZ = z.array(z.uuid()).min(1).max(100);
// The column written out: drizzle renders a lone column unqualified, which the subquery would read as c.id.
const COUNT = sql<number>`(select count(*)::int from ${configuration} c where c.project_id = "project"."id" and not c.client_private)`;

const fieldsFor = (userId: string): SqlFields => ({
  name: { col: project.name, kind: "string" },
  cardName: { col: project.cardName, kind: "string" },
  cardCode: { col: project.cardCode, kind: "string" },
  count: { col: COUNT, kind: "number" },
  mine: { col: sql<string>`case when ${project.createdBy} = ${userId} then 'yes' else 'no' end`, kind: "enum" },
  updatedAt: { col: project.updatedAt, kind: "date" },
});

export const projectsRouter = {
  rows: userProcedure
    .meta(openapi({ summary: "List the projects", description: "One page of the workspace's projects — folders of configurations. Fields: name, cardName and cardCode (its customer, when it has one), count (its configurations), mine (yes when the caller made it), updatedAt." }))
    .input(ListPageZ).handler(async ({ input, context }) => {
      const { where, orderBy } = compileQuery(fieldsFor(context.userId), input.query);
      const raw = await db.select({
        id: project.id, name: project.name, cardCode: project.cardCode, cardName: project.cardName, count: COUNT,
        updatedAt: project.updatedAt, _total: TOTAL,
      }).from(project).where(and(eq(project.tenantId, context.tenantId), where))
        .orderBy(...orderBy, sql`${project.updatedAt} desc`, project.id).limit(input.top).offset(input.skip ?? 0);
      return listPage(raw, input.top, input.skip);
    }),
  get: userProcedure.input(z.object({ id: z.uuid() })).handler(({ input, context }) => projectPage(context.tenantId, input.id)),
  create: userProcedure
    .input(z.object({ name: z.string().trim().min(1).max(200), customer: Customer.nullable().optional(), configIds: IdsZ.optional() }))
    .handler(({ input, context }) => createProject(context.tenantId, context.userId, input)),
  update: userProcedure
    .input(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200).optional(), customer: Customer.nullable().optional() }))
    .handler(async ({ input, context }) => { await updateProject(context.tenantId, input); return { ok: true }; }),
  remove: userProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    await removeProject(context.tenantId, input.id);
    return { ok: true };
  }),
  add: userProcedure.input(z.object({ id: z.uuid(), configIds: IdsZ })).handler(async ({ input, context }) => {
    await addToProject(context.tenantId, input.id, input.configIds);
    return { ok: true };
  }),
  unfile: userProcedure.input(z.object({ configIds: IdsZ })).handler(async ({ input, context }) => {
    await unfile(context.tenantId, input.configIds);
    return { ok: true };
  }),
};
