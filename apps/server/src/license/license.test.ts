import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { configModel, configuration, db, license, notification } from "@confire/db";
import { effectiveLicense } from "@confire/db/license";
import { devOutbox } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { createGrant, openGrants, setLicense } from "./license.ts";
import { makeConfiguration, makeQuotation, makeTenant, makeUser, setTestLicense, TEST_MODEL } from "../../test/harness.ts";

// The writer (licensing spec 2026-12-03 §5.5): switching on stamps its date and tells the admins;
// switching off touches nothing else; demo never notifies.

const rowOf = async (tenantId: string) => (await db.select().from(license).where(eq(license.tenantId, tenantId)))[0]!;
const bells = async (tenantId: string, userId: string) =>
  db.select().from(notification).where(and(eq(notification.tenantId, tenantId), eq(notification.userId, userId), eq(notification.type, "license.on")));

test("Configurator on: stamped, its demo request cleared, admins and owners told", async () => {
  const { tenantId } = await makeTenant({ configuratorSince: null, configuratorDemoAt: new Date() });
  const [owner, admin, memberUser] = [await makeUser("owner", tenantId), await makeUser("admin", tenantId), await makeUser("member", tenantId)];
  const row = await setLicense(tenantId, { configurator: true }, "op@confire.ai");
  expect(row.configuratorSince).not.toBeNull();
  expect(row.configuratorDemoAt).toBeNull();
  expect(row.updatedBy).toBe("op@confire.ai");
  await notificationsSettled();
  expect((await bells(tenantId, owner.userId)).map((n) => n.params)).toEqual([{ license: "configurator" }]);
  expect(await bells(tenantId, admin.userId)).toHaveLength(1);
  expect(await bells(tenantId, memberUser.userId)).toHaveLength(0);
  expect(devOutbox.some((m) => m.to === admin.email && m.subject === "Configurator is now on")).toBe(true);

  // Already on: nothing new to tell.
  await setLicense(tenantId, { configurator: true }, "op@confire.ai");
  await notificationsSettled();
  expect(await bells(tenantId, owner.userId)).toHaveLength(1);
});

test("Configurator off nulls it and touches no configuration", async () => {
  const { tenantId } = await makeTenant();
  const [m] = await db.insert(configModel).values({ tenantId, name: "Box", definition: TEST_MODEL }).returning({ id: configModel.id });
  const { configId } = await makeConfiguration(tenantId, m!.id, { quotationId: (await makeQuotation(tenantId, { b1DocEntry: 1 })).id, name: "c" });
  const [cfg] = await db.select().from(configuration).where(eq(configuration.id, configId));
  const row = await setLicense(tenantId, { configurator: false }, "op");
  expect(row.configuratorSince).toBeNull();
  expect(row.activeSince).not.toBeNull();
  const [after] = await db.select().from(configuration).where(eq(configuration.id, cfg!.id));
  expect(after).toEqual(cfg!);
});

test("demo off on a never-licensed demo workspace leaves it not active; demo on tells nobody", async () => {
  const { tenantId } = await makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, demoSince: new Date() });
  const owner = await makeUser("owner", tenantId);
  await setLicense(tenantId, { demo: false }, "op");
  expect(effectiveLicense(await rowOf(tenantId)).active).toBe(false);
  await setLicense(tenantId, { demo: true }, "op");
  expect(effectiveLicense(await rowOf(tenantId)).demo).toBe(true);
  await notificationsSettled();
  expect(await bells(tenantId, owner.userId)).toHaveLength(0);
});

test("an add-on switched on under demo, or while inactive, was already on or is still off: nobody is told", async () => {
  const { tenantId } = await makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, demoSince: new Date() });
  const owner = await makeUser("owner", tenantId);
  await setLicense(tenantId, { active: true, configurator: true }, "op");
  await notificationsSettled();
  expect(await bells(tenantId, owner.userId)).toHaveLength(0);
  const q = await makeTenant({ activeSince: null, configuratorSince: null });
  const qo = await makeUser("owner", q.tenantId);
  await setLicense(q.tenantId, { configurator: true }, "op");
  await notificationsSettled();
  expect(await bells(q.tenantId, qo.userId)).toHaveLength(0);
});

test("an add-on ticked into a demo clears its open demo request; demo stays silent", async () => {
  const { tenantId } = await makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, crmSince: null,
    demoSince: new Date(), demoWithout: ["crm"], crmDemoAt: new Date() });
  const owner = await makeUser("owner", tenantId);
  const row = await setLicense(tenantId, { demoWithout: [] }, "op");
  expect(row.demoWithout).toEqual([]);
  expect(row.crmDemoAt).toBeNull();
  expect(effectiveLicense(row).crm).toBe(true);
  await notificationsSettled();
  expect(await bells(tenantId, owner.userId)).toHaveLength(0);
});

test("a paid add-on the demo leaves out, switched on, tells the admins", async () => {
  const { tenantId } = await makeTenant({ crmSince: null, demoSince: new Date(), demoWithout: ["crm"] });
  const owner = await makeUser("owner", tenantId);
  await setLicense(tenantId, { crm: true }, "op");
  await notificationsSettled();
  expect((await bells(tenantId, owner.userId)).map((n) => n.params)).toEqual([{ license: "crm" }]);
});

test("active again tells the admins", async () => {
  const { tenantId } = await makeTenant({ activeSince: null });
  const owner = await makeUser("owner", tenantId);
  await setTestLicense(tenantId, { activeSince: null });
  await setLicense(tenantId, { active: true }, "op");
  await notificationsSettled();
  expect((await bells(tenantId, owner.userId)).map((n) => n.params)).toEqual([{ license: "active" }]);
});

test("createGrant mails the grantee and refuses a second open grant", async () => {
  const email = `New${crypto.randomUUID().slice(0, 8)}@Firma.ES`;
  const { id } = await createGrant({ email, band: "s", demo: true, configurator: false, portal: false }, "op");
  await notificationsSettled();
  expect(devOutbox.some((m) => m.to === email.toLowerCase() && m.subject === "You can set up Confire now")).toBe(true);
  expect((await openGrants()).find((g) => g.id === id)?.email).toBe(email.toLowerCase());
  await expect(createGrant({ email: email.toUpperCase(), band: "m", demo: false, configurator: true, portal: false }, "op"))
    .rejects.toMatchObject({ code: "CONFLICT" });
});
