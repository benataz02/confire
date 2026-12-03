import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { activity, company, db, license, person } from "@confire/db";
import { router } from "../orpc/router.ts";
import { devOutbox } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { setLicense } from "./license.ts";
import { call, impersonate, makeOperator, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// Demo requests for a missing add-on (licensing spec 2026-12-03 §5.5).

let sales: { tenantId: string; slug: string };
beforeAll(async () => {
  sales = await makeTenant();
  await setLicense(sales.tenantId, { sales: true }, "test");
  process.env.ADMIN_EMAILS = "op1@confire.test, op2@confire.test";
});
afterAll(() => { delete process.env.ADMIN_EMAILS; });

async function lacking() {
  const w = await makeTenant({ configuratorSince: null, portalSince: null, crmSince: null });
  const admin = await makeUser("admin", w.tenantId);
  return { ...w, admin, headers: tenantHeaders(w.slug, admin.cookie) };
}
const asked = (email: string) => db.select().from(person).where(and(eq(person.tenantId, sales.tenantId), eq(person.email, email)));

test("an add-on the license already allows (demo included) is a CONFLICT", async () => {
  const on = await makeTenant();
  const a = await makeUser("admin", on.tenantId);
  await expect(call(router.license.requestDemo, { addon: "portal" }, { context: { headers: tenantHeaders(on.slug, a.cookie) } })).rejects.toMatchObject({ code: "CONFLICT" });
  const demo = await makeTenant({ configuratorSince: null, demoSince: new Date() });
  const d = await makeUser("admin", demo.tenantId);
  await expect(call(router.license.requestDemo, { addon: "configurator" }, { context: { headers: tenantHeaders(demo.slug, d.cookie) } })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a request mails each operator, records the CRM and sets me.license", async () => {
  const w = await lacking();
  const r = await call(router.license.requestDemo, { addon: "configurator" }, { context: { headers: w.headers } });
  await notificationsSettled();
  const mails = devOutbox.filter((m) => m.subject.includes(`: ${w.slug} (`));
  expect(mails.map((m) => m.to).sort()).toEqual(["op1@confire.test", "op2@confire.test"]);
  expect(mails[0]!.subject).toBe(`[upsell] Configurator: ${w.slug} (${w.admin.email})`);
  expect(mails[0]!.replyTo).toBe(w.admin.email);
  expect(mails[0]!.text).toContain(`/workspaces/${w.tenantId}`);
  const [p] = await asked(w.admin.email.toLowerCase());
  expect(p!.channels.email).toMatchObject({ basis: "customer" });
  expect(p!.source.ref).toBe("in-app:configurator");
  const [c] = await db.select().from(company).where(eq(company.id, p!.companyId));
  expect(c!.domain).toBe("test.local");
  const tasks = await db.select().from(activity).where(and(eq(activity.personId, p!.id), eq(activity.kind, "call")));
  expect(tasks).toHaveLength(1);
  const me = await call(router.me, undefined, { context: { headers: w.headers } });
  expect(me.license.configuratorDemoAt).toBe(r.demoAt);
});

test("a second and two concurrent requests send once", async () => {
  const w = await lacking();
  const [a, b] = await Promise.all([1, 2].map(() => call(router.license.requestDemo, { addon: "portal" }, { context: { headers: w.headers } })));
  await notificationsSettled();
  const again = await call(router.license.requestDemo, { addon: "portal" }, { context: { headers: w.headers } });
  await notificationsSettled();
  expect(a.demoAt).toBe(b.demoAt);
  expect(again.demoAt).toBe(a.demoAt);
  expect(devOutbox.filter((m) => m.subject.startsWith(`[upsell] Portal: ${w.slug} (`))).toHaveLength(2);
  const [p] = await asked(w.admin.email.toLowerCase());
  expect(await db.select().from(activity).where(eq(activity.personId, p!.id))).toHaveLength(1);
  const [row] = await db.select().from(license).where(eq(license.tenantId, w.tenantId));
  expect(row!.portalDemoAt!.toISOString()).toBe(a.demoAt);
});

test("the CRM is asked for like the other add-ons", async () => {
  const w = await lacking();
  const r = await call(router.license.requestDemo, { addon: "crm" }, { context: { headers: w.headers } });
  await notificationsSettled();
  expect(devOutbox.filter((m) => m.subject === `[upsell] CRM: ${w.slug} (${w.admin.email})`)).toHaveLength(2);
  expect((await call(router.me, undefined, { context: { headers: w.headers } })).license.crmDemoAt).toBe(r.demoAt);
});

test("a member is refused", async () => {
  const w = await lacking();
  const m = await makeUser("member", w.tenantId);
  await expect(call(router.license.requestDemo, { addon: "portal" }, { context: { headers: tenantHeaders(w.slug, m.cookie) } }))
    .rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("an impersonating operator is refused", async () => {
  const w = await lacking();
  const op = await makeOperator();
  const cookie = await impersonate(op.cookie, w.admin.userId);
  await expect(call(router.license.requestDemo, { addon: "portal" }, { context: { headers: tenantHeaders(w.slug, cookie) } }))
    .rejects.toThrow("operator signed in as a member");
});
