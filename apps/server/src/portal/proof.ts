import { ORPCError } from "@orpc/server";
import type { Actor } from "../lifecycle/lifecycle.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";

// The customer's proof that a SAP quotation is its company's (no-quotation-table spec §4.4): a live SAP read of its
// CardCode. The portal's procedures fence on it alike. A request needs none: its CardCode is locked (lifecycle.ts
// fencedRequest). A module of its own, not a router's: no feature imports another's procedures.

export type Seat = { tenantId: string; cardCode: string; user: { id: string } };
export const actorOf = (c: Seat): Actor => ({ userId: c.user.id, side: "external", cardCode: c.cardCode });

/** SAP quotation `docEntry` is the seat's company's, or NOT_FOUND: one SAP read in the agent's company. `company`:
 *  the one a pointer names; another than the agent's (its DocEntry names a stranger's document here) is NOT_FOUND
 *  before any read. */
export async function proveQuotation(c: Seat, company: string | null, docEntry: number): Promise<void> {
  const conn = await tenantConnector(c.tenantId);
  if (company !== null && company !== conn.companyDb) throw new ORPCError("NOT_FOUND");
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry, { select: ["CardCode"] }))).data as Record<string, unknown>;
  if (doc.CardCode !== c.cardCode) throw new ORPCError("NOT_FOUND");
}
