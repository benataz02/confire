import { ORPCError } from "@orpc/server";
import { and, eq, notInArray } from "drizzle-orm";
import { db, EXTERNAL_ROLES, member, organization } from "@confire/db";

// Onboarding's tenant, outside a router: workspace setup asks it in two (sap/router.ts for the agent,
// billing/router.ts for the billing details).

/** Workspace setup has no workspace in its path — the user's one staff membership is the tenant.
 *  Customer seats are members too, and never count (auth.ts' organizationLimit). */
export async function oneMembership(userId: string) {
  const [row] = await db
    .select({ tenantId: organization.id, slug: organization.slug, name: organization.name, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), notInArray(member.role, EXTERNAL_ROLES)))
    .limit(1);
  return row;
}

export const isAdmin = (role: string) => role === "owner" || role === "admin";

/** Onboarding's tenant: the user's one staff workspace, which they must own or administer. */
export async function ownedTenant(userId: string): Promise<string> {
  const row = await oneMembership(userId);
  if (!row || !isAdmin(row.role)) throw new ORPCError("FORBIDDEN");
  return row.tenantId;
}
