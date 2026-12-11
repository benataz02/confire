import { expect, test } from "bun:test";
import { allowanceUsd, allows, bandFor, ceilingUsd, effectiveLicense, overBand, type LicenseRow } from "./license.ts";

const now = new Date();
const row = (p: Partial<LicenseRow> = {}): LicenseRow => ({
  tenantId: "t", activeSince: null, demoSince: null, band: "s", configuratorSince: null, portalSince: null, crmSince: null, aiCeilingUsd: null,
  configuratorDemoAt: null, portalDemoAt: null, crmDemoAt: null, demoWithout: [], sales: false, updatedAt: now, updatedBy: null, ...p,
});

test("a missing row is inactive, band s, no add-ons", () =>
  expect(effectiveLicense(null)).toEqual({ active: false, demo: false, configurator: false, portal: false, crm: false, band: "s" }));
test("an add-on without active opens nothing", () =>
  expect(effectiveLicense(row({ configuratorSince: now, crmSince: now }))).toMatchObject({ configurator: false, crm: false }));
test("the CRM is an add-on like the others", () =>
  expect(effectiveLicense(row({ activeSince: now, crmSince: now }))).toMatchObject({ configurator: false, portal: false, crm: true }));
test("demo opens everything whatever the columns", () =>
  expect(effectiveLicense(row({ demoSince: now }))).toMatchObject({ active: true, demo: true, configurator: true, portal: true, crm: true }));
test("demo leaves out what demo_without names", () =>
  expect(effectiveLicense(row({ demoSince: now, demoWithout: ["crm", "portal"] })))
    .toMatchObject({ active: true, demo: true, configurator: true, portal: false, crm: false }));
test("a paid add-on stays on when the demo leaves it out", () =>
  expect(effectiveLicense(row({ demoSince: now, activeSince: now, crmSince: now, demoWithout: ["crm"] }))).toMatchObject({ crm: true }));
test("demo off ignores demo_without", () =>
  expect(effectiveLicense(row({ activeSince: now, portalSince: now, demoWithout: ["portal"] })))
    .toMatchObject({ demo: false, configurator: false, portal: true }));
test("quotations are base; each add-on opens alone", () => {
  const base = effectiveLicense(row({ activeSince: now }));
  expect([allows(base, "active"), allows(base, "configurator"), allows(base, "portal")]).toEqual([true, false, false]);
  expect(allows(effectiveLicense(row({ activeSince: now, portalSince: now })), "portal")).toBe(true);
  // @ts-expect-error clients' requests are no license need any more: they are portal quotations
  allows(base, "requests");
});
test("bands", () => {
  expect([bandFor(5), bandFor(6), bandFor(15), bandFor(16)]).toEqual(["s", "m", "m", "l"]);
  expect(overBand("s", 6)).toBe(true);
  expect(overBand("l", 999)).toBe(false);
});
test("ceiling: override, else the band's", () => {
  expect(ceilingUsd({ band: "m", aiCeilingUsd: null })).toBe(75);
  expect(ceilingUsd({ band: "m", aiCeilingUsd: "120" })).toBe(120);
  expect(ceilingUsd(null)).toBe(25);
  expect(allowanceUsd(75)).toBe(25);
});
