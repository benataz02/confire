import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins/organization";
import { admin } from "better-auth/plugins/admin";
import {
  adminAc as platformAdminAc, defaultStatements as platformStatements, userAc as platformUserAc,
} from "better-auth/plugins/admin/access";
import { jwt } from "better-auth/plugins/jwt";
import { multiSession } from "better-auth/plugins/multi-session";
import { mcp } from "@better-auth/mcp";
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, memberAc, ownerAc } from "better-auth/plugins/organization/access";
import { and, eq, inArray, isNull, lt, not, notInArray, or, sql } from "drizzle-orm";
import { db } from "@confire/db/client";
import * as schema from "@confire/db/schema";
import { EXTERNAL_ROLES } from "@confire/db/schema";
import { applyGrant, hasOpenGrant } from "@confire/db/license";
import { PreferencesZ } from "@confire/db/preferences";
import { adminUrl, authUrl, cookieDomain, mcpUrl, portalUrl, tenantSlug } from "./tenant.ts";
import { authMail } from "./auth-mail.tsx";
import { t } from "./i18n/index.ts";
import { seedViews } from "../views/ui-views.ts";
import { seedPipeline } from "../crm/pipelines.ts";

/** The web's SLUG_RE is UX; this is the gate. Better Auth takes any non-empty slug, and one the path
 *  rule cannot hand back is a workspace no URL can ever reach — with a one-workspace limit and
 *  deletion off, its owner could not start over. */
const assertSlug = (slug: string | undefined) => {
  if (slug !== undefined && tenantSlug(slug) !== slug) {
    throw new APIError("BAD_REQUEST", { message: t("WORKSPACE_URL_INVALID") });
  }
};

/** Spec D5/§4.4: in multi-tenant Entra apps the `email` claim is not verified, so a Microsoft email
 *  counts as verified only on the optional `xms_edov` claim (the app registration has to emit it).
 *  Spread after Better Auth's own value, so it can change emailVerified — never the `oid` identity. */
export const microsoftEmailVerified = (profile: Record<string, unknown>): boolean =>
  profile.xms_edov === true || profile.xms_edov === "1" || profile.xms_edov === 1 || profile.xms_edov === "true";

/** The tenant every personal Microsoft account (outlook.com, or any address made into one) signs in from. */
const MSA_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

/** An organisation vouches for this ID token's address: Google Workspace (`hd`), or a Microsoft work or
 *  school tenant that verified the email's domain. A personal Google or Microsoft account can be made
 *  on any address, so it never counts. */
export const isWorkAccount = (providerId: string, claims: Record<string, unknown>): boolean =>
  providerId === "google" ? typeof claims.hd === "string" && claims.email_verified === true
  : providerId === "microsoft" ? typeof claims.tid === "string" && claims.tid !== MSA_TENANT && microsoftEmailVerified(claims)
  : false;

/** The claims of the user's stored Google and Microsoft ID tokens — as the provider sent them, replaced
 *  on every sign-in (updateAccountOnSignIn). A token that does not parse is left out. */
async function idTokenClaims(userId: string): Promise<{ providerId: string; claims: Record<string, unknown> }[]> {
  const rows = await db.select({ providerId: schema.account.providerId, idToken: schema.account.idToken })
    .from(schema.account)
    .where(and(eq(schema.account.userId, userId), inArray(schema.account.providerId, ["google", "microsoft"])));
  return rows.flatMap((r) => {
    try {
      return [{ providerId: r.providerId, claims: JSON.parse(Buffer.from(r.idToken!.split(".")[1]!, "base64url").toString("utf8")) }];
    } catch {
      return [];
    }
  });
}

/** Whether the user signs in with a work account (isWorkAccount) on `email`. */
export async function hasWorkAccount(userId: string, email: string): Promise<boolean> {
  return (await idTokenClaims(userId))
    .some(({ providerId, claims }) => String(claims.email).toLowerCase() === email.toLowerCase() && isWorkAccount(providerId, claims));
}

/** Whether the user's Google sign-in is a Google Workspace account on `email`'s own domain (`hd`): the
 *  admin panel's second factor is that Workspace's 2-Step Verification (spec 2026-11-16 §5.2). */
async function isWorkspaceSignIn(userId: string, email: string): Promise<boolean> {
  const domain = email.toLowerCase().split("@")[1];
  return (await idTokenClaims(userId)).some(({ providerId, claims }) =>
    providerId === "google" && isWorkAccount("google", claims)
    && String(claims.email).toLowerCase() === email.toLowerCase() && claims.hd === domain);
}

const mail = authMail();

/** The browser calls only these two organization endpoints (workspace setup). Every other one is off:
 *  they treat every member as a peer, so a supplier's customer — a `portal_*` member — could list the
 *  supplier's staff and every other customer (`list-members`, `get-full-organization`), and an admin
 *  could turn a customer into staff (`update-member-role`). Confire's own procedures write members
 *  (portal/members.ts) and pick the organization (the path), so nothing is lost. Computed from the
 *  plugin, so an endpoint a Better Auth upgrade adds starts off too. */
const BROWSER_ORG_PATHS = new Set(["/organization/create", "/organization/check-slug"]);

// Better Auth's own three roles, unchanged, plus the customer's.
const ac = createAccessControl(defaultStatements);

const orgPlugin = organization({
  ac,
  roles: {
    owner: ac.newRole(ownerAc.statements),
    admin: ac.newRole(adminAc.statements),
    member: ac.newRole(memberAc.statements),
    // A supplier's customer (spec 2026-10-19-path-tenancy-design.md): a member of the supplier's
    // organization whose role is its role in its company (`portal_owner`/`_buyer`/`_viewer`), refused
    // by every internal procedure, with no permission on any org endpoint. Its company is `cardCode`.
    ...Object.fromEntries(EXTERNAL_ROLES.map((r) => [r, ac.newRole({})])),
  },
  schema: {
    member: {
      additionalFields: {
        // The company's CardCode: a company is (organization, CardCode), so this row's organizationId
        // completes the key — never match a CardCode without it. No FK: the generated schema cannot
        // carry one, and nothing deletes a company (§4.2). portal/members.ts is the only writer.
        cardCode: { type: "string", required: false, input: false },
      },
    },
    // A portal invitation is Better Auth's own row with the seat it will become: a `portal_*` role and
    // cardCode (null = a new client, set by its onboarding submit). It joins the supplier's
    // organization (organizationId) and never creates one. Better Auth's accept is off — it inserts
    // the member bare, before a new client has a company, and never checks an existing membership — so
    // portal/members.ts writes and accepts these rows (addPortalMember). Accepting one always registers
    // the invitee's domain to the company (claimDomain): who may then auto-join is onboarding.join's.
    invitation: {
      additionalFields: {
        cardCode: { type: "string", required: false, input: false },
        // The SAP language (UserLanguages.Code) its mail went out in: the company's, or for a new
        // client the inviter's app language — which onboarding submit also gives the new lead.
        languageCode: { type: "number", required: false, input: false },
      },
    },
  },
  // Staff of one workspace at most — there is no workspace picker in the app — but a customer of any
  // number of suppliers, so the count is of staff rows only. True = the limit is reached.
  organizationLimit: async (user) => {
    const [staff] = await db.select({ id: schema.member.id }).from(schema.member)
      .where(and(eq(schema.member.userId, user.id), notInArray(schema.member.role, EXTERNAL_ROLES))).limit(1);
    return !!staff;
  },
  // No UI deletes a company, and nothing references organization.id by FK — a delete through
  // /organization/delete would orphan every tenant_id row and free the slug. Off until a real
  // offboarding flow exists to clean those up.
  disableOrganizationDeletion: true,
  // Update too: the endpoint is off, but auth.api.updateOrganization is not, and a slug is a URL.
  organizationHooks: {
    // No workspace without an operator's grant (licensing spec §5.2): this hook is the one place a
    // workspace is born, the create endpoint and auth.api.createOrganization alike.
    beforeCreateOrganization: async ({ organization, user }) => {
      assertSlug(organization.slug);
      if (!(await hasOpenGrant(user.email))) throw new APIError("FORBIDDEN", { message: t("NO_GRANT") });
    },
    beforeUpdateOrganization: async ({ organization }) => assertSlug(organization.slug),
    // The lists' shared views (ui-views.ts' SEEDED_VIEWS), the creator their author; the CRM's default
    // deal pipeline (read only where the CRM is on, CRM spec §5.3).
    afterCreateOrganization: async ({ organization, user }) => {
      await applyGrant(organization.id, user.email);
      await seedViews(organization.id, user.id);
      await seedPipeline(organization.id);
    },
  },
});

/** The organization a user is staff of — at most one (organizationLimit) — or undefined. */
async function staffOrgOf(userId: string): Promise<string | undefined> {
  const [row] = await db.select({ id: schema.member.organizationId }).from(schema.member)
    .where(and(eq(schema.member.userId, userId), notInArray(schema.member.role, EXTERNAL_ROLES))).limit(1);
  return row?.id;
}

/** The platform role (`user.role`) of Confire's own operators — the admin panel's (spec
 *  2026-11-16-admin-panel-design.md §5.2). Not "admin": that is a workspace role (`member.role`). */
export const OPERATOR = "operator";

const platformAc = createAccessControl(platformStatements);

// Better Auth's admin plugin, for the panel's account management (list, create, ban, set a password,
// revoke sessions, impersonate). `operator` is the plugin's admin role without `set-role`: ADMIN_EMAILS
// is the only way to become one (syncOperators), and that permission gates every way the plugin sets a
// role — /admin/set-role, /admin/update-user's `data.role`, /admin/create-user's `role` (verified in
// 1.7.15's source) — so a role the panel set could not silently vanish at the next restart.
const adminPlugin = admin({
  ac: platformAc,
  roles: {
    user: platformUserAc,
    operator: platformAc.newRole({
      user: platformAdminAc.statements.user.filter((p) => p !== "set-role"),
      session: [...platformAdminAc.statements.session],
    }),
  },
  adminRoles: [OPERATOR],
});

/** The social provider a new session comes from, or null: an OAuth callback (`/callback/:id`), or a
 *  social sign-in with an ID token, which makes its session at once. Password, verification-link and
 *  impersonation sessions get none. Over HTTP `path` is the concrete path, through auth.api the pattern. */
export function signInProviderOf(
  ctx: { path?: string; params?: Record<string, string | undefined>; body?: unknown } | null | undefined,
): string | null {
  if (ctx?.path?.startsWith("/callback/")) return ctx.params?.id ?? null;
  const body = ctx?.body as { provider?: unknown; idToken?: unknown } | undefined;
  if (ctx?.path === "/sign-in/social" && body?.idToken && typeof body.provider === "string") return body.provider;
  return null;
}

/** `ADMIN_EMAILS` (comma-separated) as addresses: trimmed, lower-cased, empties dropped. */
export const adminEmails = (raw: string | undefined = process.env.ADMIN_EMAILS): string[] =>
  (raw || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

/** Makes exactly the verified users with these addresses operators — the only way to become one —
 *  and every other operator a plain user again. The server runs it at startup (index.ts); no user ids
 *  in configuration, as they differ between databases. */
export async function syncOperators(emails: string[]): Promise<void> {
  const listed = and(inArray(sql`lower(${schema.user.email})`, emails), eq(schema.user.emailVerified, true))!;
  await db.transaction(async (tx) => {
    await tx.update(schema.user).set({ role: OPERATOR }).where(listed);
    await tx.update(schema.user).set({ role: "user" }).where(and(eq(schema.user.role, OPERATOR), not(listed)));
  });
}

/** Why a session may not use the admin panel, or null when it may (spec 2026-11-16 §5.2): signed in;
 *  an operator, not banned, not an impersonation; and signed in with Google Workspace on the operator's
 *  own domain — a password session of an operator is "google", told to sign in that way. The panel's
 *  procedures (admin/orpc/base.ts) and the admin plugin's endpoints (hooks.before below) both ask. */
export type OperatorDenial = "unauthorized" | "forbidden" | "google";
export async function operatorDenial(data: {
  session: { impersonatedBy?: string | null; signInProvider?: string | null };
  user: { id: string; email: string; role?: string | null; banned?: boolean | null };
} | null): Promise<OperatorDenial | null> {
  if (!data) return "unauthorized";
  if (data.user.role !== OPERATOR || data.user.banned || data.session.impersonatedBy) return "forbidden";
  if (data.session.signInProvider !== "google" || !(await isWorkspaceSignIn(data.user.id, data.user.email))) return "google";
  return null;
}

/** The token claim naming the workspace an MCP token is for (spec §4.10). */
export const TENANT_CLAIM = "tenant";

// The MCP authorization server (assistant spec §4.10): Claude or ChatGPT signs in as the user over
// OAuth and gets a JWT bound to `mcpUrl`. The workspace is the consent's reference — the user's one
// staff membership — written into the token, so a token is one workspace's and a consent is stored per
// workspace. mcp.ts still joins the membership live on every call.
const mcpPlugin = mcp({
  resource: mcpUrl,
  loginPage: "/login",
  consentPage: "/oauth/consent",
  // Every authorization with a live session stops on /oauth/account ("Continue as …" or "Use another
  // account"): without it a stored consent sends the code straight back as whoever is signed in. Better
  // Auth asks only on /oauth2/authorize itself, never after a sign-in or /oauth2/continue, so no loop.
  selectAccount: { page: "/oauth/account", shouldRedirect: () => true },
  // Open dynamic registration: what Claude and ChatGPT use. Every client is public (PKCE) and every
  // grant is the user's click on the consent page. "infer" registers CLI clients (Claude Code's
  // localhost callback) as native instead of refusing them.
  // ponytail: no CIMD — it makes this server fetch an address a client names; add @better-auth/cimd
  // with an SSRF-safe transport when a client requires it.
  allowDynamicClientRegistration: true,
  allowUnauthenticatedClientRegistration: true,
  clientRegistrationDefaultApplicationType: "infer",
  postLogin: {
    // ponytail: one workspace per staff user, so there is nothing to pick; a workspace picker here when
    // a user can be staff of two.
    page: "/login",
    shouldRedirect: () => false,
    // Refused before any token exists: a customer (portal_* only) or someone with no workspace.
    consentReferenceId: async ({ user }) => {
      const org = await staffOrgOf(user.id);
      if (!org) throw new APIError("FORBIDDEN", { error: "access_denied", error_description: t("NOT_A_MEMBER") });
      return org;
    },
  },
  customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [TENANT_CLAIM]: referenceId } : {}),
});

// The one Better Auth instance, for staff and customers alike. Both processes mount it on /api/auth;
// the tenant boundary is not the session but the membership join behind it (orpc/base.ts staff,
// portal/orpc/base.ts customers). The secret comes from BETTER_AUTH_SECRET, which Better Auth reads
// itself.
export const auth = betterAuth({
  // The staff app's origin, which is also the sign-in host: OAuth callbacks and every mailed link.
  // From DOMAIN (tenant.ts), so Better Auth needs no BETTER_AUTH_URL of its own.
  baseURL: authUrl,
  database: drizzleAdapter(db, { provider: "pg", schema }),
  // Default min length (8) on purpose: there is no dev/prod branch here, so a dev-only floor ships.
  // Sign-in never checks length, so an existing shorter dev password still logs in.
  emailAndPassword: {
    enabled: true,
    // Spec D13: a mailer exists, so an address has to be proven before it signs in. Sign-up then
    // returns no session, and every sign-in of an unverified account is refused (EMAIL_NOT_VERIFIED).
    // Existing unverified accounts are not grandfathered: sendOnSignIn mails them a fresh link.
    requireEmailVerification: true,
    sendResetPassword: mail.sendResetPassword,
    // A reset is what someone does when a session may be in the wrong hands.
    revokeSessionsOnPasswordReset: true,
  },
  emailVerification: {
    sendVerificationEmail: mail.sendVerificationEmail,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
  },
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      mapProfileToUser: (profile) => ({ givenName: profile.given_name, familyName: profile.family_name }),
    },
    microsoft: {
      clientId: process.env.MICROSOFT_CLIENT_ID ?? "",
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET ?? "",
      // given_name/family_name come only when the app registration emits them as optional claims.
      mapProfileToUser: (profile) => ({
        emailVerified: microsoftEmailVerified(profile as unknown as Record<string, unknown>),
        givenName: profile.given_name, familyName: profile.family_name,
      }),
    },
  },
  // multiSession: up to 5 accounts signed in in one browser (a `_multi-` cookie each, on the same domain as
  // the session cookie); the shells' user menus switch between them. The active one is still the one
  // session_token cookie, so it is the same account on both hosts. signOut ends all of them.
  plugins: [orgPlugin, adminPlugin, jwt(), mcpPlugin, multiSession()],
  disabledPaths: Object.values(orgPlugin.endpoints)
    .map((e) => e.path)
    .filter((p): p is string => !!p && !BROWSER_ORG_PATHS.has(p)),
  // Off: a signed session_data cookie would keep a deleted/expired row "valid" for maxAge,
  // and login's getSession would bounce the 401 interceptor back to the tenant. readSession also
  // passes disableCookieCache so a future re-enable cannot paper over the tenant boundary.
  user: {
    // Settings' email field: the current inbox approves, then the new address confirms (Better Auth
    // mails that one through sendVerificationEmail); the address changes on that second click.
    changeEmail: { enabled: true, sendChangeEmailConfirmation: mail.sendChangeEmailConfirmation },
    additionalFields: {
      // The name's parts, as the OIDC claims given_name/family_name: `name` stays the full name every
      // page shows. Filled by a Google/Microsoft sign-up and by Settings, which writes all three.
      givenName: { type: "string", required: false, input: true },
      familyName: { type: "string", required: false, input: true },
      // The person's own settings (theme, language, region, time format), written by the Settings
      // dialog of both apps; PreferencesZ keeps arbitrary JSON off the row (user settings spec §2).
      preferences: { type: "json", required: false, input: true, validator: { input: PreferencesZ } },
    },
  },
  session: {
    cookieCache: { enabled: false },
    additionalFields: {
      // When the session last polled the bell (markSeen): "online now" in the admin panel. Better
      // Auth moves `updatedAt` at most once a day, so it cannot say.
      lastSeenAt: { type: "date", required: false, input: false },
      // The social provider it was signed in with (signInProviderOf), null for a password: the panel
      // opens only for a Google Workspace sign-in (operatorDenial).
      signInProvider: { type: "string", required: false, input: false },
    },
  },
  databaseHooks: {
    session: { create: { before: async (s, ctx) => ({ data: { ...s, signInProvider: signInProviderOf(ctx) } }) } },
  },
  // The admin plugin's endpoints are mounted wherever Better Auth is (every process), and the plugin
  // checks only the role: an operator's password session could ban or impersonate. So they pass the
  // panel's own gate (spec §5.2). stop-impersonating is the impersonation session's way back.
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (!ctx.path.startsWith("/admin/") || ctx.path === "/admin/stop-impersonating") return;
      const denial = await operatorDenial(await getSessionFromCtx(ctx) as Parameters<typeof operatorDenial>[0]);
      if (denial === "unauthorized") throw new APIError("UNAUTHORIZED");
      if (denial) {
        throw new APIError("FORBIDDEN", {
          message: denial === "google" ? "Sign in with Google Workspace to use the admin panel." : "Operators only.",
        });
      }
    }),
  },
  // Sign-in lives on baseURL (trusted automatically), but the portal POSTs (sign-out) from its own
  // origin, and a sign-in's callbackURL may be a portal page. The admin panel calls the admin plugin's
  // endpoints and signs out on its own origin too. Better Auth appends
  // BETTER_AUTH_TRUSTED_ORIGINS (comma-separated) itself: dev from a phone on the LAN sets
  // `http://<lan-ip>:5173,http://<lan-ip>:5180` there. Never set it in production — every entry is a
  // valid sign-in origin and redirect target.
  trustedOrigins: [portalUrl, adminUrl],
  advanced: {
    // DOMAIN (`confire.ai`) is the parent of both hosts, so one session reaches the staff app and the
    // portal. Every `*.confire.ai` host receives this cookie: never point a confire.ai name at a
    // service this stack does not control. Unset (dev): a host-only cookie on `localhost`, which the
    // browser sends to both ports anyway.
    crossSubDomainCookies: { enabled: cookieDomain !== undefined, domain: cookieDomain },
  },
});

/** The request's session, or null: every server-side session read (the procedure builders, the plain
 *  routes, the admin gate). Read live, never off a cookie cache: a deleted or expired row must stop
 *  working at once, so a future cookieCache re-enable cannot paper over the tenant boundary. */
export const readSession = (headers: Headers) => auth.api.getSession({ headers, query: { disableCookieCache: true } });

/** The session remembers the organization its last request was scoped to: where the dispatcher sends
 *  a fresh visit to /login. Written to the row directly, and only when it changes — the caller has
 *  already joined the membership (Better Auth's set-active would join it again), and with the cookie
 *  cache off there is no cookie to refresh. */
export async function rememberActiveOrganization(
  session: { id: string; activeOrganizationId?: string | null }, organizationId: string,
): Promise<void> {
  if (session.activeOrganizationId === organizationId) return;
  await db.update(schema.session).set({ activeOrganizationId: organizationId }).where(eq(schema.session.id, session.id));
}

/** How often a session's lastSeenAt may move: the bell polls every 30 s, a write a minute is plenty. */
const SEEN_EVERY_MS = 60_000;

/** Stamps the session as seen now — "online now" in the admin panel (spec 2026-11-16 §5.3). A heartbeat,
 *  because Better Auth moves `updatedAt` at most once a day. The bell's poll calls it, in both apps. */
export async function markSeen(sessionId: string): Promise<void> {
  await db.update(schema.session).set({ lastSeenAt: new Date() }).where(and(
    eq(schema.session.id, sessionId),
    or(isNull(schema.session.lastSeenAt), lt(schema.session.lastSeenAt, new Date(Date.now() - SEEN_EVERY_MS))),
  ));
}
