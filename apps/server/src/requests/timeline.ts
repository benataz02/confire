import { ORPCError } from "@orpc/server";
import { and, asc, eq } from "drizzle-orm";
import { db, configModel, configuration, quotationEvent, request, user, type QuotationEventPayload, type RequestRow } from "@confire/db";
import { modelLabels } from "@confire/config-engine";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { quotationChain, type ChainDoc } from "../lifecycle/doc-chain.ts";
import { beasOf, eventsOf, fencedRequest, type Actor } from "../lifecycle/lifecycle.ts";
import { advanceRequests } from "../lifecycle/walk.ts";

// A request's timeline (spec 2026-12-11-no-quotation-table-design.md §4.3–4.4), for both sides: its events, and —
// once posted — the SAP quotation and what SAP made of it. The two are separate reads on purpose: events are Postgres
// and always load; documents are live SAP reads, and an agent that is down must cost the document rows, not the
// timeline. The fence is lifecycle.ts' `fencedRequest` (staff any but a customer's draft, a customer its company's by
// the request's locked CardCode). The SAP part is the customer's only while SAP's live CardCode is its own too.

async function fenced(tenantId: string, requestId: string, actor: Actor): Promise<RequestRow> {
  const [r] = await db.select().from(request).where(and(eq(request.id, requestId), eq(request.tenantId, tenantId))).limit(1);
  return fencedRequest(r, actor);
}

/** What a customer may read of an event payload. The frozen inputs stay home — the customer has the
 *  revision diff and the blocks themselves; a snapshot of every stored cell, salesperson overrides
 *  included, is not theirs to read. Nor is the SAP company's database name, nor the blocks' keys an older quote
 *  stored (Confire's bookkeeping), nor why a document was not emailed: a sent document's `error` (document-mail spec §5.8) is
 *  staff's. The quoted `value` stays: it is the DocTotal, which doc-fields.ts' ALWAYS shows on every portal
 *  document view and list, so no setting hides it. */
function externalPayload(p: QuotationEventPayload | null): QuotationEventPayload | null {
  if (!p) return p;
  const { inputs: _inputs, company: _company, blockKeys: _blockKeys, ...rest } = p as Record<string, unknown>;
  if ("fileId" in rest && "to" in rest) delete rest.error;
  return rest as QuotationEventPayload;
}

/** The events, oldest first, with the actor's name, plus the labels to read a block's revision with, by
 *  configuration id — keys are stored, labels are the block's model as it is now (§7.4). The portal reads
 *  `external` only: the SQL filter is the fence, nothing is hidden by the page. */
export async function timelineEvents(tenantId: string, on: { requestId: string }, actor: Actor) {
  await fenced(tenantId, on.requestId, actor);
  const [rows, blocks] = await Promise.all([
    db.select({
      id: quotationEvent.id, at: quotationEvent.at, kind: quotationEvent.kind, configurationId: quotationEvent.configurationId,
      actorSide: quotationEvent.actorSide, actorName: user.name, visibility: quotationEvent.visibility,
      note: quotationEvent.note, payload: quotationEvent.payload, mailedTo: quotationEvent.mailedTo,
    })
      .from(quotationEvent)
      .leftJoin(user, eq(user.id, quotationEvent.actorUserId))
      .where(and(
        eventsOf(on), eq(quotationEvent.tenantId, tenantId),
        ...(actor.side === "external" ? [eq(quotationEvent.visibility, "external")] : []),
      ))
      .orderBy(asc(quotationEvent.at)),
    db.select({ id: configuration.id, definition: configModel.definition }).from(configuration)
      .innerJoin(configModel, eq(configModel.id, configuration.modelId))
      .where(and(eq(configuration.requestId, on.requestId), eq(configuration.tenantId, tenantId))),
  ]);
  return {
    events: rows.map((r) => ({
      ...r, actorName: r.actorName ?? null,
      payload: actor.side === "external" ? externalPayload(r.payload) : r.payload,
      // A customer reads who was mailed only when it was its own side (a staff action's mail); the
      // staff addresses a customer's action mailed are not theirs.
      mailedTo: actor.side === "external" && r.actorSide === "external" ? null : r.mailedTo,
    })),
    labels: Object.fromEntries(blocks.map((b) => [b.id, modelLabels(b.definition)])),
  };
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

/** The SAP quotation a request was posted as, and what SAP made of it. Nothing before posting, nor for one posted in
 *  another SAP company than the agent serves now (its DocEntry would name a stranger's document here). A customer
 *  reads it only while SAP's live CardCode is the request's — its own — and of the documents only that CardCode's. */
export async function requestDocuments(tenantId: string, requestId: string, actor: Actor): Promise<QuotationDocuments> {
  const r = await fenced(tenantId, requestId, actor);
  if (r.b1DocEntry === null) return { quotations: [] };
  const { companyDb } = await tenantConnector(tenantId);
  if (r.b1Company !== companyDb) return { quotations: [] };
  return sapDocuments(tenantId, r.b1DocEntry, (d) => actor.side === "internal" || d.cardCode === r.cardCode);
}

/** The walk for the one request a page opens, fenced like its timeline: the page refetches it when it moved. */
export async function requestProgress(tenantId: string, requestId: string, actor: Actor): Promise<{ changed: boolean }> {
  await fenced(tenantId, requestId, actor);
  const { changed } = await advanceRequests(tenantId, [requestId]);
  return { changed: changed > 0 };
}
