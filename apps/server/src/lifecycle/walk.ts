import { and, eq, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { ORPCError } from "@orpc/server";
import { db, fixedTarget, lifecycleOf, quotation } from "@confire/db";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { dueOf, furthestOf, quotationChain, type ChainEntity } from "./doc-chain.ts";
import { adoptPosted, beasOf, enterFixed, listFieldsOf, type ListFields } from "./lifecycle.ts";
import { t } from "../platform/i18n/index.ts";

// How far SAP has taken a quotation (quotations spec §5.6), and Confire's side of one the SAP client made (§5.1,
// §5.4). Here, not in quotations/, because every feature that finds a SAP document reaches for it — a copy
// (entities/), a sent document (documents/), the portal — and lifecycle/ imports none of them back.

/**
 * How far SAP has taken these quotations: walks each one's lines in the agent's company (quotationChain; a
 * DocEntry means nothing in another) and enters the furthest fixed step its documents reached (enterFixed:
 * forward only, from any custom step — rule 1 — with its event). Walked: every one posted whose last fixed step
 * is within 12 months (a side made for a SAP-made quotation counts from its creation until its first SAP step),
 * whatever its step (a reopened or declined one still follows its documents; with Beas an invoiced one may
 * still get a reclamation — without, nothing moves an invoiced one), and every one on `reclamation` until it
 * drops back. The move is decided in memory first (fixedTarget): only a real move opens a transaction.
 * `credit`: the copy that made a document through Confire — its maker is the actor of the move that document
 * causes; every other move a walk finds is SAP's own (null).
 * Each walk also refreshes the list fields off the root's header the chain query read (§5.1: an edit made in
 * the SAP client shows on the board after it), one UPDATE per quotation whose fields changed.
 * Answers how many moved, and each one's due date while its goods are on their way (dueOf: the board's date).
 * ponytail: a 12-month window after the last fixed step, and on `reclamation` 12 months after it opened (a
 * reclamation Beas never finishes is not walked forever); a workspace setting if a tenant's warranty runs longer.
 */
export async function advanceSapSteps(
  tenantId: string, quotationIds: string[], credit: { userId: string; entity: ChainEntity } | null = null,
): Promise<{ changed: number; due: Record<string, string> }> {
  const due: Record<string, string> = {};
  if (!quotationIds.length) return { changed: 0, due };
  const conn = await tenantConnector(tenantId);
  const { b1, companyDb } = conn;
  if (!companyDb) return { changed: 0, due };
  // Read Beas when the agent serves it (spec §5.2).
  const withBeas = await beasOf(db, tenantId);
  const open = await db.select({
    id: quotation.id, docEntry: quotation.b1DocEntry, step: quotation.step,
    cardCode: quotation.cardCode, cardName: quotation.cardName, salesPersonCode: quotation.salesPersonCode,
    docNum: quotation.docNum, docTotal: quotation.docTotal, currency: quotation.currency,
  })
    .from(quotation)
    .where(and(
      eq(quotation.tenantId, tenantId), inArray(quotation.id, quotationIds),
      isNotNull(quotation.b1DocEntry), eq(quotation.b1Company, companyDb),
      withBeas ? undefined : notInArray(quotation.step, ["invoiced", "reclamation"]),
      or(
        and(eq(quotation.step, "reclamation"), sql`${quotation.stepAt} > now() - interval '12 months'`),
        sql`coalesce(${quotation.sapStepAt}::timestamptz, ${quotation.quotedAt}, ${quotation.createdAt}) > now() - interval '12 months'`,
      ),
    ));
  if (!open.length) return { changed: 0, due };
  let beasRead = withBeas;
  const { chains: found, heads } = await viaB1(() => quotationChain(b1, open.map((q) => ({ quotationId: q.id, docEntry: q.docEntry! })),
    { beas: withBeas ? conn.beas : undefined, onBeasFailure: () => { beasRead = false; } }));
  const by = (entity: ChainEntity) => (credit && credit.entity === entity ? credit.userId : null);
  let changed = 0;
  for (const q of open) {
    const head = heads.get(q.id);
    if (head) await refreshListFields(q, listFieldsOf(head));
    const steps = lifecycleOf({ beas: withBeas, at: q.step });
    const docs = found.get(q.id) ?? [];
    const { furthest, reclamation } = furthestOf(docs);
    const doc = furthest && { entity: furthest.entity, docEntry: furthest.docEntry, docNum: furthest.docNum, docDate: furthest.at, company: companyDb };
    // The furthest document first (forward only; on a reclamation it waits), then the overlay — only on a walk
    // that read Beas: an open reclamation puts it on `reclamation`; none open any more drops it back to the
    // furthest step.
    let step = q.step;
    let moved = false;
    if (doc && fixedTarget(steps, step, furthest!.step) && await enterFixed(tenantId, q.id, furthest!.step, doc, by(furthest!.entity))) {
      moved = true;
      step = furthest!.step;
    }
    if (beasRead && reclamation && fixedTarget(steps, step, "reclamation")) {
      moved = await enterFixed(tenantId, q.id, "reclamation", {
        entity: "Reclamation", docEntry: reclamation.docEntry, docNum: reclamation.docNum, docDate: reclamation.docDate.slice(0, 10), company: companyDb,
      }, null) || moved;
    } else if (beasRead && !reclamation && doc && fixedTarget(steps, step, { dropTo: furthest!.step })) {
      moved = await enterFixed(tenantId, q.id, { dropTo: furthest!.step }, doc, null) || moved;
    }
    if (moved) changed++;
    const day = dueOf(docs, step);
    if (day) due[q.id] = day;
  }
  return { changed, due };
}

/** The list fields as SAP has them now, written only when one differs (numeric doc_total compared as a number).
 *  Not `updated_at`: that stamps a write of the quotation's content (submit's stale check), and this is a mirror. */
export async function refreshListFields(q: ListFields & { id: string }, now: ListFields) {
  const same = (Object.keys(now) as (keyof ListFields)[]).every((k) =>
    k === "docTotal" ? (q.docTotal === null ? null : Number(q.docTotal)) === (now.docTotal === null ? null : Number(now.docTotal)) : q[k] === now[k]);
  if (!same) await db.update(quotation).set(now).where(eq(quotation.id, q.id));
}

/**
 * Confire's side of SAP quotation `docEntry` in the agent's company, made on the first Confire write that needs
 * one (§5.1): an existing side as is (walked again while it has no SAP step yet, so a first walk that failed —
 * the agent down — does not leave it at `quoted` until a board's walk; best-effort, so a comment on a side never
 * needs SAP); else one read of the SAP quotation (its list fields; a DocEntry SAP does
 * not have is NOT_FOUND), adoptPosted, and a walk, so it starts at the step its documents reached (§5.4). Two
 * first writes at once agree on one side (adoptPosted). Unfenced: the caller has already decided the actor may
 * see the quotation. `userId`: whoever's write needs it; null for a background one.
 */
export async function sideFor(tenantId: string, docEntry: number, userId: string | null, adoptable?: () => Promise<void>): Promise<string> {
  const { b1, companyDb } = await tenantConnector(tenantId);
  // An agent that has not yet said which company it serves cannot name the quotation.
  if (!companyDb) throw new ORPCError("SERVICE_UNAVAILABLE", { message: t("SAP_UNREACHABLE") });
  const [had] = await db.select({ id: quotation.id, sapStepAt: quotation.sapStepAt }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), eq(quotation.b1Company, companyDb), eq(quotation.b1DocEntry, docEntry),
  )).limit(1);
  if (had) {
    if (had.sapStepAt === null) await advanceSapSteps(tenantId, [had.id])
      .catch((e) => console.warn(`[walk] side ${had.id} not walked again:`, e instanceof Error ? e.message : e));
    return had.id;
  }
  // A write that would be refused on the side about to be made makes none (it throws here).
  await adoptable?.();
  const head = (await viaB1(() => b1.readEntity("Quotations", docEntry, {
    select: ["DocEntry", "DocNum", "CardCode", "CardName", "SalesPersonCode", "DocTotal", "DocCurrency"],
  }))).data as Record<string, unknown>;
  const id = await adoptPosted(tenantId, companyDb, docEntry, listFieldsOf(head), userId);
  await advanceSapSteps(tenantId, [id]);
  return id;
}
