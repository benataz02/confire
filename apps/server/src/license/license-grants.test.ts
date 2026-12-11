import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, license, licenseGrant, member, organization } from "@confire/db";
import { effectiveLicense } from "@confire/db/license";
import { auth } from "../platform/auth.ts";
import { router } from "../orpc/router.ts";
import { revokeGrant } from "./license.ts";
import { call, makeGrant, makeUser } from "../../test/harness.ts";

// Grants and creation (licensing spec 2026-12-03 §5.2, §5.5): no workspace is born without an
// operator's grant, and it is born with what the grant says.

const slug = () => `g${crypto.randomUUID().slice(0, 8)}`;
const create = (userId: string, s = slug()) => auth.api.createOrganization({ body: { name: s, slug: s, userId } });
const orgOf = async (s: string) => (await db.select().from(organization).where(eq(organization.slug, s)))[0];
const lobby = (cookie: string) => call(router.sap.lobby, undefined, { context: { headers: new Headers({ cookie }) } });

test("without a grant nobody creates a workspace", async () => {
  const u = await makeUser();
  const s = slug();
  await expect(create(u.userId, s)).rejects.toThrow("Confire is by invitation");
  expect(await orgOf(s)).toBeUndefined();
});

test("a grant creates the workspace it describes, and is used by it", async () => {
  const u = await makeUser();
  const id = await makeGrant(u.email.replace(/^u/, "U"), { demo: false, configurator: true, crm: true, band: "m" });
  const s = slug();
  await create(u.userId, s);
  const org = (await orgOf(s))!;
  const [row] = await db.select().from(license).where(eq(license.tenantId, org.id));
  expect(effectiveLicense(row)).toEqual({ active: true, demo: false, configurator: true, portal: false, crm: true, band: "m" });
  const [grant] = await db.select().from(licenseGrant).where(eq(licenseGrant.id, id));
  expect(grant!.usedAt).not.toBeNull();
  expect(grant!.tenantId).toBe(org.id);
});

test("a demo grant creates a workspace in demo", async () => {
  const u = await makeUser();
  await makeGrant(u.email);
  const s = slug();
  await create(u.userId, s);
  const [row] = await db.select().from(license).where(eq(license.tenantId, (await orgOf(s))!.id));
  expect(effectiveLicense(row)).toMatchObject({ demo: true, configurator: true, portal: true, crm: true });
});

test("a demo grant's left-out add-ons reach the workspace", async () => {
  const u = await makeUser();
  await makeGrant(u.email, { demoWithout: ["portal", "crm"] });
  const s = slug();
  await create(u.userId, s);
  const [row] = await db.select().from(license).where(eq(license.tenantId, (await orgOf(s))!.id));
  expect(row!.demoWithout).toEqual(["portal", "crm"]);
  expect(effectiveLicense(row)).toMatchObject({ demo: true, configurator: true, portal: false, crm: false });
});

test("a used grant and a revoked one create nothing", async () => {
  const used = await makeUser();
  await makeGrant(used.email);
  await create(used.userId);
  // No longer staff anywhere (so the one-workspace limit is not what refuses), the used grant opens nothing.
  await db.delete(member).where(eq(member.userId, used.userId));
  await expect(create(used.userId)).rejects.toThrow("Confire is by invitation");

  const revoked = await makeUser();
  await revokeGrant(await makeGrant(revoked.email));
  await expect(create(revoked.userId)).rejects.toThrow("Confire is by invitation");
});

test("lobby.canCreate follows the grant", async () => {
  const u = await makeUser();
  expect((await lobby(u.cookie)).canCreate).toBe(false);
  await makeGrant(u.email);
  expect((await lobby(u.cookie)).canCreate).toBe(true);
});
