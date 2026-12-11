import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { eq } from "drizzle-orm";
import { hasOpenGrant } from "@confire/db/license";
import { db, oauthClient, sapConnection } from "@confire/db";
import { auth } from "../platform/auth.ts";
import { adminProcedure, sessionProcedure, userProcedure } from "../orpc/base.ts";
import { sapConnectionExists } from "./seed-agent.ts";
import { isAdmin, oneMembership, ownedTenant } from "./onboarding.ts";
import { sapOptionalOf } from "./sap-optional.ts";
import { agentStatus, issuePairingCode } from "./agent-pairing.ts";
import { portalSeats } from "../portal/members.ts";
import { profileOf } from "../billing/invoices.ts";
import { appTenantUrl, portalTenantUrl } from "../platform/tenant.ts";
import { t } from "../platform/i18n/index.ts";
import { assertLicense } from "../platform/license-fence.ts";

// These two skip the membership join, so the license is read here (licensing spec §5.2).
async function activeOwnedTenant(userId: string): Promise<string> {
  const tenantId = await ownedTenant(userId);
  await assertLicense(tenantId, "active");
  return tenantId;
}

/** What onboarding still asks an admin (admin-panel spec §5.4): billing details, then the agent. Only a
 *  workspace still onboarding (no agent yet) is asked for billing here; an older one gets a notice. */
async function setupSteps(row: { tenantId: string; role: string }) {
  if (!isAdmin(row.role)) return { needsAgent: false, needsBilling: false };
  // A workspace that runs without SAP (CRM spec §5.3) is never sent to pairing.
  const needsAgent = !(await sapConnectionExists(row.tenantId)) && !(await sapOptionalOf(row.tenantId));
  return { needsAgent, needsBilling: needsAgent && !(await profileOf(row.tenantId)) };
}

export const sapRouter = {
  // The sign-in dispatcher's one call (/login, signed in): every place this user can go — their
  // workspace (null = no company yet; does it still need an agent?) and every supplier portal they
  // have a seat at, the one the session last worked in marked `active`. Only an owner/admin can
  // pair an agent, so a member goes straight to the workspace whether or not the row exists. The
  // URLs are built here so the browser never guesses the other app's origin.
  lobby: sessionProcedure.handler(async ({ context }) => {
    const [row, seats] = await Promise.all([oneMembership(context.user.id), portalSeats(context.user.id)]);
    const active = context.session.activeOrganizationId;
    return {
      workspace: row
        ? {
          slug: row.slug, name: row.name, url: appTenantUrl(row.slug), active: row.tenantId === active,
          ...(await setupSteps(row)),
        }
        : null,
      portals: seats.map(({ tenantId, ...s }) => ({ ...s, url: portalTenantUrl(s.slug), active: tenantId === active })),
      // Onboarding's company step needs an operator's grant (licensing spec §5.2).
      canCreate: !row && (await hasOpenGrant(context.user.email)),
    };
  }),

  // The MCP consent page (/oauth/consent, assistant spec §4.10): what a client asks for, read off the
  // query Better Auth signed — never off the browser's say-so — and the workspace it would reach (the
  // consent's reference, auth.ts). The page then answers with Better Auth's own /oauth2/consent.
  oauthConsent: sessionProcedure
    .input(z.object({ query: z.string().max(8000) }))
    .handler(async ({ input, context }) => {
      if (!(await verifyOAuthQueryParams(input.query, (await auth.$context).secret))) throw new ORPCError("BAD_REQUEST");
      const params = new URLSearchParams(input.query);
      const [client] = await db.select({ name: oauthClient.name, uri: oauthClient.uri, disabled: oauthClient.disabled })
        .from(oauthClient).where(eq(oauthClient.clientId, params.get("client_id") ?? "")).limit(1);
      if (!client || client.disabled) throw new ORPCError("NOT_FOUND");
      const row = await oneMembership(context.user.id);
      return {
        client: { name: client.name ?? params.get("client_id")!, uri: client.uri ?? null },
        scopes: (params.get("scope") ?? "").split(" ").filter(Boolean),
        workspace: row ? { name: row.name, slug: row.slug } : null,
        email: context.user.email,
      };
    }),

  // Pairing (spec 2026-10-21 §4): a one-time code the agent redeems on the SAP server, and the status
  // that turns green once SAP answers through it. Settings reaches them through the path's tenant;
  // onboarding has no workspace in its path yet, so it resolves the user's one staff workspace.
  pairingCode: adminProcedure.handler(({ context }) => issuePairingCode(context.tenantId)),
  agentStatus: adminProcedure.handler(({ context }) => agentStatus(context.tenantId)),
  // The shell's connection indicator, for every staff member: the agent's health without the pairing or
  // print-engine settings. Each read stores the agent's Beas flag too (agentStatus), so `me.beas` follows the agent.
  agentHealth: userProcedure.handler(async ({ context }) => {
    const { paired, connected, companyDb, lastOkAt, beasError, services } = await agentStatus(context.tenantId);
    // The errors themselves are Settings' (admins): the shell says only which service is down.
    return { paired, connected, companyDb, lastOkAt, beasDown: !!beasError, services };
  }),
  // Settings → SAP agent's Printing choice (print spec §5.1). Direct only while the paired agent
  // reports it set up — which an agent too old to know the engine never does — so the order is the
  // box's setup first, then this switch. The Gateway can always be chosen back.
  setPrintEngine: adminProcedure
    .input(z.object({ engine: z.enum(["gateway", "crystal"]) }))
    .handler(async ({ input, context }) => {
      if (input.engine === "crystal") {
        const s = await agentStatus(context.tenantId);
        if (!s.connected || !s.services?.print.crystal) throw new ORPCError("PRECONDITION_FAILED", { message: t("PRINT_DIRECT_NOT_SET_UP") });
      }
      await db.update(sapConnection).set({ printEngine: input.engine }).where(eq(sapConnection.tenantId, context.tenantId));
      return { engine: input.engine };
    }),
  onboardingPairingCode: sessionProcedure.handler(async ({ context }) => issuePairingCode(await activeOwnedTenant(context.user.id))),
  onboardingAgentStatus: sessionProcedure.handler(async ({ context }) => agentStatus(await activeOwnedTenant(context.user.id))),
};
