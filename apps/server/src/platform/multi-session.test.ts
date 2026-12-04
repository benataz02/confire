import { expect, test } from "bun:test";
import { call } from "@orpc/server";
import { auth } from "./auth.ts";
import { authUrl } from "./tenant.ts";
import { router } from "../orpc/router.ts";
import { portalRouter } from "../portal/orpc/router.ts";
import { makePortalSeat, makePortalUser, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// The multi-session plugin (auth.ts): several accounts signed in in one browser, one of them active.

/** One browser's cookie jar, fed by every Set-Cookie (an empty value expires the cookie). */
function browser() {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const call = async (path: string, body?: unknown) => {
    const res = await auth.handler(new Request(`${authUrl}/api/auth${path}`, body === undefined
      ? { headers: { cookie: cookie() } }
      : { method: "POST", headers: { cookie: cookie(), origin: authUrl, "content-type": "application/json" }, body: JSON.stringify(body) }));
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(";")[0]!;
      const at = pair.indexOf("=");
      const [k, v] = [pair.slice(0, at), pair.slice(at + 1)];
      if (v && !/max-age=0/i.test(c)) jar.set(k, v); else jar.delete(k);
    }
    expect(res.status).toBe(200);
    return res.json() as Promise<any>;
  };
  return { cookie, call, signIn: (email: string) => call("/sign-in/email", { email, password: "test1234" }) };
}

test("staff account and customer account in one browser: switch, sign one out, sign all out", async () => {
  const a = await makeTenant();
  const b = await makeTenant();
  const staff = await makeUser("member", a.tenantId);
  const customer = await makePortalUser();
  await makePortalSeat(b.tenantId, customer.userId, "buyer");

  const br = browser();
  await br.signIn(staff.email);
  await br.signIn(customer.email);
  const listed = await br.call("/multi-session/list-device-sessions") as { session: { token: string }; user: { id: string } }[];
  expect(listed.map((d) => d.user.id).sort()).toEqual([staff.userId, customer.userId].sort());
  const tokenOf = (id: string) => listed.find((d) => d.user.id === id)!.session.token;

  // The last sign-in is active: the portal serves it, the staff app refuses it.
  expect((await call(portalRouter.me, undefined, { context: { headers: tenantHeaders(b.slug, br.cookie()) } })).user.id).toBe(customer.userId);
  await expect(call(router.me, undefined, { context: { headers: tenantHeaders(a.slug, br.cookie()) } })).rejects.toThrow();

  await br.call("/multi-session/set-active", { sessionToken: tokenOf(staff.userId) });
  expect((await call(router.me, undefined, { context: { headers: tenantHeaders(a.slug, br.cookie()) } })).user.id).toBe(staff.userId);

  // Signing the staff account out leaves the customer signed in and active.
  await br.call("/multi-session/revoke", { sessionToken: tokenOf(staff.userId) });
  expect((await br.call("/get-session"))?.user.id).toBe(customer.userId);
  expect(await br.call("/multi-session/list-device-sessions")).toHaveLength(1);

  await br.call("/sign-out", {});
  expect(await br.call("/get-session")).toBeNull();
  expect(await br.call("/multi-session/list-device-sessions")).toEqual([]);
});
