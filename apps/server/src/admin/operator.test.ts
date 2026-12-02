import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { account, db, session, user } from "@confire/db";
import { adminEmails, auth, OPERATOR, operatorDenial, signInProviderOf, syncOperators } from "../platform/auth.ts";
import { authUrl } from "../platform/tenant.ts";
import { router } from "../orpc/router.ts";
import { portalRouter } from "../portal/orpc/router.ts";
import { call, fakeIdToken, impersonate, makeOperator, makePortalSeat, makePortalUser, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// The platform admin's access (spec 2026-11-16-admin-panel-design.md §5.2): Better Auth's admin plugin,
// the `operator` role, and the session's sign-in provider the panel's gate reads.

test("signInProviderOf: a social callback or an ID-token sign-in names its provider; nothing else does", () => {
  expect(signInProviderOf({ path: "/callback/google", params: { id: "google" } })).toBe("google");
  expect(signInProviderOf({ path: "/callback/:id", params: { id: "microsoft" } })).toBe("microsoft"); // auth.api form
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google", idToken: { token: "x" } } })).toBe("google");
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google" } })).toBeNull(); // the redirect leg makes no session
  expect(signInProviderOf({ path: "/sign-in/email" })).toBeNull();
  expect(signInProviderOf({ path: "/admin/impersonate-user" })).toBeNull();
  expect(signInProviderOf({ path: "/verify-email" })).toBeNull(); // autoSignInAfterVerification
  expect(signInProviderOf(null)).toBeNull();
});

test("a password sign-in stores no provider; the plugin's columns exist with their defaults", async () => {
  const { userId } = await makeUser();
  const [s] = await db.select().from(session).where(eq(session.userId, userId));
  expect(s).toMatchObject({ signInProvider: null, lastSeenAt: null, impersonatedBy: null });
  const [u] = await db.select().from(user).where(eq(user.id, userId));
  expect(u).toMatchObject({ role: "user", banned: false });
});

// --- the gate (§5.2): operatorDenial, syncOperators, the plugin's endpoints ------------------------

const roleOf = async (userId: string) => (await db.select({ role: user.role }).from(user).where(eq(user.id, userId)))[0]?.role;
const setIdToken = (userId: string, claims: Record<string, unknown>) =>
  db.update(account).set({ idToken: fakeIdToken(claims) }).where(and(eq(account.userId, userId), eq(account.providerId, "google")));
const gate = async (cookie?: string) =>
  operatorDenial(await auth.api.getSession({ headers: new Headers(cookie ? { cookie } : {}), query: { disableCookieCache: true } }));
const get = (path: string, cookie: string) => auth.handler(new Request(`${authUrl}/api/auth${path}`, { headers: { cookie } }));
const post = (path: string, cookie: string, body: unknown) => auth.handler(new Request(`${authUrl}/api/auth${path}`, {
  method: "POST", headers: { cookie, origin: authUrl, "content-type": "application/json" }, body: JSON.stringify(body),
}));

// syncOperators demotes every operator in the database — the dev server's startup sync restores yours.
test("syncOperators: verified listed addresses only, case-insensitive; everyone else stops being one", async () => {
  const a = await makeUser(), b = await makeUser(), c = await makeUser();
  await db.update(user).set({ emailVerified: false }).where(eq(user.id, c.userId));
  await syncOperators(adminEmails(` ${a.email.toUpperCase()} , ${c.email},`));
  expect(await roleOf(a.userId)).toBe("operator");
  expect(await roleOf(c.userId)).toBe("user");
  await syncOperators([b.email]);
  expect([await roleOf(a.userId), await roleOf(b.userId)]).toEqual(["user", "operator"]);
  await syncOperators([]);
  expect(await roleOf(b.userId)).toBe("user");
});

test("operatorDenial: a Google Workspace session on the operator's own domain, nothing less", async () => {
  expect(await gate()).toBe("unauthorized");
  const pw = await makeUser();
  await db.update(user).set({ role: OPERATOR }).where(eq(user.id, pw.userId));
  expect(await gate(pw.cookie)).toBe("google"); // a password session
  const op = await makeOperator();
  expect(await gate(op.cookie)).toBeNull();
  await setIdToken(op.userId, { email: op.email, email_verified: true, hd: "other.com" });
  expect(await gate(op.cookie)).toBe("google"); // another Workspace
  await setIdToken(op.userId, { email: op.email, email_verified: true });
  expect(await gate(op.cookie)).toBe("google"); // a personal Google account
  await setIdToken(op.userId, { email: op.email, email_verified: true, hd: "test.local" });
  await db.update(user).set({ banned: true }).where(eq(user.id, op.userId));
  expect(await gate(op.cookie)).toBe("forbidden");
  await db.update(user).set({ banned: false, role: "user" }).where(eq(user.id, op.userId));
  expect(await gate(op.cookie)).toBe("forbidden"); // not an operator
});

test("the plugin's endpoints pass the same gate; no role through any back door", async () => {
  const pw = await makeUser();
  await db.update(user).set({ role: OPERATOR }).where(eq(user.id, pw.userId));
  expect((await get("/admin/list-users", pw.cookie)).status).toBe(403);
  const op = await makeOperator();
  expect((await get("/admin/list-users", op.cookie)).status).toBe(200);
  const target = await makeUser();
  expect((await post("/admin/update-user", op.cookie, { userId: target.userId, data: { role: OPERATOR } })).status).toBe(403);
  expect((await post("/admin/set-role", op.cookie, { userId: target.userId, role: OPERATOR })).status).toBe(403);
  expect((await post("/admin/create-user", op.cookie, { email: `n${Date.now()}@test.local`, password: "test1234", name: "n", role: OPERATOR })).status).toBe(403);
  expect(await roleOf(target.userId)).toBe("user");
});

test("an impersonation session opens nothing of the operator's, and can stop", async () => {
  const op = await makeOperator();
  const target = await makeUser();
  const as = await impersonate(op.cookie, target.userId);
  expect(await gate(as)).toBe("forbidden");
  expect((await get("/admin/list-users", as)).status).toBe(403);
  expect((await post("/admin/stop-impersonating", as, {})).status).toBe(200);
});

test("me says when a session is an impersonation, in both apps", async () => {
  const { tenantId, slug } = await makeTenant();
  const staffUser = await makeUser("member", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "viewer");
  const op = await makeOperator();
  const me = (cookie: string) => call(router.me, undefined, { context: { headers: tenantHeaders(slug, cookie) } });
  const portalMe = (cookie: string) => call(portalRouter.me, undefined, { context: { headers: tenantHeaders(slug, cookie) } });
  expect((await me(staffUser.cookie)).impersonating).toBe(false);
  expect((await me(await impersonate(op.cookie, staffUser.userId))).impersonating).toBe(true);
  expect((await portalMe(await impersonate(op.cookie, client.userId))).impersonating).toBe(true);
});
