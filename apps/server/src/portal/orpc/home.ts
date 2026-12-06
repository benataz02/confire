import { createHash } from "node:crypto";
import { z } from "zod";
import { rankOf } from "@confire/db";
import { escapeLiteral, rowsOf, storedQueryRows, type B1Transport } from "@confire/b1";
import { portalMemberProcedure } from "./base.ts";
import { tenantConnector, viaB1 } from "../../sap/b1.ts";
import { ALWAYS, type DocEntity } from "../doc-fields.ts";
import { DOCS, refused } from "../../home/open-counts.ts";
import { advanceSapSteps } from "../../lifecycle/walk.ts";
import { getUserState, setUserState } from "../../views/ui-views.ts";
import { figuresOf, FINISHED, type Next } from "../journey.ts";
import { assertOwn, companyJourneys } from "./quotations.ts";

// The portal home (spec 2026-11-06-portal-home; quotations spec §5.7): the company's quotations Confire has a side
// of, and its latest documents, in separate calls, so an agent that is down costs the SAP parts — posted quotations
// (each proven by SAP: quotations.ts companySides), the walk, the documents — never its drafts. The journey itself
// is portal/journey.ts; this file only reads and orders.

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

/** One of the company's quotations on its home: a draft (no DocEntry) or a posted one, `labels` its progress
 *  bar, the lifecycle's steps (journeyOf's), each by key. */
export type HomeInquiry = {
  id: string; docEntry: number | null; docNum: number | null; numAtCard: string | null; pinned: boolean; step: number; next: Next;
  at: string; total: number | null; currency: string | null; labels: { key: string }[];
};

const PINS = "portal:homePins";
const UUID = z.uuid();

/** The caller's pins: a ui_user_state row anyone could have written anything into, so only uuids pass. Ids
 *  outside the fence just match nothing. */
async function pinsOf(tenantId: string, userId: string): Promise<string[]> {
  const v = await getUserState(tenantId, userId, PINS);
  return Array.isArray(v) ? v.filter((x): x is string => UUID.safeParse(x).success) : [];
}

export const homeRouter = {
  /** The company's open quotations — not finished, plus the caller's pins, finished or not — each with its
   *  journey, in the page's order, and the banner's figures over the open ones. `sapUnavailable`: posted ones
   *  could not be proven now. */
  overview: portalMemberProcedure.handler(async ({ context }) => {
    const pinned = new Set(await pinsOf(context.tenantId, context.user.id));
    const { rows, sapUnavailable } = await companyJourneys(context);
    // ponytail: no row cap past companySides' — a company's open quotations are few.
    const shown = rows.filter((r) => pinned.has(r.QuotationId) || !FINISHED.includes(r.journey.next));
    shown.sort((a, b) => Number(pinned.has(b.QuotationId)) - Number(pinned.has(a.QuotationId))
      || rankOf(a.journey.next) - rankOf(b.journey.next) || b.updatedAt.getTime() - a.updatedAt.getTime());
    return {
      figures: figuresOf(rows.filter((r) => !FINISHED.includes(r.journey.next)).map((r) => r.journey.next)),
      inquiries: shown.map((r): HomeInquiry => ({
        id: r.QuotationId, docEntry: r.DocEntry, docNum: r.DocNum, numAtCard: r.NumAtCard, pinned: pinned.has(r.QuotationId),
        step: r.journey.step, next: r.journey.next, labels: r.journey.labels.map((s) => ({ key: s.key })),
        // its latest step's date: its SAP document's, else when it moved
        at: r.sapStepAt ?? r.stepAt.toISOString(), total: r.DocTotal, currency: r.DocCurrency,
      })),
      ...(sapUnavailable ? { sapUnavailable } : {}),
    };
  }),

  /** Pin or unpin one of the company's quotations for the caller alone. */
  pin: portalMemberProcedure.input(z.object({ id: z.uuid(), pinned: z.boolean() })).handler(async ({ input, context }) => {
    await assertOwn(context, input.id);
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

  /** How far SAP has taken the company's posted quotations (advanceSapSteps). The page refetches the overview
   *  when something changed. */
  progress: portalMemberProcedure.handler(async ({ context }) => {
    const { rows } = await companyJourneys(context);
    const posted = rows.filter((r) => r.DocEntry !== null).map((r) => r.QuotationId);
    return { changed: (await advanceSapSteps(context.tenantId, posted)).changed > 0 };
  }),
};
