import { expect, test } from "bun:test";
import { router } from "../orpc/router.ts";
import { en } from "../platform/i18n/en.ts";
import { call, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// The staff fence (licensing spec 2026-12-03 §5.2): one check per builder, the effective license read in
// the membership join. Demo opens every door; an inactive workspace keeps billing and `me`.

const Q = { query: { select: [], filter: [], orderby: [] }, top: 10 };
const as = (u: { cookie: string }, slug: string) => ({ context: { headers: tenantHeaders(slug, u.cookie) } });

test("without Configurator: its routers refuse, naming it; SAP-side and home pass", async () => {
  const { tenantId, slug } = await makeTenant({ configuratorSince: null });
  const a = await makeUser("admin", tenantId);
  await expect(call(router.configs.rows, Q, as(a, slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "configurator" }, message: en.LICENSE_CONFIGURATOR });
  await expect(call(router.models.rows, Q, as(a, slug))).rejects.toMatchObject({ data: { license: "configurator" } });
  await expect(call(router.masterdata.rows, Q, as(a, slug))).rejects.toMatchObject({ data: { license: "configurator" } });
  await expect(call(router.timeline.list, { configId: crypto.randomUUID() }, as(a, slug))).rejects.toMatchObject({ data: { license: "configurator" } });
  expect(await call(router.home.overview, undefined, as(a, slug))).toBeDefined();
  expect((await call(router.me, undefined, as(a, slug))).license).toMatchObject({ active: true, configurator: false, portal: true });
});

test("requests need both add-ons", async () => {
  const { tenantId, slug } = await makeTenant({ portalSince: null });
  const m = await makeUser("member", tenantId);
  await expect(call(router.requests.rows, Q, as(m, slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "requests" }, message: en.LICENSE_REQUESTS });
});

test("portal staff routers need Portal", async () => {
  const { tenantId, slug } = await makeTenant({ portalSince: null });
  const a = await makeUser("admin", tenantId);
  await expect(call(router.portalInvitations.rows, Q, as(a, slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "portal" }, message: en.LICENSE_PORTAL });
  await expect(call(router.portalSettings.get, undefined, as(a, slug))).rejects.toMatchObject({ data: { license: "portal" } });
});

test("an inactive workspace: NOT_ACTIVE everywhere but billing; me says so", async () => {
  const { tenantId, slug } = await makeTenant({ activeSince: null });
  const a = await makeUser("admin", tenantId);
  await expect(call(router.configs.rows, Q, as(a, slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "active" }, message: en.LICENSE_ACTIVE });
  await expect(call(router.home.overview, undefined, as(a, slug))).rejects.toMatchObject({ data: { license: "active" } });
  expect(await call(router.billing.profile, undefined, as(a, slug))).toBeNull();
  expect(await call(router.billing.invoices, undefined, as(a, slug))).toBeArray();
  const me = await call(router.me, undefined, as(a, slug));
  expect(me.license).toMatchObject({ active: false, configurator: false, portal: false, configuratorDemoAt: null, portalDemoAt: null });
  expect(me).not.toHaveProperty("licenseRow");

  // No license row at all fails closed the same way.
  const bare = await makeTenant(null);
  const b = await makeUser("admin", bare.tenantId);
  await expect(call(router.configs.rows, Q, as(b, bare.slug))).rejects.toMatchObject({ data: { license: "active" } });
});

test("demo opens every router whatever the columns", async () => {
  const asked = new Date("2026-12-01T10:00:00Z");
  const { tenantId, slug } = await makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, demoSince: new Date(), configuratorDemoAt: asked });
  const a = await makeUser("admin", tenantId);
  expect(await call(router.configs.rows, Q, as(a, slug))).toMatchObject({ rows: [] });
  expect(await call(router.models.rows, Q, as(a, slug))).toMatchObject({ rows: [] });
  expect(await call(router.masterdata.rows, Q, as(a, slug))).toMatchObject({ rows: [] });
  expect(await call(router.requests.rows, Q, as(a, slug))).toMatchObject({ rows: [] });
  expect(await call(router.portalInvitations.rows, Q, as(a, slug))).toMatchObject({ rows: [] });
  expect((await call(router.me, undefined, as(a, slug))).license).toEqual({
    active: true, demo: true, configurator: true, portal: true, crm: true, band: "l",
    configuratorDemoAt: asked.toISOString(), portalDemoAt: null, crmDemoAt: null,
  });
});
