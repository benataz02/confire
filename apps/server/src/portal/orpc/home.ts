import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { db, configuration, configurationEvent, journeyOf, lifecycleOf, rankOf } from "@confire/db";
import { escapeLiteral, rowsOf, storedQueryRows, type B1Transport } from "@confire/b1";
import { portalMemberProcedure, requirePortalConfigurator } from "./base.ts";
import { allows } from "@confire/db/license";
import { tenantConnector, viaB1 } from "../../sap/b1.ts";
import { ALWAYS, type DocEntity } from "../doc-fields.ts";
import { DOCS, refused } from "../../home/open-counts.ts";
import { advanceSapSteps } from "../../configurator/config-timeline.ts";
import { getUserState, setUserState } from "../../views/ui-views.ts";
import { figuresOf, FINISHED, nextSql, type Next } from "../journey.ts";
import { beasOf } from "../../lifecycle/lifecycle.ts";

// The portal home (spec 2026-11-06-portal-home): Postgres and live SAP in separate calls on purpose,
// so an agent that is down costs the SAP parts — the journey's refresh and the documents — never the
// page. The journey itself is portal/journey.ts; this file only reads and orders.

const doc = (entity: DocEntity, r: Record<string, unknown>) => ({
  entity, docEntry: Number(r.DocEntry), docNum: Number(r.DocNum ?? 0), docDate: String(r.DocDate ?? ""),
  docTotal: Number(r.DocTotal ?? 0), currency: String(r.DocCurrency ?? ""), status: String(r.DocumentStatus ?? ""),
});

/** The four sets newest first in one query; the company is its parameter, so one entry serves every
 *  company. ObjType says which set a row is from (open-counts.ts' DOCS). */
const LATEST_SQL = Object.values(DOCS)
  .map((d) => `SELECT ObjType, DocEntry, DocNum, DocDate, DocTotal, DocTotalFC, DocCur, DocStatus FROM ${d.table} WHERE CardCode = :CardCode`)
  .join(" UNION ALL ") + " ORDER BY DocDate DESC, DocEntry DESC";
const LATEST = { code: `CF_LD_${createHash("sha1").update(LATEST_SQL).digest("hex").slice(0, 8)}`, name: "Confire: latest documents", text: LATEST_SQL };
const ENTITY_OF = new Map(Object.entries(DOCS).map(([set, d]) => [d.objType, set as DocEntity]));

/** A SQL row as `doc`'s shape. Keys lower-cased, because HANA may upper-case them; the date cut to its
 *  day (`2026-11-09T00:00:00Z` or `20261109`); DocTotalFC is the total in a foreign currency, 0 in the local one. */
function sqlDoc(raw: Record<string, unknown>) {
  const r = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
  const d = String(r.docdate ?? "").replace(/-/g, "").slice(0, 8);
  return {
    entity: ENTITY_OF.get(String(r.objtype))!, docEntry: Number(r.docentry), docNum: Number(r.docnum ?? 0),
    docDate: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : "",
    docTotal: Number(r.doctotalfc) || Number(r.doctotal ?? 0), currency: String(r.doccur ?? ""),
    status: r.docstatus === "O" ? "bost_Open" : "bost_Close",
  };
}

/** The old way, a read per set, for a SAP that refuses the SQL query (open-counts.ts' byCount). */
async function perSet(b1: B1Transport, cardCode: string) {
  const fence = `CardCode eq '${escapeLiteral(cardCode)}'`;
  const entities: DocEntity[] = ["Quotations", "Orders", "DeliveryNotes", "Invoices"];
  const reads = await Promise.all(entities.map((entity) =>
    b1.readEntitySet(entity, { filter: fence, select: ALWAYS, orderby: "DocDate desc,DocEntry desc", top: 5 })));
  return reads.flatMap((r, i) => rowsOf(r.data).map((row) => doc(entities[i]!, row)))
    .sort((a, b) => b.docDate.localeCompare(a.docDate) || b.docEntry - a.docEntry).slice(0, 5);
}

/** `labels`: its progress bar, the lifecycle's steps (journeyOf's), each by key. */
export type HomeInquiry = {
  id: string; name: string; pinned: boolean; step: number; next: Next; at: string; quotedValue: number | null;
  labels: { key: string }[];
};

const PINS = "portal:homePins";
const UUID = z.uuid();

/** The caller's pins: a ui_user_state row anyone could have written anything into, so only uuids pass
 *  (a bad string in `id = any(…)` would throw on the uuid column). Ids outside the fence just match nothing. */
async function pinsOf(tenantId: string, userId: string): Promise<string[]> {
  const v = await getUserState(tenantId, userId, PINS);
  return Array.isArray(v) ? v.filter((x): x is string => UUID.safeParse(x).success) : [];
}

const mine = (c: { tenantId: string; cardCode: string }) =>
  and(eq(configuration.tenantId, c.tenantId), eq(configuration.portalCardCode, c.cardCode));

/** The date of the request's latest step, for the row's sub-line: its SAP document's, else when it moved. */
const atOf = (r: { sapStepAt: string | null; stepAt: Date }): string => r.sapStepAt ?? r.stepAt.toISOString();

export const homeRouter = {
  /** The company's open inquiries — not finished, plus the caller's pins, finished or not — each with
   *  its journey, in the page's order, and the banner's figures over the open ones. */
  overview: portalMemberProcedure.handler(async ({ context }) => {
    // Projects are the Configurator's: without it the page has documents only.
    if (!allows(context.license, "configurator")) return { figures: figuresOf([]), inquiries: [] as HomeInquiry[] };
    const pins = await pinsOf(context.tenantId, context.user.id);
    const beas = await beasOf(db, context.tenantId);
    const open = notInArray(nextSql(), FINISHED);
    const rows = await db.select({
      id: configuration.id, name: configuration.name, step: configuration.step,
      clientPrivate: configuration.clientPrivate, stepAt: configuration.stepAt, sapStepAt: configuration.sapStepAt,
      updatedAt: configuration.updatedAt, quotedValue: configuration.quotedValue,
      // where a reclamation drops back to, which is where its bar stands (journeyOf)
      enteredFrom: sql<string | null>`case when ${configuration.step} = 'reclamation' then (select ${configurationEvent.payload}->>'from'
        from ${configurationEvent} where ${configurationEvent.configurationId} = ${configuration.id} and ${configurationEvent.kind} = 'moved'
        order by ${configurationEvent.at} desc limit 1) end`,
    }).from(configuration)
      .where(and(mine(context), pins.length ? or(open, inArray(configuration.id, pins)) : open));
    // ponytail: no row cap — a company's open inquiries are few; cap (with the All projects link) if one makes the page long.
    const pinned = new Set(pins);
    const all = rows.map((r) => {
      const { step, next, labels } = journeyOf(lifecycleOf(true, { beas, at: r.step }), {
        step: r.step, clientPrivate: r.clientPrivate, entered: r.enteredFrom ? { by: "sap", from: r.enteredFrom } : null });
      return { r, pinned: pinned.has(r.id), step, next, labels: labels.map((s) => ({ key: s.key })) };
    });
    all.sort((a, b) => Number(b.pinned) - Number(a.pinned) || rankOf(a.next) - rankOf(b.next)
      || b.r.updatedAt.getTime() - a.r.updatedAt.getTime());
    return {
      figures: figuresOf(all.filter((x) => !FINISHED.includes(x.next)).map((x) => x.next)),
      inquiries: all.map(({ r, pinned, step, next, labels }): HomeInquiry => ({
        id: r.id, name: r.name, pinned, step, next, at: atOf(r), labels,
        quotedValue: r.quotedValue === null ? null : Number(r.quotedValue),
      })),
    };
  }),

  /** Pin or unpin one of the company's projects for the caller alone. */
  pin: portalMemberProcedure.use(requirePortalConfigurator).input(z.object({ id: z.uuid(), pinned: z.boolean() })).handler(async ({ input, context }) => {
    const [own] = await db.select({ id: configuration.id }).from(configuration)
      .where(and(eq(configuration.id, input.id), mine(context))).limit(1);
    if (!own) throw new ORPCError("NOT_FOUND");
    const rest = (await pinsOf(context.tenantId, context.user.id)).filter((id) => id !== input.id);
    const pins = input.pinned ? [input.id, ...rest] : rest;
    await setUserState(context.tenantId, context.user.id, PINS, pins);
    return { pins };
  }),

  /** The company's five newest documents across quotations, orders, deliveries and invoices (an open
   *  invoice is the page's to flag, off `status`). ALWAYS fields only — every portal schema shows
   *  those — and the same CardCode fence as docs.rows. One stored query, not a read per set: the
   *  agent's one session answers one call at a time (open-counts.ts). */
  documents: portalMemberProcedure.handler(async ({ context }) => {
    const { b1 } = await tenantConnector(context.tenantId);
    const recent = await viaB1(() => storedQueryRows(b1, LATEST, { maxPageSize: 5, params: { CardCode: context.cardCode } })
      .then((rows) => rows.map(sqlDoc))
      .catch((e: unknown) => {
        if (!refused(e)) throw e;
        console.warn(`[portal home] ${context.tenantId}: SQL query refused, reading per set:`, e instanceof Error ? e.message : e);
        return perSet(b1, context.cardCode);
      }));
    return { recent };
  }),

  /** How far SAP has taken the company's quoted projects (advanceSapSteps). The page refetches the
   *  overview when something changed. */
  progress: portalMemberProcedure.use(requirePortalConfigurator).handler(async ({ context }) =>
    ({ changed: (await advanceSapSteps(context.tenantId, eq(configuration.portalCardCode, context.cardCode))).changed })),
};
