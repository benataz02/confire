import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNotNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, configModel, configuration, configurationEvent, fixedTarget, pipeline, sapConnection, user, type ProjectEventPayload } from "@confire/db";
import { tenantConnector, viaB1 } from "./b1.ts";
import type { Connector } from "@confire/b1";
import { dueOf, furthestOf, lineChain, type ChainDoc, type ChainEntity } from "./doc-chain.ts";
import { stepsAt, tenantPipelines } from "./pipeline-sql.ts";
import { modelLabels } from "./config-project.ts";
import { enterFixed, quotedEvent, staffVisible, type Actor } from "./lifecycle.ts";

// A configuration's timeline (spec §8), for both sides: the events, and the SAP documents its quotations
// became. The two are separate reads on purpose — events are Postgres and always load; documents
// are live SAP reads, and an agent that is down must cost the document rows, not the timeline.

/** The configuration, fenced for the actor: a client reads only its company's, staff never a client's
 *  private draft. */
async function projectFor(tenantId: string, configId: string, actor: Actor) {
  if (actor.side === "external" && !actor.cardCode) throw new ORPCError("NOT_FOUND");
  const [p] = await db
    .select({
      modelId: configuration.modelId, b1DocEntry: configuration.b1DocEntry, b1Company: configuration.b1Company,
      pipelineId: configuration.pipelineId,
      portalCardCode: configuration.portalCardCode, customer: configuration.customer,
    })
    .from(configuration)
    .where(and(
      eq(configuration.id, configId), eq(configuration.tenantId, tenantId),
      actor.side === "external" ? eq(configuration.portalCardCode, actor.cardCode!) : staffVisible,
    ))
    .limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  return p;
}

/** What a client may read of an event payload. The frozen inputs stay home — the client has the
 *  revision diff and the configuration itself; a snapshot of every stored cell, salesperson
 *  overrides included, is not theirs to read. Nor is why a document was not emailed: a sent
 *  document's `error` (document-mail spec §5.8) is staff's. */
export function externalPayload(p: ProjectEventPayload | null): ProjectEventPayload | null {
  if (!p) return p;
  if ("inputs" in p) {
    const { inputs: _inputs, ...rest } = p;
    return rest as ProjectEventPayload;
  }
  if ("fileId" in p && "to" in p) {
    const { error: _error, ...rest } = p;
    return rest;
  }
  return p;
}

/** The events, oldest first, with the actor's name, plus the labels to read a revision with —
 *  keys are stored, labels are the model's as it is now (§7.4). The portal reads `external` only:
 *  the SQL filter is the fence, nothing is hidden by the page. */
export async function timelineEvents(tenantId: string, configId: string, actor: Actor) {
  const p = await projectFor(tenantId, configId, actor);
  const rows = await db
    .select({
      id: configurationEvent.id, at: configurationEvent.at, kind: configurationEvent.kind,
      actorSide: configurationEvent.actorSide, actorName: user.name, visibility: configurationEvent.visibility,
      note: configurationEvent.note, payload: configurationEvent.payload, mailedTo: configurationEvent.mailedTo,
    })
    .from(configurationEvent)
    .leftJoin(user, eq(user.id, configurationEvent.actorUserId))
    .where(and(
      eq(configurationEvent.configurationId, configId),
      eq(configurationEvent.tenantId, tenantId),
      ...(actor.side === "external" ? [eq(configurationEvent.visibility, "external")] : []),
    ))
    .orderBy(asc(configurationEvent.at));
  const [model] = await db.select({ definition: configModel.definition }).from(configModel)
    .where(eq(configModel.id, p.modelId)).limit(1);
  const labels = modelLabels(model?.definition);
  return {
    events: rows.map((r) => ({
      ...r, actorName: r.actorName ?? null,
      payload: actor.side === "external" ? externalPayload(r.payload) : r.payload,
      // A client reads who was mailed only when it was its own side (a staff action's mail); the
      // staff addresses a client's action mailed are not theirs.
      mailedTo: actor.side === "external" && r.actorSide === "external" ? null : r.mailedTo,
    })),
    labels,
  };
}

/** The Beas transport when the walk should read Beas (spec §5.2): the agent serves it and one of the
 *  walked configurations' pipelines holds a Beas step. */
async function beasFor(tenantId: string, conn: Connector, pipelineIds: string[]) {
  if (!pipelineIds.length) return undefined;
  const [c] = await db.select({ beas: sapConnection.beas }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  if (!c?.beas) return undefined;
  const rows = await db.select({ steps: pipeline.steps }).from(pipeline)
    .where(and(eq(pipeline.tenantId, tenantId), inArray(pipeline.id, [...new Set(pipelineIds)])));
  return rows.some((r) => r.steps.some((s) => s.fixed === "in_production" || s.fixed === "reclamation")) ? conn.beas : undefined;
}

export type ProjectDocuments = {
  /** one per quotation the project has had, newest first; `current` is the one b1DocEntry names */
  quotations: { quotation: ChainDoc; chain: ChainDoc[]; current: boolean }[];
};

/** Every quotation in the project's `quoted` events, and what SAP made of each (§8). Live. A client
 *  sees a document only when its CardCode is the company's; nobody sees one posted in another SAP
 *  company than the agent serves now — its DocEntry would name a stranger's document here. */
export async function projectDocuments(tenantId: string, configId: string, actor: Actor): Promise<ProjectDocuments> {
  const p = await projectFor(tenantId, configId, actor);
  const quoted = await db.select({ payload: configurationEvent.payload }).from(configurationEvent)
    .where(and(eq(configurationEvent.configurationId, configId), quotedEvent))
    .orderBy(asc(configurationEvent.at));
  const conn = await tenantConnector(tenantId);
  const { b1, companyDb } = conn;
  const entries = [...new Set(quoted
    .map((q) => q.payload as { docEntry?: number; company?: string | null } | null)
    .filter((q) => (q?.company ?? p.b1Company) === companyDb)
    .map((q) => q?.docEntry)
    .filter((d): d is number => typeof d === "number"))].reverse();
  if (!entries.length) return { quotations: [] };

  const cardCode = p.customer?.cardCode;
  const mine = (d: ChainDoc) => actor.side === "internal" || d.cardCode === cardCode;
  return viaB1(async () => {
    // This project's `quoted` events name these quotations, so their untagged lines are its own.
    const beas = await beasFor(tenantId, conn, [p.pipelineId]);
    // A Beas failure leaves its documents out of the timeline; SAP's still show.
    const chains = (await lineChain(b1, entries.map((docEntry) => ({ docEntry, projects: [configId] })), { beas })).get(configId);
    const quotations: ProjectDocuments["quotations"] = [];
    for (const docEntry of entries) {
      // ponytail: one header read per quotation plus one walk, on every timeline open.
      // Cache on the event row if it ever shows up in a trace.
      const q = (await b1.readEntity("Quotations", docEntry, {
        select: ["DocEntry", "DocNum", "DocDate", "DocTotal", "DocumentStatus", "CardCode"],
      })).data as Record<string, unknown>;
      const quotation: ChainDoc = {
        entity: "Quotations", docEntry, docNum: Number(q.DocNum ?? 0), docDate: String(q.DocDate ?? ""),
        docTotal: Number(q.DocTotal ?? 0), docStatus: String(q.DocumentStatus ?? ""), cardCode: String(q.CardCode ?? ""),
      };
      if (!mine(quotation)) continue;
      quotations.push({
        quotation, chain: (chains?.get(docEntry) ?? []).filter(mine), current: docEntry === p.b1DocEntry && p.b1Company === companyDb,
      });
    }
    return { quotations };
  });
}

/** How far SAP has taken the tenant's configurations `fence` selects — internal ones and client requests
 *  alike: walks each one's own lines of its quotation in the agent's company (lineChain; a DocEntry means
 *  nothing in another) and enters the furthest fixed step its documents reached (enterFixed: forward only,
 *  from any custom step — rule 1 — with its event). Walked: every configuration with a quotation whose
 *  last fixed step is within 12 months, whatever its step (a reopened or Lost one still follows its
 *  documents; with Beas an invoiced one may still get a reclamation — without, nothing moves an invoiced
 *  one), and every one on `reclamation` until it drops back. The move is decided in memory first
 *  (fixedTarget over the loaded pipelines): only a real move opens a transaction.
 *  `credit`: the copy that made a document through Confire — its maker is the actor of the move that
 *  document causes; every other move a walk finds is SAP's own (null).
 *  Answers how many moved. The portal home runs it over the company, each page over itself, and a copy
 *  over the configurations behind its sources.
 *  ponytail: a 12-month window after the last fixed step, and on `reclamation` 12 months after it opened
 *  (a reclamation Beas never finishes is not walked forever); a workspace setting if a tenant's warranty
 *  runs longer. */
export async function advanceSapSteps(
  tenantId: string, fence: SQL | undefined, credit: { userId: string; entity: ChainEntity } | null = null,
): Promise<{ changed: number; due: Record<string, string> }> {
  const conn = await tenantConnector(tenantId);
  const { b1, companyDb } = conn;
  const due: Record<string, string> = {};
  if (!companyDb) return { changed: 0, due };
  const pipelines = await tenantPipelines(tenantId);
  // Read Beas when the agent serves it and a pipeline holds a Beas step (spec §5.2).
  const withBeas = pipelines.some((p) => p.beas && p.all.some((s) => s.fixed === "in_production" || s.fixed === "reclamation"));
  const open = await db.select({
    id: configuration.id, docEntry: configuration.b1DocEntry, step: configuration.step, pipelineId: configuration.pipelineId,
  })
    .from(configuration)
    .where(and(
      eq(configuration.tenantId, tenantId), fence,
      isNotNull(configuration.b1DocEntry), eq(configuration.b1Company, companyDb),
      withBeas ? undefined : notInArray(configuration.step, ["invoiced", "reclamation"]),
      or(
        and(eq(configuration.step, "reclamation"), sql`${configuration.stepAt} > now() - interval '12 months'`),
        sql`coalesce(${configuration.sapStepAt}::timestamptz, ${configuration.quotedAt}) > now() - interval '12 months'`,
      ),
    ));
  if (!open.length) return { changed: 0, due };
  // The configurations naming each quotation; the walk credits each only with its own lines.
  const byQuotation = new Map<number, string[]>();
  for (const p of open) byQuotation.set(p.docEntry!, [...(byQuotation.get(p.docEntry!) ?? []), p.id]);
  let beasRead = withBeas;
  const found = await viaB1(() => lineChain(b1, [...byQuotation].map(([docEntry, configs]) => ({ docEntry, projects: configs })),
    { beas: withBeas ? conn.beas : undefined, onBeasFailure: () => { beasRead = false; } }));
  let changed = 0;
  for (const p of open) {
    const steps = stepsAt(pipelines, p.pipelineId, p.step);
    const docs = found.get(p.id)?.get(p.docEntry!) ?? [];
    const { furthest, reclamation } = furthestOf(docs);
    const doc = furthest && { entity: furthest.entity, docEntry: furthest.docEntry, docNum: furthest.docNum, docDate: furthest.at, company: companyDb };
    const by = (entity: ChainEntity) => (credit && credit.entity === entity ? credit.userId : null);
    // The furthest document first (forward only; on a reclamation it waits), then the overlay — only on
    // a walk that read Beas: an open reclamation puts it on `reclamation`; none open any more drops it
    // back to the furthest step.
    let step = p.step;
    let moved = false;
    if (doc && fixedTarget(steps, step, furthest!.step) && await enterFixed(tenantId, p.id, furthest!.step, doc, by(furthest!.entity))) {
      moved = true;
      step = furthest!.step;
    }
    if (beasRead && reclamation && fixedTarget(steps, step, "reclamation")) {
      moved = await enterFixed(tenantId, p.id, "reclamation", {
        entity: "Reclamation", docEntry: reclamation.docEntry, docNum: reclamation.docNum, docDate: reclamation.docDate.slice(0, 10), company: companyDb,
      }, null) || moved;
    } else if (beasRead && !reclamation && doc && fixedTarget(steps, step, { dropTo: furthest!.step })) {
      moved = await enterFixed(tenantId, p.id, { dropTo: furthest!.step }, doc, null) || moved;
    }
    if (moved) changed++;
    const day = dueOf(docs, step);
    if (day) due[p.id] = day;
  }
  return { changed, due };
}

/** advanceSapSteps for the one configuration a page opens, fenced like its timeline (a client's own
 *  company; staff never a client's private draft). The page refetches it when it moved. */
export async function projectProgress(tenantId: string, configId: string, actor: Actor): Promise<{ changed: boolean }> {
  await projectFor(tenantId, configId, actor);
  const { changed } = await advanceSapSteps(tenantId, eq(configuration.id, configId));
  return { changed: changed > 0 };
}
