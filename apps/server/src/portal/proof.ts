import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { db, quotation, type Quotation } from "@confire/db";
import { fenced, type Actor } from "../lifecycle/lifecycle.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import type { QuotationRef } from "../quotations/view.ts";

// The customer's proof that a quotation is its company's (quotations spec §5.7): the portal's procedures
// (orpc/quotations.ts, orpc/home.ts) and the portal's file downloads (files/files.ts) fence on it alike. A module of
// its own, not a router's: no feature imports another's procedures.

export type Seat = { tenantId: string; cardCode: string; user: { id: string } };
export const actorOf = (c: Seat): Actor => ({ userId: c.user.id, side: "external", cardCode: c.cardCode });

/**
 * A quotation the customer may see, and `proven`: SAP's CardCode for a posted one, read now — what lifecycle.ts
 * takes as the customer's proof. A draft: fenced on its locked CardCode, no SAP call. A posted one (by its side or
 * by DocEntry): one SAP read in the agent's company; another company's, a DocEntry SAP lacks, or a side posted in
 * another SAP company is NOT_FOUND alike. `side`: undefined for a SAP quotation Confire has no side of yet.
 */
export async function proof(c: Seat, ref: QuotationRef): Promise<{ side: Quotation | undefined; proven: string | undefined }> {
  const actor = actorOf(c);
  let side: Quotation | undefined;
  if ("id" in ref) {
    [side] = await db.select().from(quotation).where(and(eq(quotation.id, ref.id), eq(quotation.tenantId, c.tenantId))).limit(1);
    if (!side || side.b1DocEntry === null) return { side: fenced(side, actor), proven: undefined };
  }
  const conn = await tenantConnector(c.tenantId);
  if (side && side.b1Company !== conn.companyDb) throw new ORPCError("NOT_FOUND");
  const docEntry = side ? side.b1DocEntry! : (ref as { docEntry: number }).docEntry;
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry, { select: ["CardCode"] }))).data as Record<string, unknown>;
  if (doc.CardCode !== c.cardCode) throw new ORPCError("NOT_FOUND");
  if (!side && conn.companyDb) {
    [side] = await db.select().from(quotation).where(and(
      eq(quotation.tenantId, c.tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry),
    )).limit(1);
  }
  return { side: side && fenced(side, actor, c.cardCode), proven: c.cardCode };
}

/** Whether `id` is one of the company's quotations: its draft, or a side SAP proves (proof). */
export const assertOwn = (c: Seat, id: string) => proof(c, { id });
