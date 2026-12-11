import { ORPCError } from "@orpc/server";
import type { DocLine, QuotationHeader } from "@confire/db";
import type { Actor } from "../lifecycle/lifecycle.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { sapHeader } from "./duplicate.ts";

// A SAP quotation as it is read (spec 2026-12-11-no-quotation-table-design.md §4.4): SAP's document by DocEntry in
// the agent's company, live — Confire keeps nothing of it. Lines are SAP DocumentLines, configured ones tagged
// U_CF_Config. Where a portal customer's order stands is its request's (requests/view.ts).

export type QuotationView = {
  docEntry: number;
  docNum: number | null;
  posted: true;
  header: QuotationHeader & { DocTotal?: number; DocumentStatus?: string };
  lines: DocLine[];
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One SAP read. A customer sees it only when this very read says its CardCode is the customer's: NOT_FOUND
 *  precedes any answer. */
export async function quotationView(tenantId: string, actor: Actor, docEntry: number): Promise<QuotationView> {
  const conn = await tenantConnector(tenantId);
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry))).data as Record<string, unknown>;
  if (actor.side === "external" && (!actor.cardCode || doc.CardCode !== actor.cardCode)) throw new ORPCError("NOT_FOUND");
  const status = typeof doc.DocumentStatus === "string" ? doc.DocumentStatus : undefined;
  return {
    docEntry, docNum: num(doc.DocNum), posted: true,
    header: { ...sapHeader(doc), ...(num(doc.DocTotal) === null ? {} : { DocTotal: num(doc.DocTotal)! }), ...(status ? { DocumentStatus: status } : {}) },
    lines: (doc.DocumentLines as DocLine[] | undefined) ?? [],
  };
}
