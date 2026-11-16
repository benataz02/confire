import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, session } from "@confire/db";
import { notificationsRouter } from "../src/orpc/routers/notifications.ts";
import { notificationsRouter as portalNotificationsRouter } from "../src/portal/orpc/notifications.ts";
import { call, makePortalSeat, makePortalUser, makeTenant, makeUser, tenantHeaders } from "./harness.ts";

// "Online now" in the admin panel (spec 2026-11-16-admin-panel-design.md §5.3): every SPA polls its
// bell every 30 s, and that poll stamps the session's lastSeenAt — at most once a minute.

const seenOf = async (userId: string) => (await db.select({ at: session.lastSeenAt }).from(session).where(eq(session.userId, userId)))[0]?.at ?? null;

test("the staff bell's poll stamps the session, at most once a minute", async () => {
  const { tenantId, slug } = await makeTenant();
  const u = await makeUser("member", tenantId);
  const poll = () => call(notificationsRouter.unreadCount, undefined, { context: { headers: tenantHeaders(slug, u.cookie) } });
  await poll();
  const first = await seenOf(u.userId);
  expect(first).not.toBeNull();
  await poll();
  expect(await seenOf(u.userId)).toEqual(first);
  await db.update(session).set({ lastSeenAt: new Date(Date.now() - 61_000) }).where(eq(session.userId, u.userId));
  await poll();
  expect(Date.now() - (await seenOf(u.userId))!.getTime()).toBeLessThan(5_000);
});

test("the portal bell's poll stamps it too", async () => {
  const { tenantId, slug } = await makeTenant();
  const p = await makePortalUser();
  await makePortalSeat(tenantId, p.userId, "viewer");
  await call(portalNotificationsRouter.unreadCount, undefined, { context: { headers: tenantHeaders(slug, p.cookie) } });
  expect(await seenOf(p.userId)).not.toBeNull();
});
