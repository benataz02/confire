import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { aiUsage, db, session } from "@confire/db";
import { auth } from "../platform/auth.ts";
import { listWorkspaces, revokeSession, workspaceDetail } from "./monitor.ts";
import { adminRouter } from "./orpc/router.ts";
import { call, impersonate, makeOperator, makePortalSeat, makePortalUser, makeTenant, makeUser } from "../../test/harness.ts";

// The admin panel's monitoring (spec 2026-11-16-admin-panel-design.md §5.3): every workspace at a
// glance, one workspace's people and live sessions, and the operator-only procedures over them.

const aiRow = { model: "claude-sonnet-5-5", kind: "chat" as const, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const lastMonth = new Date(); lastMonth.setUTCDate(1); lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const ctx = (cookie?: string) => ({ context: { headers: new Headers(cookie ? { cookie } : {}) } });

test("listWorkspaces: staff, clients, online now and this month's AI spend; zeros for an empty workspace", async () => {
  const { tenantId } = await makeTenant();
  const empty = await makeTenant();
  const staff = await makeUser("admin", tenantId);
  const stale = await makeUser("member", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "buyer");
  await db.update(session).set({ lastSeenAt: new Date() }).where(eq(session.userId, staff.userId));
  await db.update(session).set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() - 1000) }).where(eq(session.userId, stale.userId));
  await db.update(session).set({ lastSeenAt: new Date(Date.now() - 3 * 60_000) }).where(eq(session.userId, client.userId));
  await db.insert(aiUsage).values([
    { ...aiRow, tenantId, userId: staff.userId, cost: "1.25" },
    { ...aiRow, tenantId, userId: staff.userId, cost: "9", at: lastMonth },
  ]);
  const { rows } = await listWorkspaces();
  expect(rows.find((r) => r.id === tenantId)).toMatchObject({ staff: 2, clients: 1, online: 1, aiCost: 1.25 });
  expect(rows.find((r) => r.id === empty.tenantId)).toMatchObject({ staff: 0, clients: 0, online: 0, aiCost: 0 });
});

test("listWorkspaces: the license's ceiling, allowance, band and overBand per workspace", async () => {
  const m = await makeTenant({ band: "m" });
  const s = await makeTenant({ band: "s" });
  for (let i = 0; i < 6; i++) await makeUser("member", s.tenantId);
  const { rows } = await listWorkspaces();
  expect(rows.find((r) => r.id === m.tenantId)).toMatchObject({ band: "m", ceiling: 75, allowance: 25, overBand: false, active: true, demo: false, configurator: true, portal: true });
  expect(rows.find((r) => r.id === s.tenantId)).toMatchObject({ band: "s", ceiling: 25, staff: 6, overBand: true });
});

test("workspaceDetail: members as staff or client, their live sessions, no tokens", async () => {
  const { tenantId } = await makeTenant();
  const staff = await makeUser("admin", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "buyer");
  await db.update(session).set({ lastSeenAt: new Date(), activeOrganizationId: tenantId }).where(eq(session.userId, staff.userId));
  const d = (await workspaceDetail(tenantId))!;
  expect(d.members).toContainEqual(expect.objectContaining({ userId: staff.userId, role: "admin", external: false }));
  expect(d.members).toContainEqual(expect.objectContaining({ userId: client.userId, role: "portal_buyer", external: true }));
  expect(d.sessions.find((s) => s.userId === staff.userId)).toMatchObject({ online: true, impersonated: false, activeHere: true });
  expect(JSON.stringify(d)).not.toContain("token");
  expect(await workspaceDetail("nope")).toBeNull();
});

test("revokeSession: the row goes and its cookie is signed out", async () => {
  const u = await makeUser();
  const [s] = await db.select().from(session).where(eq(session.userId, u.userId));
  expect(await revokeSession(s!.id)).toBe(true);
  expect(await auth.api.getSession({ headers: new Headers({ cookie: u.cookie }), query: { disableCookieCache: true } })).toBeNull();
  expect(await revokeSession(s!.id)).toBe(false);
});

test("admin procedures: a Workspace-signed-in operator only; me says why not", async () => {
  const plain = await makeUser();
  const op = await makeOperator();
  expect(await codeOf(call(adminRouter.workspaces.list, undefined, ctx()))).toBe("UNAUTHORIZED");
  expect(await codeOf(call(adminRouter.workspaces.list, undefined, ctx(plain.cookie)))).toBe("FORBIDDEN");
  expect((await call(adminRouter.workspaces.list, undefined, ctx(op.cookie))).rows.length).toBeGreaterThan(0);
  expect(await codeOf(call(adminRouter.workspaces.get, { id: "nope" }, ctx(op.cookie)))).toBe("NOT_FOUND");
  expect(await call(adminRouter.me, undefined, ctx(plain.cookie))).toEqual({ user: null, denial: "forbidden" });
  expect(await call(adminRouter.me, undefined, ctx(op.cookie))).toMatchObject({ denial: null, user: { id: op.userId } });
});

test("me: an impersonation session is told so, with whom, so the panel can lead back", async () => {
  const op = await makeOperator();
  const target = await makeUser();
  const as = await impersonate(op.cookie, target.userId);
  expect(await call(adminRouter.me, undefined, ctx(as))).toEqual({ user: null, denial: "impersonating", as: target.email });
  expect(await codeOf(call(adminRouter.workspaces.list, undefined, ctx(as)))).toBe("FORBIDDEN");
});
