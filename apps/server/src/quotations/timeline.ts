import { and, asc, eq } from "drizzle-orm";
import { db, configModel, configuration, quotation, quotationEvent, request, user, type Quotation, type QuotationEventPayload } from "@confire/db";
import { modelLabels } from "@confire/config-engine";
import type { Connector } from "@confire/b1";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { quotationChain, type ChainDoc } from "../lifecycle/doc-chain.ts";
import { beasOf, eventsOf, fenced, fencedRequest, quotedEvent, type Actor, type On } from "../lifecycle/lifecycle.ts";
import { advanceSapSteps } from "../lifecycle/walk.ts";

// A quotation's or a request's timeline (quotations spec §5.6, §5.7), for both sides: the events, and the SAP
// documents a quotation became. The two are separate reads on purpose — events are Postgres and always load;
// documents are live SAP reads, and an agent that is down must cost the document rows, not the timeline.
// The fence is lifecycle.ts': a request's `fencedRequest` (staff any but a customer's private one, a customer its
// company's); a quotation's `fenced` (a customer only with `proven`, the CardCode the caller read live off SAP).

async function rowOf(tenantId: string, quotationId: string): Promise<Quotation | undefined> {
  const [row] = await db.select().from(quotation).where(and(eq(quotation.id, quotationId), eq(quotation.tenantId, tenantId))).limit(1);
  return row;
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
export async function timelineEvents(tenantId: string, on: On, actor: Actor, proven?: string) {
  if ("requestId" in on) {
    const [r] = await db.select().from(request).where(and(eq(request.id, on.requestId), eq(request.tenantId, tenantId))).limit(1);
    fencedRequest(r, actor);
  } else fenced(await rowOf(tenantId, on.quotationId), actor, proven);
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
      .where(and("requestId" in on ? eq(configuration.requestId, on.requestId) : eq(configuration.quotationId, on.quotationId),
        eq(configuration.tenantId, tenantId))),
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

/** The Beas transport when the walk should read Beas (spec §5.2): the agent serves it. */
async function beasFor(tenantId: string, conn: Connector) {
  return (await beasOf(db, tenantId)) ? conn.beas : undefined;
}

export type QuotationDocuments = {
  /** one per SAP quotation it has been, newest first; `current` is the one `b1_doc_entry` names */
  quotations: { quotation: ChainDoc; chain: ChainDoc[]; current: boolean }[];
};

/** The SAP quotation it is now and every earlier one its `quoted` events name (a closed one re-quoted as new),
 *  and what SAP made of each (§8). Live. Nobody sees one posted in another SAP company than the agent serves
 *  now — its DocEntry would name a stranger's document here. A customer reads them only when SAP says the
 *  current quotation is theirs, and of the documents only its own CardCode's. */
export async function quotationDocuments(tenantId: string, quotationId: string, actor: Actor): Promise<QuotationDocuments> {
  const row = await rowOf(tenantId, quotationId);
  if (!row || row.b1DocEntry === null) {
    fenced(row, actor);
    return { quotations: [] };
  }

  const quoted = await db.select({ payload: quotationEvent.payload }).from(quotationEvent)
    .where(and(eq(quotationEvent.quotationId, quotationId), quotedEvent))
    .orderBy(asc(quotationEvent.at));
  const conn = await tenantConnector(tenantId);
  const { b1, companyDb } = conn;
  const named = quoted.map((q) => q.payload as { docEntry?: number; company?: string | null } | null)
    .filter((q) => (q?.company ?? row.b1Company) === companyDb).map((q) => q?.docEntry);
  // A side made for a SAP-made quotation has no `quoted` event: its own DocEntry is the one.
  const entries = [...new Set([...named, row.b1Company === companyDb ? row.b1DocEntry : undefined]
    .filter((d): d is number => typeof d === "number"))].reverse();
  if (!entries.length) {
    fenced(row, actor);
    return { quotations: [] };
  }

  return viaB1(async () => {
    // ponytail: one header read per SAP quotation plus one walk, on every timeline open. Cache on the event row
    // if it ever shows up in a trace.
    const heads = new Map<number, ChainDoc>();
    const read = async (docEntry: number) => {
      const q = (await b1.readEntity("Quotations", docEntry, {
        select: ["DocEntry", "DocNum", "DocDate", "DocTotal", "DocumentStatus", "CardCode"],
      })).data as Record<string, unknown>;
      heads.set(docEntry, {
        entity: "Quotations", docEntry, docNum: Number(q.DocNum ?? 0), docDate: String(q.DocDate ?? ""),
        docTotal: Number(q.DocTotal ?? 0), docStatus: String(q.DocumentStatus ?? ""), cardCode: String(q.CardCode ?? ""),
      });
    };
    // The current one first: it is the customer's proof, so a foreign id costs one read before NOT_FOUND.
    const current = entries.find((e) => e === row.b1DocEntry && row.b1Company === companyDb);
    if (current !== undefined) await read(current);
    fenced(row, actor, current === undefined ? undefined : heads.get(current)!.cardCode);
    for (const docEntry of entries) if (!heads.has(docEntry)) await read(docEntry);
    const mine = (d: ChainDoc) => actor.side === "internal" || d.cardCode === actor.cardCode;
    // Each SAP quotation is its own root here, keyed by its DocEntry. A Beas failure leaves its documents out
    // of the timeline; SAP's still show.
    const { chains } = await quotationChain(b1, entries.map((docEntry) => ({ quotationId: String(docEntry), docEntry })),
      { beas: await beasFor(tenantId, conn) });
    return {
      quotations: entries.filter((e) => mine(heads.get(e)!)).map((docEntry) => ({
        quotation: heads.get(docEntry)!, chain: (chains.get(String(docEntry)) ?? []).filter(mine),
        current: docEntry === current,
      })),
    };
  });
}

/** advanceSapSteps for the one quotation a page opens, fenced like its timeline. The page refetches it when it
 *  moved. */
export async function quotationProgress(tenantId: string, quotationId: string, actor: Actor, proven?: string): Promise<{ changed: boolean }> {
  fenced(await rowOf(tenantId, quotationId), actor, proven);
  const { changed } = await advanceSapSteps(tenantId, [quotationId]);
  return { changed: changed > 0 };
}
