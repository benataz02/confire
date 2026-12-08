import { and, asc, eq } from "drizzle-orm";
import {
  db, canDecline, canEditRequest, canSubmit, canWithdraw, configModel, configuration, request, requestStepView,
  type DocLine, type QuotationHeader, type RequestStatus, type StepColor, type StepState,
} from "@confire/db";
import { priceLines } from "@confire/db/draft-lines";
import { pricedOf } from "../configurator/config-quote.ts";
import { fencedRequest, requestStateOf, type Actor } from "../lifecycle/lifecycle.ts";

// A request as it is read (spec 2026-12-08-requests-design.md), staff's and the portal's: Postgres only, so a down
// agent never breaks it. Its lines are SAP DocumentLines, configured ones tagged U_CF_Config, never a price stored.

export type RequestView = {
  id: string;
  /** a request is never in SAP: the shape a page shares with a quotation's view */
  posted: false;
  status: RequestStatus;
  /** the status as a tag draws it */
  stepView: { key: string; state: StepState; color: StepColor };
  header: QuotationHeader;
  lines: DocLine[];
  updatedAt: string;
  /** what the actor may do now */
  canEdit: boolean; canSubmit: boolean; canWithdraw: boolean; canDecline: boolean;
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
  return {
    id: row.id, posted: false, status: row.status, stepView: requestStepView(row.status), header: row.header, lines,
    updatedAt: row.updatedAt.toISOString(),
    canEdit: canEditRequest(row.status, turn), canSubmit: canSubmit(row.status, turn),
    canWithdraw: canWithdraw(await requestStateOf(db, row), turn), canDecline: canDecline(row.status, turn),
  };
}
