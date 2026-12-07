import { ORPCError } from "@orpc/server";
import { and, eq, sql } from "drizzle-orm";
import { activity, company, db, deal, dealQuotation, member, person, quotation } from "@confire/db";
import { staffOf } from "../notifications/notifications.ts";
import { defaultPipeline, pipelineOf } from "./pipelines.ts";
import { createDraft } from "../quotations/drafts.ts";
import { t } from "../platform/i18n/index.ts";
import { staffVisible, type DbOrTx } from "../lifecycle/lifecycle.ts";
import type { DealQualification } from "@confire/db/crm";

// Deals (CRM spec 2026-11-23 §5.3): the only writer of `deal`, `deal_quotation` and the `move` activities. A
// deal moves to any step of its pipeline, forward or back — no turns, no fixed steps, and its step never follows
// its quotations. It reaches them through `deal_quotation`; their tables, lifecycle and pages are the app's and
// never written here (a new one is quotations/drafts.ts' createDraft, as quotations.create makes it).

export async function assertStaff(tenantId: string, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const [row] = await staffOf(tenantId, eq(member.userId, userId));
  if (!row) throw new ORPCError("BAD_REQUEST", { message: t("CRM_NOT_STAFF") });
}

/** The company and person a deal names, both this tenant's, the person the company's. */
async function assertParties(q: DbOrTx, tenantId: string, companyId: string, personId: string | null | undefined) {
  const [c] = await q.select({ id: company.id }).from(company).where(and(eq(company.id, companyId), eq(company.tenantId, tenantId))).limit(1);
  if (!c) throw new ORPCError("NOT_FOUND");
  if (!personId) return;
  const [p] = await q.select({ id: person.id }).from(person)
    .where(and(eq(person.id, personId), eq(person.tenantId, tenantId), eq(person.companyId, companyId))).limit(1);
  if (!p) throw new ORPCError("BAD_REQUEST", { message: t("CRM_PERSON_NOT_OF_COMPANY") });
}

export type DealInput = {
  name: string; companyId: string; personId?: string | null; pipelineId?: string | null;
  assigneeId?: string | null; value?: number | null;
};

/** A deal on its pipeline's first step (the default pipeline unless named). `q`: the desk's transaction. */
export async function createDeal(tenantId: string, userId: string, input: DealInput, q: DbOrTx = db): Promise<{ id: string }> {
  await assertParties(q, tenantId, input.companyId, input.personId);
  await assertStaff(tenantId, input.assigneeId);
  const p = input.pipelineId ? await pipelineOf(q, tenantId, input.pipelineId) : await defaultPipeline(q, tenantId);
  const [ins] = await q.insert(deal).values({
    tenantId, pipelineId: p.id, step: p.steps[0]!.key, name: input.name, companyId: input.companyId,
    personId: input.personId ?? null, assigneeId: input.assigneeId ?? userId,
    value: input.value == null ? null : String(input.value), createdBy: userId,
  }).returning({ id: deal.id });
  return { id: ins!.id };
}

export async function updateDeal(tenantId: string, id: string, patch: {
  name?: string; personId?: string | null; assigneeId?: string | null; value?: number | null;
  /** merged into the deal's: a key not named stays */
  qualification?: DealQualification;
}) {
  const [cur] = await db.select({ companyId: deal.companyId }).from(deal).where(and(eq(deal.id, id), eq(deal.tenantId, tenantId))).limit(1);
  if (!cur) throw new ORPCError("NOT_FOUND");
  if (patch.personId) await assertParties(db, tenantId, cur.companyId, patch.personId);
  await assertStaff(tenantId, patch.assigneeId);
  await db.update(deal).set({
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.personId !== undefined ? { personId: patch.personId } : {}),
    ...(patch.assigneeId !== undefined ? { assigneeId: patch.assigneeId } : {}),
    ...(patch.value !== undefined ? { value: patch.value == null ? null : String(patch.value) } : {}),
    ...(patch.qualification ? { qualification: sql`${deal.qualification} || ${JSON.stringify(patch.qualification)}::jsonb` } : {}),
    updatedAt: new Date(),
  }).where(eq(deal.id, id));
}

/** To any step of the deal's pipeline: the row locked, step + step_at and a `move` activity in one
 *  transaction. The same step again changes nothing. */
export async function moveDeal(tenantId: string, userId: string, id: string, to: string): Promise<{ moved: boolean }> {
  return db.transaction(async (tx) => {
    const [cur] = await tx.select().from(deal).where(and(eq(deal.id, id), eq(deal.tenantId, tenantId))).for("update");
    if (!cur) throw new ORPCError("NOT_FOUND");
    const p = await pipelineOf(tx, tenantId, cur.pipelineId);
    if (!p.steps.some((s) => s.key === to)) throw new ORPCError("BAD_REQUEST", { message: t("CRM_STEP_UNKNOWN") });
    if (cur.step === to) return { moved: false };
    const now = new Date();
    await tx.update(deal).set({ step: to, stepAt: now, updatedAt: now }).where(eq(deal.id, id));
    await tx.insert(activity).values({
      tenantId, companyId: cur.companyId, personId: cur.personId, dealId: id, kind: "move",
      payload: { from: cur.step, to }, userId, doneAt: now,
    });
    return { moved: true };
  });
}

export async function removeDeal(tenantId: string, id: string): Promise<void> {
  const gone = await db.delete(deal).where(and(eq(deal.id, id), eq(deal.tenantId, tenantId))).returning({ id: deal.id });
  if (!gone.length) throw new ORPCError("NOT_FOUND");
}

/** A quotation made for this deal. Only this tenant's, never a client's unsent draft (the staff rule,
 *  `staffVisible`); a quotation belongs to one deal at most. */
export async function linkQuotation(tenantId: string, dealId: string, quotationId: string): Promise<void> {
  const [d] = await db.select({ id: deal.id }).from(deal).where(and(eq(deal.id, dealId), eq(deal.tenantId, tenantId))).limit(1);
  if (!d) throw new ORPCError("NOT_FOUND");
  const [q] = await db.select({ id: quotation.id }).from(quotation)
    .where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId), staffVisible)).limit(1);
  if (!q) throw new ORPCError("NOT_FOUND");
  const [linked] = await db.insert(dealQuotation).values({ tenantId, dealId, quotationId })
    .onConflictDoNothing().returning({ dealId: dealQuotation.dealId });
  if (linked) return;
  const [other] = await db.select({ dealId: dealQuotation.dealId }).from(dealQuotation)
    .where(eq(dealQuotation.quotationId, quotationId)).limit(1);
  if (other && other.dealId !== dealId) throw new ORPCError("CONFLICT", { message: t("CRM_QUOTATION_LINKED") });
}

export async function unlinkQuotation(tenantId: string, dealId: string, quotationId: string): Promise<void> {
  await db.delete(dealQuotation).where(and(
    eq(dealQuotation.tenantId, tenantId), eq(dealQuotation.dealId, dealId), eq(dealQuotation.quotationId, quotationId)));
}

/** New quotation on a deal's page: a staff draft (createDraft: the caller's sales employee, the deal company's
 *  CardCode once it is a SAP business partner, named as the CRM knows it when SAP does not answer), linked in the
 *  same request. */
export async function newDealQuotation(tenantId: string, userId: string, dealId: string) {
  const [d] = await db.select({ cardCode: company.cardCode, cardName: company.name }).from(deal)
    .innerJoin(company, eq(company.id, deal.companyId))
    .where(and(eq(deal.id, dealId), eq(deal.tenantId, tenantId))).limit(1);
  if (!d) throw new ORPCError("NOT_FOUND");
  const { id } = await createDraft(tenantId, { userId, side: "internal" }, d.cardCode ? { cardCode: d.cardCode, cardName: d.cardName } : {});
  await linkQuotation(tenantId, dealId, id);
  return { id };
}
