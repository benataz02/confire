import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { canQuote, db, configuration, project, type ProjectCustomer } from "@confire/db";
import { pickedSql, staffVisible } from "./lifecycle.ts";
import { stepsAt, stepViewOf, tenantPipelines } from "./pipeline-sql.ts";
import { t } from "./i18n/index.ts";

// Project folders (spec 2026-11-23 §5.1, §5.6): the ONLY writer of `project` and of
// configuration.project_id. A folder has no step, no events and no history — a name, an optional
// customer, the configurations filed in it. Staff only; a client's private draft is never filed.

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The folder, this tenant's, may take configurations of these customers: one with a customer refuses
 *  another's (a configuration without a customer is nobody else's). */
export async function assertFilable(q: DbOrTx, tenantId: string, projectId: string, cardCodes: (string | null)[]) {
  const [p] = await q.select({ cardCode: project.cardCode }).from(project)
    .where(and(eq(project.id, projectId), eq(project.tenantId, tenantId))).limit(1)
    // the lock updateProject takes too: a customer set on the folder meanwhile is seen, not raced
    .for("update");
  if (!p) throw new ORPCError("NOT_FOUND");
  if (p.cardCode && cardCodes.some((c) => c !== null && c !== p.cardCode))
    throw new ORPCError("BAD_REQUEST", { message: t("PROJECT_OTHER_CUSTOMER") });
}

/** The configurations staff may file, all of them or NOT_FOUND, with their customers. */
async function filable(q: DbOrTx, tenantId: string, ids: string[]) {
  const rows = await q.select({ id: configuration.id, customer: configuration.customer }).from(configuration)
    .where(and(inArray(configuration.id, ids), eq(configuration.tenantId, tenantId), staffVisible));
  if (rows.length !== new Set(ids).size) throw new ORPCError("NOT_FOUND");
  return rows;
}

/** File configurations into a folder: all of them, or none. */
async function file(tx: DbOrTx, tenantId: string, projectId: string, ids: string[]) {
  if (!ids.length) return;
  const rows = await filable(tx, tenantId, ids);
  await assertFilable(tx, tenantId, projectId, rows.map((r) => r.customer?.cardCode ?? null));
  await tx.update(configuration).set({ projectId }).where(inArray(configuration.id, ids));
  await tx.update(project).set({ updatedAt: new Date() }).where(eq(project.id, projectId));
}

export async function createProject(tenantId: string, userId: string, input: { name: string; customer?: ProjectCustomer | null; configIds?: string[] }) {
  return db.transaction(async (tx) => {
    const [p] = await tx.insert(project).values({
      tenantId, name: input.name, cardCode: input.customer?.cardCode ?? null, cardName: input.customer?.cardName ?? null, createdBy: userId,
    }).returning({ id: project.id });
    await file(tx, tenantId, p!.id, input.configIds ?? []);
    return { id: p!.id };
  });
}

/** Rename, or set or clear the customer — refused while the folder holds another customer's configuration. */
export async function updateProject(tenantId: string, input: { id: string; name?: string; customer?: ProjectCustomer | null }) {
  await db.transaction(async (tx) => {
    const [p] = await tx.select({ id: project.id }).from(project).where(and(eq(project.id, input.id), eq(project.tenantId, tenantId))).for("update");
    if (!p) throw new ORPCError("NOT_FOUND");
    if (input.customer) {
      const held = await tx.select({ customer: configuration.customer }).from(configuration).where(eq(configuration.projectId, p.id));
      if (held.some((c) => c.customer?.cardCode && c.customer.cardCode !== input.customer!.cardCode))
        throw new ORPCError("BAD_REQUEST", { message: t("PROJECT_HOLDS_OTHER_CUSTOMER") });
    }
    await tx.update(project).set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.customer !== undefined ? { cardCode: input.customer?.cardCode ?? null, cardName: input.customer?.cardName ?? null } : {}),
      updatedAt: new Date(),
    }).where(eq(project.id, p.id));
  });
}

/** The folder only: its configurations stay, unfiled (the foreign key's on delete set null). */
export async function removeProject(tenantId: string, id: string) {
  const gone = await db.delete(project).where(and(eq(project.id, id), eq(project.tenantId, tenantId))).returning({ id: project.id });
  if (!gone.length) throw new ORPCError("NOT_FOUND");
}

export const addToProject = (tenantId: string, id: string, configIds: string[]) =>
  db.transaction((tx) => file(tx, tenantId, id, configIds));

export async function unfile(tenantId: string, configIds: string[]) {
  await filable(db, tenantId, configIds);
  await db.update(configuration).set({ projectId: null }).where(inArray(configuration.id, configIds));
}

/** A project and its configurations, as its page shows them. */
export async function projectPage(tenantId: string, id: string) {
  const [p] = await db.select().from(project).where(and(eq(project.id, id), eq(project.tenantId, tenantId))).limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  const rows = await db.select({
    id: configuration.id, name: configuration.name, pipelineId: configuration.pipelineId, step: configuration.step,
    stepAt: configuration.stepAt, portalCardCode: configuration.portalCardCode, customer: configuration.customer,
    value: sql<number | null>`${configuration.quotedValue}::float8`, b1DocEntry: configuration.b1DocEntry, updatedAt: configuration.updatedAt,
    picked: pickedSql,
  }).from(configuration).where(and(eq(configuration.projectId, id), staffVisible)).orderBy(configuration.name, desc(configuration.updatedAt));
  const pipelines = await tenantPipelines(tenantId);
  return {
    project: { id: p.id, name: p.name, cardCode: p.cardCode, cardName: p.cardName, createdBy: p.createdBy, updatedAt: p.updatedAt },
    // Copy to → Quotation's facts per row, as the configurations list has them (copyToQuoteBlock).
    configurations: rows.map(({ portalCardCode, ...r }) => ({
      ...r, portal: portalCardCode !== null, stepView: stepViewOf(pipelines, { ...r, portal: portalCardCode !== null }),
      cardCode: r.customer?.cardCode ?? null, docEntry: r.b1DocEntry,
      quotable: portalCardCode === null
        && canQuote(stepsAt(pipelines, r.pipelineId, r.step), { step: r.step, portal: false, clientPrivate: false, entered: null }),
    })),
  };
}
