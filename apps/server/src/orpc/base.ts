import { os, ORPCError } from "@orpc/server";
import { and, eq, notInArray } from "drizzle-orm";
import { db, EXTERNAL_ROLES, license, member, organization, user } from "@confire/db";
import { allows, effectiveLicense, type Addon, type Effective } from "@confire/db/license";
import { auth } from "../platform/auth.ts";
import { TENANT_HEADER, tenantSlug } from "../platform/tenant.ts";
import { t } from "../platform/i18n/index.ts";
import { licenseError } from "../platform/license-fence.ts";
import { accessOf, assertSap } from "../access/sap-access.ts";
import type { SapAccess } from "@confire/db";

// Initial context provided by the Hono adapter on every request.
export interface InitialContext {
  headers: Headers;
  /** Set only by the assistant's chat when its tools call a procedure (tools.ts `procedureTool`):
   *  the thread the call runs in. The RPC and OpenAPI handlers never fill it from a request, so a
   *  browser cannot set it. b1.write/b1.copy read it for auto mode's client-content exception. */
  assistantThreadId?: string;
  /** Set only by the chat with assistantThreadId: its run has read something a client wrote (a
   *  request's comments, entries or name) — auto mode's exception, like a client's files. */
  assistantClientContent?: boolean;
  /** Set only by the MCP route (mcp.ts) once Better Auth has verified the bearer token: the token's
   *  user. Like assistantThreadId, no handler fills it from a request, so a cookie or header cannot. */
  mcpUserId?: string;
}

export const base = os.$context<InitialContext>();

// --- Layer 1: human user via Better Auth session ---
const requireSession = base.middleware(async ({ context, next }) => {
  // Cookie cache is a signed snapshot, not a pointer at the row — a deleted or expired
  // session would otherwise stay valid for session.cookieCache.maxAge. Same as Better Auth's
  // sensitiveSessionMiddleware: the tenant boundary is a live read.
  const data = await auth.api.getSession({
    headers: context.headers,
    query: { disableCookieCache: true },
  });
  if (!data) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { session: data.session, user: data.user } });
});

/** The user behind a workspace call: the MCP token's (read live, so a deleted user is refused at
 *  once), otherwise the cookie session's. Only userProcedure takes a token: `me`, the lobby and setup
 *  (sessionProcedure) are the browser's and keep requireSession. */
const requireUser = base.middleware(async ({ context, next }) => {
  if (context.mcpUserId) {
    const [row] = await db.select().from(user).where(eq(user.id, context.mcpUserId)).limit(1);
    if (!row) throw new ORPCError("UNAUTHORIZED");
    return next({ context: { user: row, sessionId: undefined as string | undefined } });
  }
  const data = await auth.api.getSession({ headers: context.headers, query: { disableCookieCache: true } });
  if (!data) throw new ORPCError("UNAUTHORIZED");
  // The session rides along for what is about the browser rather than the user: the bell's markSeen.
  return next({ context: { user: data.user, sessionId: data.session.id as string | undefined } });
});

/** The workspace a request names (its `x-tenant`: the page's first path segment, tenant.ts), gated by
 *  this user's staff membership — the tenant boundary. A supplier's customer (a `portal_*` role) is a member
 *  of the organization too, and is refused here like a stranger. The license row rides along (left join, null
 *  without one) so the license costs no query of its own. */
export async function membershipOf(slugValue: string | null | undefined, userId: string) {
  const slug = tenantSlug(slugValue);
  if (!slug) throw new ORPCError("BAD_REQUEST", { message: t("NO_WORKSPACE") });
  const [row] = await db
    .select({ tenantId: organization.id, slug: organization.slug, role: member.role, memberId: member.id, licenseRow: license })
    .from(organization)
    .innerJoin(member, eq(member.organizationId, organization.id))
    .leftJoin(license, eq(license.tenantId, organization.id))
    .where(and(eq(organization.slug, slug), eq(member.userId, userId), notInArray(member.role, EXTERNAL_ROLES)))
    .limit(1);
  if (!row) throw new ORPCError("FORBIDDEN", { message: t("NOT_A_MEMBER") });
  return row;
}

/**
 * Procedures a signed-in user calls, scoped to the workspace the request names. The membership
 * join is the tenant boundary: a forged `x-tenant` can only ever select an org the user is already
 * staff of. No license check: only what an inactive workspace keeps (billing) builds on it directly.
 */
export const pendingProcedure = base.use(requireUser).use(async ({ context, next }) => {
  const row = await membershipOf(context.headers.get(TENANT_HEADER), context.user.id);
  // The slug rides along for what is scoped by it rather than by id: a tenant visual's `tenants`.
  // The SAP access is read at most once per call, and only by a procedure that asks (the closure holds the promise).
  let access: Promise<SapAccess> | undefined;
  const sapAccess = () => (access ??= accessOf(row.tenantId, row.memberId, row.role));
  return next({ context: { tenantId: row.tenantId, tenantSlug: row.slug, role: row.role, userId: context.user.id, memberId: row.memberId, sapAccess, license: effectiveLicense(row.licenseRow) } });
});

/** The admin check, named so a caller (the assistant's tool list) can tell an admin procedure. */
export const requireAdmin = base.$context<InitialContext & { role: string }>().middleware(({ context, next }) => {
  if (context.role !== "admin" && context.role !== "owner") {
    throw new ORPCError("FORBIDDEN", { message: t("ADMINS_ONLY") });
  }
  return next({});
});

/** The SAP access check on one entity set: `.input(…).use(requireSap("read").adaptInput((i) => i.entity))`. */
export const requireSap = (level: "read" | "write") =>
  base.$context<InitialContext & { sapAccess: () => Promise<SapAccess> }>().middleware(async ({ context, next }, entity: string) => {
    await assertSap(context, level, entity);
    return next({});
  });

/** An inactive workspace's admins: Settings → Billing (licensing spec §5.2). */
export const pendingAdminProcedure = pendingProcedure.use(requireAdmin);

/** Every staff procedure: an active workspace (or one in demo); refused with licenseError("active"). */
export const userProcedure = pendingProcedure.use(({ context, next }) => {
  if (!context.license.active) throw licenseError("active");
  return next({});
});

/** Like userProcedure, but only org admins/owners — gates Settings (not a member's own
 *  notifications), the model builder and portal invitations. The SAP pages are userProcedure. */
export const adminProcedure = userProcedure.use(requireAdmin);

/** An add-on check over the license the membership join read (licensing spec §5.2). */
export const requireLicense = (need: Addon | "requests") =>
  base.$context<InitialContext & { license: Effective }>().middleware(({ context, next }) => {
    if (!allows(context.license, need)) throw licenseError(need);
    return next({});
  });

/** Configurator: configurations, models, masterdata, the timeline. */
export const configuratorProcedure = userProcedure.use(requireLicense("configurator"));
export const configuratorAdminProcedure = configuratorProcedure.use(requireAdmin);
/** Portal: invitations, companies, portal settings. */
export const portalStaffProcedure = userProcedure.use(requireLicense("portal"));
export const portalStaffAdminProcedure = portalStaffProcedure.use(requireAdmin);
/** Clients' requests: both add-ons. */
export const requestsProcedure = userProcedure.use(requireLicense("requests"));

/** Whether the CRM is on in this workspace (CRM spec 2026-11-23 §5.3): built as a tenant feature, switched
 *  on for the one workspace SALES_WORKSPACE names (the demo form's sales workspace too).
 *  ponytail: one workspace by env; a per-workspace operator switch beside sapOptional when tenants get it. */
export const crmEnabled = (slug: string): boolean => {
  const sales = process.env.SALES_WORKSPACE || "";
  return !!sales && slug === sales;
};

const requireCrm = base.$context<InitialContext & { tenantSlug: string }>().middleware(({ context, next }) => {
  if (!crmEnabled(context.tenantSlug)) throw new ORPCError("FORBIDDEN", { message: t("CRM_OFF") });
  return next({});
});

/** Staff of the CRM's workspace: every CRM procedure. */
export const crmProcedure = userProcedure.use(requireCrm);
/** Its admins/owners: pipelines. */
export const crmAdminProcedure = crmProcedure.use(requireAdmin);

/** Session only: the sign-in host's calls (no workspace yet), and `me`. */
export const sessionProcedure = base.use(requireSession);
