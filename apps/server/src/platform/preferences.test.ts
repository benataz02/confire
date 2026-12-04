import { expect, test } from "bun:test";
import { call } from "@orpc/server";
import { auth } from "./auth.ts";
import { router } from "../orpc/router.ts";
import { portalRouter } from "../portal/orpc/router.ts";
import { makePortalSeat, makePortalUser, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// A person's own settings live on their user row (user settings spec §2), written by Better Auth's
// updateUser and validated by PreferencesZ.

const save = (cookie: string, preferences: unknown) =>
  auth.api.updateUser({ headers: new Headers({ cookie }), body: { preferences } as never });

const FULL = { language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" };

test("a user saves their preferences and both me calls return them", async () => {
  const t = await makeTenant();
  const staff = await makeUser("member", t.tenantId);
  await save(staff.cookie, FULL);
  const me = await call(router.me, undefined, { context: { headers: tenantHeaders(t.slug, staff.cookie) } });
  expect((me.user as { preferences?: unknown }).preferences).toEqual(FULL);

  const customer = await makePortalUser();
  await makePortalSeat(t.tenantId, customer.userId, "buyer");
  await save(customer.cookie, { region: "MX" });
  const pme = await call(portalRouter.me, undefined, { context: { headers: tenantHeaders(t.slug, customer.cookie) } });
  expect(pme.user.preferences).toEqual({ region: "MX" });
});

test("a bad value is refused and the saved one stays", async () => {
  const t = await makeTenant();
  const u = await makeUser("member", t.tenantId);
  await save(u.cookie, FULL);
  for (const bad of [{ region: "XX" }, { evil: 1 }, "es"]) await expect(save(u.cookie, bad)).rejects.toThrow();
  const me = await call(router.me, undefined, { context: { headers: tenantHeaders(t.slug, u.cookie) } });
  expect((me.user as { preferences?: unknown }).preferences).toEqual(FULL);
});

test("one user's save never touches another's row", async () => {
  const t = await makeTenant();
  const a = await makeUser("member", t.tenantId);
  const b = await makeUser("member", t.tenantId);
  await save(a.cookie, { region: "ES" });
  const me = await call(router.me, undefined, { context: { headers: tenantHeaders(t.slug, b.cookie) } });
  expect((me.user as { preferences?: unknown }).preferences ?? null).toBeNull();
});
