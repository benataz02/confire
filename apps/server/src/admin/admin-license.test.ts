import { expect, test } from "bun:test";
import { adminRouter } from "./orpc/router.ts";
import { call, impersonate, makeOperator, makeTenant, makeUser } from "../../test/harness.ts";

// Licenses and grants in the admin panel (licensing spec 2026-12-03 §5.6): operators only.

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const ctx = (cookie: string) => ({ context: { headers: new Headers({ cookie }) } });
const email = () => `g${crypto.randomUUID().slice(0, 8)}@example.com`;

test("licenses.set and grants.*: refused to a non-operator and to an impersonating operator", async () => {
  const { tenantId } = await makeTenant();
  const plain = await makeUser();
  const op = await makeOperator();
  const as = await impersonate(op.cookie, plain.userId);
  for (const cookie of [plain.cookie, as]) {
    expect(await codeOf(call(adminRouter.licenses.set, { id: tenantId, demo: true }, ctx(cookie)))).toBe("FORBIDDEN");
    expect(await codeOf(call(adminRouter.grants.list, undefined, ctx(cookie)))).toBe("FORBIDDEN");
    expect(await codeOf(call(adminRouter.grants.create, { email: email(), band: "s", demo: true, configurator: false, portal: false, crm: false }, ctx(cookie)))).toBe("FORBIDDEN");
    expect(await codeOf(call(adminRouter.grants.revoke, { id: crypto.randomUUID() }, ctx(cookie)))).toBe("FORBIDDEN");
  }
});

test("licenses.set round-trips into workspaces.get", async () => {
  const { tenantId } = await makeTenant({ band: "s", configuratorSince: null, configuratorDemoAt: new Date() });
  const op = await makeOperator();
  for (let i = 0; i < 6; i++) await makeUser("member", tenantId);
  await call(adminRouter.licenses.set, { id: tenantId, band: "m", configurator: true, aiCeilingUsd: 40 }, ctx(op.cookie));
  const { license: l } = await call(adminRouter.workspaces.get, { id: tenantId }, ctx(op.cookie));
  expect(l.effective).toEqual({ active: true, demo: false, configurator: true, portal: true, crm: true, band: "m" });
  expect(l.row?.configuratorDemoAt).toBeNull();
  expect(l).toMatchObject({ staff: 6, overBand: false, ai: { cost: 0, ceiling: 40 } });
  expect(l.ai.allowance).toBeCloseTo(40 / 3);
  expect(l.updatedBy?.name).toBeString();

  await call(adminRouter.licenses.set, { id: tenantId, band: "s", aiCeilingUsd: null, demo: true }, ctx(op.cookie));
  const again = (await call(adminRouter.workspaces.get, { id: tenantId }, ctx(op.cookie))).license;
  expect(again).toMatchObject({ overBand: true, ai: { ceiling: 25 }, effective: { demo: true } });

  // The harness workspace pays for Portal; a paid add-on stays on whatever the demo leaves out.
  await call(adminRouter.licenses.set, { id: tenantId, portal: false, demoWithout: ["portal"] }, ctx(op.cookie));
  const trimmed = (await call(adminRouter.workspaces.get, { id: tenantId }, ctx(op.cookie))).license;
  expect(trimmed.row?.demoWithout).toEqual(["portal"]);
  expect(trimmed.effective.portal).toBe(false);
});

test("grants: create shows it open in list, revoke removes it", async () => {
  const op = await makeOperator();
  const to = email();
  const { id } = await call(adminRouter.grants.create, { email: to, band: "m", demo: false, configurator: true, portal: false, crm: true, demoWithout: [] }, ctx(op.cookie));
  expect((await call(adminRouter.grants.list, undefined, ctx(op.cookie))).find((g) => g.id === id))
    .toMatchObject({ email: to, band: "m", demo: false, configurator: true, portal: false, crm: true, demoWithout: [], usedAt: null });
  await call(adminRouter.grants.revoke, { id }, ctx(op.cookie));
  expect((await call(adminRouter.grants.list, undefined, ctx(op.cookie))).some((g) => g.id === id)).toBe(false);
});
