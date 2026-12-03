import { os, ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { db, organization } from "@confire/db";
import { auth } from "../../platform/auth.ts";
import { TENANT_HEADER, tenantSlug } from "../../platform/tenant.ts";
import { allows, licenseOf, type Effective } from "@confire/db/license";
import { isInternalMember, seatOf } from "../members.ts";
import { licenseError } from "../../platform/license-fence.ts";
import { t } from "../../platform/i18n/index.ts";

export { isInternalMember, seatOf };

// The portal's procedure builders (spec §4.3). The boundary is the internal app's, one step longer:
// the supplier the request names (`x-tenant`, the page's first path segment) → this user's seat there
// (their `external` member row ⋈ its portal_company). The path picks the supplier, and one member row
// per (organization, user) leaves at most one seat there.

export interface PortalContext {
  headers: Headers;
}

// A customer never sees why SAP is out of reach (the agent's URL, a Cloudflare tunnel page, an unpaired
// agent, the service login): an outage reads as the plain words for its code. The raw error stays the
// cause, for the server log and Sentry.
const OUTAGE = {
  BAD_GATEWAY: "CODE_BAD_GATEWAY", SERVICE_UNAVAILABLE: "CODE_SERVICE_UNAVAILABLE", GATEWAY_TIMEOUT: "CODE_GATEWAY_TIMEOUT",
} as const;
export function hideOutage(e: unknown): unknown {
  if (!(e instanceof ORPCError) || !Object.hasOwn(OUTAGE, e.code)) return e;
  return new ORPCError(e.code, { message: t(OUTAGE[e.code as keyof typeof OUTAGE]), cause: e });
}

export const portalBase = os.$context<PortalContext>().use(async ({ next }) => {
  try {
    return await next();
  } catch (e) {
    throw hideOutage(e);
  }
});

/** Signed in — the one session staff and customers share, read live (no cookie cache). Signed in is
 *  not a seat: every tenant-scoped builder below joins one. */
export const portalAuthedProcedure = portalBase.use(async ({ context, next }) => {
  const data = await auth.api.getSession({ headers: context.headers, query: { disableCookieCache: true } });
  if (!data) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { session: data.session, user: data.user } });
});

/** The supplier a slug names — from `x-tenant`, or a file route's path. */
export async function tenantOf(slugValue: string | null | undefined) {
  const slug = tenantSlug(slugValue);
  if (!slug) throw new ORPCError("BAD_REQUEST", { message: t("NO_SUPPLIER") });
  const [tenant] = await db.select({ id: organization.id, slug: organization.slug, name: organization.name, logo: organization.logo })
    .from(organization).where(eq(organization.slug, slug)).limit(1);
  if (!tenant) throw new ORPCError("NOT_FOUND", { message: t("UNKNOWN_SUPPLIER") });
  return tenant;
}

/** Signed in, the request's supplier resolved, maybe no company there yet. Refuses the supplier's own
 *  staff (an internal member uses the staff app, never the portal) and a supplier without the Portal
 *  license (licensing spec §5.2). */
export const portalSessionProcedure = portalAuthedProcedure.use(async ({ context, next }) => {
  const tenant = await tenantOf(context.headers.get(TENANT_HEADER));
  if (await isInternalMember(tenant.id, context.user.id)) {
    throw new ORPCError("FORBIDDEN", { message: t("PORTAL_STAFF_REFUSED") });
  }
  const { effective } = await licenseOf(tenant.id);
  if (!allows(effective, "portal")) throw licenseError("portal");
  return next({ context: { tenantId: tenant.id, tenant, license: effective } });
});

/** The Configurator add-on, for the portal's project and model doors (the portal's own projects are
 *  configurations): over the license portalSessionProcedure read. */
export const requirePortalConfigurator = os.$context<PortalContext & { license: Effective }>().middleware(({ context, next }) => {
  if (!allows(context.license, "configurator")) throw licenseError("configurator");
  return next({});
});

/** Has a seat at a company of this supplier. */
export const portalMemberProcedure = portalSessionProcedure.use(async ({ context, next }) => {
  const seat = await seatOf(context.tenantId, context.user.id);
  if (!seat) throw new ORPCError("FORBIDDEN", { message: t("PORTAL_NO_SEAT") });
  return next({ context: seat });
});

/** Creates, edits, submits and withdraws projects; answers quotes. */
export const portalBuyerProcedure = portalMemberProcedure.use(({ context, next }) => {
  if (context.role !== "owner" && context.role !== "buyer") throw new ORPCError("FORBIDDEN", { message: t("PORTAL_BUYERS_ONLY") });
  return next({});
});

/** Invites colleagues, changes roles, removes members. */
export const portalOwnerProcedure = portalMemberProcedure.use(({ context, next }) => {
  if (context.role !== "owner") throw new ORPCError("FORBIDDEN", { message: t("PORTAL_OWNERS_ONLY") });
  return next({});
});
