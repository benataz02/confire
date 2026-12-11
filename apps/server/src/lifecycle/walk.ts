import { ORPCError } from "@orpc/server";
import { and, eq, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { db, fixedTarget, lifecycleOf, request } from "@confire/db";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { dueOf, furthestOf, quotationChain, type ChainDoc, type ChainEntity } from "./doc-chain.ts";
import { beasOf, enterFixed } from "./lifecycle.ts";

// How far SAP has taken a posted request's quotation (spec 2026-12-11-no-quotation-table-design.md §4.3). Here, not
// in requests/, because every feature that finds a SAP document reaches for it — a copy (entities/), a sent document
// (documents/), the portal — and lifecycle/ imports none of them back.

/**
 * How far SAP has taken these posted requests: walks each one's SAP quotation in the agent's company (quotationChain;
 * a DocEntry means nothing in another) and enters the furthest fixed status its documents reached (enterFixed:
 * forward only — rule 1 — with its event). Walked: every one posted whose last fixed status is within 12 months,
 * whatever its status (a declined one still follows its documents; with Beas an invoiced one may still get a
 * reclamation — without, nothing moves an invoiced one), and every one on `reclamation` until it drops back. The
 * move is decided in memory first (fixedTarget): only a real move opens a transaction.
 * The request's history always shows to its customer, so only that customer's documents count: a request whose SAP
 * quotation now names another CardCode is skipped, and of its chain only documents with the request's CardCode are
 * read.
 * `credit`: the copy that made a document through Confire — its maker is the actor of the move that document
 * causes; every other move a walk finds is SAP's own (null).
 * Answers how many moved, and each one's due date while its goods are on their way (dueOf).
 * ponytail: a 12-month window after the last fixed status, and on `reclamation` 12 months after it opened (a
 * reclamation Beas never finishes is not walked forever); a workspace setting if a tenant's warranty runs longer.
 */
export async function advanceRequests(
  tenantId: string, requestIds: string[], credit: { userId: string; entity: ChainEntity } | null = null,
): Promise<{ changed: number; due: Record<string, string> }> {
  const due: Record<string, string> = {};
  if (!requestIds.length) return { changed: 0, due };
  const conn = await tenantConnector(tenantId);
  const { b1, companyDb } = conn;
  if (!companyDb) return { changed: 0, due };
  // Read Beas when the agent serves it (spec §5.2).
  const withBeas = await beasOf(db, tenantId);
  const open = await db.select({ id: request.id, docEntry: request.b1DocEntry, status: request.status, cardCode: request.cardCode })
    .from(request)
    .where(and(
      eq(request.tenantId, tenantId), inArray(request.id, requestIds),
      isNotNull(request.b1DocEntry), eq(request.b1Company, companyDb),
      withBeas ? undefined : notInArray(request.status, ["invoiced", "reclamation"]),
      or(
        and(eq(request.status, "reclamation"), sql`${request.statusAt} > now() - interval '12 months'`),
        sql`coalesce(${request.sapStatusAt}::timestamptz, ${request.quotedAt}, ${request.createdAt}) > now() - interval '12 months'`,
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
    if (head && String(head.CardCode ?? "").trim() !== q.cardCode) continue;
    const steps = lifecycleOf({ beas: withBeas, at: q.status });
    const docs = (found.get(q.id) ?? []).filter((d) => d.cardCode === q.cardCode);
    const { furthest, reclamation } = furthestOf(docs);
    const doc = furthest && { entity: furthest.entity, docEntry: furthest.docEntry, docNum: furthest.docNum, docDate: furthest.at, company: companyDb };
    // The furthest document first (forward only; on a reclamation it waits), then the overlay — only on a walk
    // that read Beas: an open reclamation puts it on `reclamation`; none open any more drops it back to the
    // furthest status.
    let status: string = q.status;
    let moved = false;
    if (doc && fixedTarget(steps, status, furthest!.step) && await enterFixed(tenantId, q.id, furthest!.step, doc, by(furthest!.entity))) {
      moved = true;
      status = furthest!.step;
    }
    if (beasRead && reclamation && fixedTarget(steps, status, "reclamation")) {
      moved = await enterFixed(tenantId, q.id, "reclamation", {
        entity: "Reclamation", docEntry: reclamation.docEntry, docNum: reclamation.docNum, docDate: reclamation.docDate.slice(0, 10), company: companyDb,
      }, null) || moved;
    } else if (beasRead && !reclamation && doc && fixedTarget(steps, status, { dropTo: furthest!.step })) {
      moved = await enterFixed(tenantId, q.id, { dropTo: furthest!.step }, doc, null) || moved;
    }
    if (moved) changed++;
    const day = dueOf(docs, status);
    if (day) due[q.id] = day;
  }
  return { changed, due };
}

/** The posted requests behind these SAP quotations of `company` (a DocEntry means nothing in another): what a copy
 *  or a sent document advances. */
export async function requestsPostedAs(tenantId: string, company: string, docEntries: number[]): Promise<string[]> {
  if (!docEntries.length) return [];
  const rows = await db.select({ id: request.id }).from(request).where(and(
    eq(request.tenantId, tenantId), eq(request.b1Company, company), inArray(request.b1DocEntry, docEntries),
  ));
  return rows.map((r) => r.id);
}

export type QuotationDocuments = {
  /** the SAP quotation (none before posting, or posted in another SAP company), and what SAP made of it */
  quotations: { quotation: ChainDoc; chain: ChainDoc[]; current: boolean }[];
};

/** SAP quotation `docEntry` in the agent's company, live, and what SAP made of it (§8): its header first (`keep`
 *  decides from it whether the reader may see it at all — else NOT_FOUND), then its chain, of which `keep` decides
 *  each document. A Beas failure leaves its documents out; SAP's still show. */
export async function sapDocuments(tenantId: string, docEntry: number, keep: (d: ChainDoc) => boolean): Promise<QuotationDocuments> {
  const conn = await tenantConnector(tenantId);
  const beas = (await beasOf(db, tenantId)) ? conn.beas : undefined;
  return viaB1(async () => {
    const q = (await conn.b1.readEntity("Quotations", docEntry, {
      select: ["DocEntry", "DocNum", "DocDate", "DocTotal", "DocumentStatus", "CardCode"],
    })).data as Record<string, unknown>;
    const head: ChainDoc = {
      entity: "Quotations", docEntry, docNum: Number(q.DocNum ?? 0), docDate: String(q.DocDate ?? ""),
      docTotal: Number(q.DocTotal ?? 0), docStatus: String(q.DocumentStatus ?? ""), cardCode: String(q.CardCode ?? "").trim(),
    };
    if (!keep(head)) throw new ORPCError("NOT_FOUND");
    const { chains } = await quotationChain(conn.b1, [{ quotationId: String(docEntry), docEntry }], { beas });
    return { quotations: [{ quotation: head, chain: (chains.get(String(docEntry)) ?? []).filter(keep), current: true }] };
  });
}
