import { and, asc, eq } from "drizzle-orm";
import {
  db, answersFor, canDecline, canEditRequest, canSubmit, canWithdraw, configModel, configuration, request, requestStepView,
  type DocLine, type QuotationHeader, type RequestStatus, type StepColor, type StepState,
} from "@confire/db";
import { priceLines } from "@confire/db/draft-lines";
import { pricedOf } from "../configurator/config-quote.ts";
import { fencedRequest, requestStateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { tenantCompany } from "../sap/b1.ts";

// A request as it is read (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md §4.4), staff's
// and the portal's: Postgres only, so a down agent never breaks it. Its lines are SAP DocumentLines, configured ones
// tagged U_CF_Config, never a price stored. Once quoted, the page reads SAP's quotation live by its `docEntry`.

export type RequestView = {
  id: string;
  /** the request's own view, not SAP's quotation's: the shape a page shares with a quotation's view */
  posted: false;
  /** the SAP quotation it was posted as, in the agent's company; null before posting or for another company's */
  docEntry: number | null;
  status: RequestStatus;
  /** the status as a tag draws it */
  stepView: { key: string; state: StepState; color: StepColor };
  header: QuotationHeader;
  lines: DocLine[];
  updatedAt: string;
  /** what the actor may do now; `answers`: accepted or declined, while quoted */
  canEdit: boolean; canSubmit: boolean; canWithdraw: boolean; canDecline: boolean; answers: ("accepted" | "declined")[];
};

/** A customer's lines as it reads them: no price but an indicative model's, worked out now from the configuration
 *  (priceLines), never stored. */
async function customerLines(requestId: string, lines: DocLine[]): Promise<DocLine[]> {
  const configs = await db.select({ c: configuration, pricing: configModel.portalPricing }).from(configuration)
    .innerJoin(configModel, eq(configModel.id, configuration.modelId)).where(eq(configuration.requestId, requestId))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));
  const priced = configs.filter((r) => r.pricing === "indicative")
    .reduce((ls, { c }) => priceLines(ls, pricedOf(c, c.calculatedAt !== null && c.candidates.length > 0)), lines);
  return priced.map(({ U_CF_CalcPrice: _calc, ...l }) => l);
}

/** The request, fenced (lifecycle.ts' `fencedRequest`). Staff read its lines as stored: the create form prices its
 *  configured lines off each configuration's view. A customer reads an indicative model's figures. */
export async function requestView(tenantId: string, actor: Actor, id: string): Promise<RequestView> {
  const [found] = await db.select().from(request).where(and(eq(request.id, id), eq(request.tenantId, tenantId))).limit(1);
  const row = fencedRequest(found, actor);
  const turn = actor.side === "external" ? "client" : "staff";
  const lines = actor.side === "internal" ? row.lines as DocLine[] : await customerLines(row.id, row.lines as DocLine[]);
  const state = await requestStateOf(db, row);
  const here = row.b1DocEntry !== null && row.b1Company === await tenantCompany(tenantId);
  return {
    id: row.id, posted: false, docEntry: here ? row.b1DocEntry : null, status: row.status, stepView: requestStepView(row.status),
    header: row.header, lines, updatedAt: row.updatedAt.toISOString(),
    canEdit: canEditRequest(row.status, turn), canSubmit: canSubmit(row.status, turn),
    canWithdraw: canWithdraw(state, turn), canDecline: canDecline(row.status, turn), answers: answersFor(state),
  };
}
