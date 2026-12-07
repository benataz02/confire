import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import {
  db, configModel, configuration, movesFor, quotation, SAP_MADE,
  type DocLine, type Quotation, type QuotationHeader, type StepKey,
} from "@confire/db";
import { priceLines } from "@confire/db/draft-lines";
import { pricedOf } from "../configurator/config-quote.ts";
import { fenced, lifecycleFor, listFieldsOf, stateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { refreshListFields } from "../lifecycle/walk.ts";
import { stepViewOf, type StepView } from "../lifecycle/lifecycle-sql.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { sapHeader } from "./drafts.ts";
import { t } from "../platform/i18n/index.ts";

// The one shape a quotation is read in (spec 2026-12-07-configure-lines-design.md §5.2), for a portal draft and a
// posted quotation alike: before posting the customer's draft — Postgres only, so a down agent never breaks
// drafting — and SAP's document after. Lines are SAP DocumentLines either way, configured ones tagged U_CF_Config.

/** A quotation by its Confire id, or a SAP quotation by its DocEntry in the agent's company: what every procedure
 *  on one quotation takes, staff's and the portal's. */
export const refZ = <S extends z.ZodRawShape>(shape: S) =>
  z.object({ id: z.uuid().optional(), docEntry: z.number().int().positive().optional(), ...shape })
    .refine((r) => { const x = r as { id?: string; docEntry?: number }; return (x.id === undefined) !== (x.docEntry === undefined); }, "id or docEntry, one of them");
export type QuotationRef = { id: string } | { docEntry: number };
export const refOf = (r: { id?: string; docEntry?: number }): QuotationRef => (r.id !== undefined ? { id: r.id } : { docEntry: r.docEntry! });

export type QuotationView = {
  /** Confire's side; null for a SAP-made quotation nothing in Confire has needed one for yet */
  id: string | null;
  docEntry: number | null;
  docNum: number | null;
  posted: boolean;
  header: QuotationHeader & { DocTotal?: number; DocumentStatus?: string };
  lines: DocLine[];
  step: string | null;
  clientPrivate: boolean;
  fromPortal: boolean;
  updatedAt: string | null;
  /** the answers the actor may give now (movesFor) */
  moves: StepKey[];
  /** the step as a tag draws it: a SAP-made quotation with no side stands at quoted */
  stepView: StepView;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A customer's draft lines as it reads them: no price but an indicative model's, worked out now from the
 *  configuration (priceLines), never stored. */
async function customerLines(quotationId: string, lines: DocLine[]): Promise<DocLine[]> {
  const configs = await db.select({ c: configuration, pricing: configModel.portalPricing }).from(configuration)
    .innerJoin(configModel, eq(configModel.id, configuration.modelId)).where(eq(configuration.quotationId, quotationId))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));
  const priced = configs.filter((r) => r.pricing === "indicative")
    .reduce((ls, { c }) => priceLines(ls, pricedOf(c, c.calculatedAt !== null && c.candidates.length > 0)), lines);
  return priced.map(({ U_CF_CalcPrice: _calc, ...l }) => l);
}

/** What the actor may answer from here, and where the quotation stands. A SAP-made quotation with no side yet is
 *  judged as one at `quoted`, where its side starts: nobody answers it. */
async function stepOf(tenantId: string, side: Quotation | undefined, actor: Actor) {
  const state = side ? await stateOf(db, side) : SAP_MADE;
  const lc = await lifecycleFor(db, tenantId, state);
  return { moves: movesFor(lc, state, actor.side === "external" ? "client" : "staff"), stepView: stepViewOf(state) };
}

/**
 * The quotation as it is read. A draft: no SAP call. A posted one (by its side's id, or by DocEntry in the
 * agent's company): one SAP read, the list fields refreshed off it. The fence is lifecycle.ts' `fenced`; a customer
 * proves a posted quotation is theirs by the CardCode this very read returned, and NOT_FOUND precedes any answer.
 */
export async function quotationView(
  tenantId: string, actor: Actor, ref: QuotationRef, o: { prices?: "all" | "indicative" } = {},
): Promise<QuotationView> {
  const prices = o.prices ?? "all";
  let side: Quotation | undefined;
  if ("id" in ref) {
    [side] = await db.select().from(quotation).where(and(eq(quotation.id, ref.id), eq(quotation.tenantId, tenantId))).limit(1);
    if (!side) throw new ORPCError("NOT_FOUND");
  }
  const common = async (s: Quotation) => ({
    id: s.id, step: s.step, clientPrivate: s.clientPrivate, fromPortal: s.fromPortal, updatedAt: s.updatedAt.toISOString(),
    ...(await stepOf(tenantId, s, actor)),
  });

  if (side?.draft) {
    fenced(side, actor);
    // A draft stores no price: staff's create form prices its configured lines off each configuration's view.
    const lines = prices === "all" ? side.draft.lines : await customerLines(side.id, side.draft.lines);
    return { ...(await common(side)), docEntry: null, docNum: null, posted: false, header: side.draft.header, lines };
  }

  const conn = await tenantConnector(tenantId);
  if (side && side.b1Company !== conn.companyDb) {
    // Fenced before the company is named: a customer cannot prove a quotation SAP cannot read is theirs.
    if (actor.side === "external") throw new ORPCError("NOT_FOUND");
    fenced(side, actor);
    throw new ORPCError("CONFLICT", { message: t("QUOTATION_OTHER_COMPANY", side.b1Company ?? "?") });
  }
  const docEntry = side ? side.b1DocEntry! : (ref as { docEntry: number }).docEntry;
  if (!side && conn.companyDb) {
    [side] = await db.select().from(quotation).where(and(
      eq(quotation.tenantId, tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry),
    )).limit(1);
  }
  const res = await viaB1(() => conn.b1.readEntity("Quotations", docEntry));
  const doc = res.data as Record<string, unknown>;
  const cardCode = typeof doc.CardCode === "string" ? doc.CardCode : undefined;
  if (side) fenced(side, actor, cardCode);
  else if (actor.side === "external" && (!actor.cardCode || cardCode !== actor.cardCode)) throw new ORPCError("NOT_FOUND");
  if (side) await refreshListFields(side, listFieldsOf(doc));

  const status = typeof doc.DocumentStatus === "string" ? doc.DocumentStatus : undefined;
  return {
    ...(side ? await common(side) : {
      id: null, step: null, clientPrivate: false, fromPortal: false, updatedAt: null,
      ...(await stepOf(tenantId, undefined, actor)),
    }),
    docEntry, docNum: num(doc.DocNum), posted: true,
    header: { ...sapHeader(doc), ...(num(doc.DocTotal) === null ? {} : { DocTotal: num(doc.DocTotal)! }), ...(status ? { DocumentStatus: status } : {}) },
    lines: (doc.DocumentLines as DocLine[] | undefined) ?? [],
  };
}
