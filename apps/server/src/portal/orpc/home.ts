import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { db, request, requestStepView, type RequestStatus } from "@confire/db";
import { escapeLiteral, rowsOf, storedQueryRows, type B1Transport } from "@confire/b1";
import { portalMemberProcedure } from "./base.ts";
import { tenantCompany, tenantConnector, viaB1 } from "../../sap/b1.ts";
import { ALWAYS, type DocEntity } from "../doc-fields.ts";
import { DOCS, refused } from "../../home/open-counts.ts";
import { advanceRequests } from "../../lifecycle/walk.ts";
import { getUserState, setUserState } from "../../views/ui-views.ts";
import { actorOf } from "../proof.ts";
import { fencedRequest } from "../../lifecycle/lifecycle.ts";

// The portal home (spec 2026-11-06-portal-home; requests spec 2026-12-08; no-quotation-table spec §4.4): the
// company's requests — where each stands, from its draft to its invoice — and its latest documents, in separate calls,
// so an agent that is down costs the SAP parts — the walk, the documents — never its requests. Every figure is by
// status (figuresOf), so each tile opens the requests list filtered the same way.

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

/** One of the company's requests on its home, with its status; `docEntry`: the SAP quotation it was posted as. */
export type HomeInquiry = {
  id: string; docEntry: number | null; docDate: string | null; numAtCard: string | null; pinned: boolean;
  stepView: ReturnType<typeof requestStepView>; answer: boolean; at: string;
};

/** Finished: invoiced or declined. They leave home unless pinned. */
const FINISHED: RequestStatus[] = ["invoiced", "declined"];

/** The banner's to-dos, by status: the requests list opens on the same Status filter — quoted (the customer's to
 *  answer); submitted; accepted or reclamation (with the supplier); ordered, in_production or delivered. */
export function figuresOf(statuses: string[]): { needAnswer: number; sent: number; withSupplier: number; inDelivery: number } {
  const n = (keys: string[]) => statuses.filter((s) => keys.includes(s)).length;
  return {
    needAnswer: n(["quoted"]), sent: n(["submitted"]),
    withSupplier: n(["accepted", "reclamation"]), inDelivery: n(["ordered", "in_production", "delivered"]),
  };
}

const PINS = "portal:homePins";
const UUID = z.uuid();

/** The caller's pins: a ui_user_state row anyone could have written anything into, so only uuids pass. Ids
 *  outside the fence just match nothing. */
async function pinsOf(tenantId: string, userId: string): Promise<string[]> {
  const v = await getUserState(tenantId, userId, PINS);
  return Array.isArray(v) ? v.filter((x): x is string => UUID.safeParse(x).success) : [];
}

export const homeRouter = {
  /** The company's open requests — not finished, plus the caller's pins, finished or not — pinned first, then the
   *  ones to answer, then the latest; and the banner's figures. Postgres only: an agent down costs nothing here. */
  overview: portalMemberProcedure.handler(async ({ context }) => {
    const pinned = new Set(await pinsOf(context.tenantId, context.user.id));
    const company = await tenantCompany(context.tenantId);
    // ponytail: no row cap — a company's open requests are few.
    const requests = await db.select({
      id: request.id, status: request.status, header: request.header, updatedAt: request.updatedAt, statusAt: request.statusAt,
      sapStatusAt: request.sapStatusAt, b1DocEntry: request.b1DocEntry, b1Company: request.b1Company,
    }).from(request).where(and(eq(request.tenantId, context.tenantId), eq(request.cardCode, context.cardCode),
      pinned.size ? sql`(${notInArray(request.status, FINISHED)} or ${inArray(request.id, [...pinned])})` : notInArray(request.status, FINISHED)));
    const shown = requests.map((r): HomeInquiry & { sort: number } => ({
      id: r.id, docEntry: r.b1DocEntry !== null && r.b1Company === company ? r.b1DocEntry : null,
      docDate: r.header.DocDate ?? null, numAtCard: r.header.NumAtCard ?? null,
      pinned: pinned.has(r.id), stepView: requestStepView(r.status), answer: r.status === "quoted",
      // its latest status's date: its SAP document's, else when it moved
      at: r.sapStatusAt ?? r.statusAt.toISOString(), sort: r.updatedAt.getTime(),
    })).sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.answer) - Number(a.answer) || b.sort - a.sort);
    return {
      figures: figuresOf(requests.filter((r) => !FINISHED.includes(r.status)).map((r) => r.status)),
      inquiries: shown.map(({ sort: _sort, ...i }): HomeInquiry => i),
    };
  }),

  /** Pin or unpin one of the company's requests for the caller alone. */
  pin: portalMemberProcedure.input(z.object({ id: z.uuid(), pinned: z.boolean() })).handler(async ({ input, context }) => {
    const [own] = await db.select({ cardCode: request.cardCode, status: request.status }).from(request)
      .where(and(eq(request.id, input.id), eq(request.tenantId, context.tenantId))).limit(1);
    fencedRequest(own, actorOf(context));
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

  /** How far SAP has taken the company's posted requests (advanceRequests: only its own documents count). The page
   *  refetches the overview when something changed. */
  progress: portalMemberProcedure.handler(async ({ context }) => {
    const posted = await db.select({ id: request.id }).from(request).where(and(
      eq(request.tenantId, context.tenantId), eq(request.cardCode, context.cardCode), isNotNull(request.b1DocEntry)));
    return { changed: (await advanceRequests(context.tenantId, posted.map((r) => r.id))).changed > 0 };
  }),
};
