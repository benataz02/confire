import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configMasterdata, configModel, DEFAULT_PRESETS, invitation, quotation, sapConnection } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { fail } from "../sap/sap-cache.ts";
import { router } from "../orpc/router.ts";
import { SALES_PERSON_KEY, setUserState } from "../views/ui-views.ts";
import { call, makeQuotation, makeRequest, makeTenant, makeUser, tenantHeaders, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";

// The home page's counts: each one the caller's or the workspace's, never another tenant's. "Mine" is the
// quotation's sales employee = the caller's own (spec 2026-12-06-quotations-design.md §5.5).

test("home.overview counts the caller's own quotations and the workspace's to-dos", async () => {
  const t = await makeTenant();
  const me = await makeUser("member", t.tenantId);
  await setUserState(t.tenantId, me.userId, SALES_PERSON_KEY, { code: 7 });
  await db.insert(sapConnection).values({ tenantId: t.tenantId, agentUrl: "http://x", secret: "x", companyDb: TEST_COMPANY });
  await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL });
  const lastYear = new Date(Date.now() - 400 * 86_400_000);
  let doc = 100;
  const q = async (o: Parameters<typeof makeQuotation>[1], set: Partial<typeof quotation.$inferInsert> = {}) => {
    const { id } = await makeQuotation(t.tenantId, o);
    if (Object.keys(set).length) await db.update(quotation).set(set).where(eq(quotation.id, id));
  };
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7 }); // a request for me
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 8 }); // a colleague's: the workspace's, not mine
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7, status: "private" }); // a client's unsent one: no one's
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7, status: "declined" }); // declined: done
  await q({ b1DocEntry: doc++, salesPersonCode: 7 }, { docTotal: "1200.50" }); // mine, awaiting the customer, quoted now
  await q({ b1DocEntry: doc++, salesPersonCode: 7, step: "accepted" }, { docTotal: "800" }); // mine, accepted, quoted now
  await q({ b1DocEntry: doc++, salesPersonCode: 7 }, { docTotal: "999", quotedAt: lastYear }); // not this month
  await q({ b1DocEntry: doc++, salesPersonCode: 8 }, { docTotal: "5" }); // not mine
  await q({ b1DocEntry: doc++, salesPersonCode: 7, b1Company: "OTHERDB" }, { docTotal: "3" }); // another SAP company's
  const [, bad] = await db.insert(configMasterdata).values([
    { tenantId: t.tenantId, name: "ok", kind: "query" },
    { tenantId: t.tenantId, name: "bad", kind: "query" },
  ]).returning({ id: configMasterdata.id });
  await fail(t.tenantId, "masterdata", bad!.id, null, "agent down");
  const inv = (expiresAt: Date) => ({
    id: crypto.randomUUID(), organizationId: t.tenantId, email: `${crypto.randomUUID()}@kunde.de`,
    role: "portal_buyer", status: "pending", expiresAt, inviterId: me.userId,
  });
  await db.insert(invitation).values([inv(new Date(Date.now() + 86_400_000)), inv(lastYear)]);

  // Another tenant's rows count nowhere.
  const t2 = await makeTenant();
  await makeRequest(t2.tenantId, { cardCode: "C1", salesPersonCode: 7 });

  const as = (cookie: string) => ({ context: { headers: tenantHeaders(t.slug, cookie) } });
  expect(await call(router.home.overview, undefined, as(me.cookie))).toEqual({
    myRequests: 1, requests: 2, awaitingCustomer: 2, accepted: 1, myQuoted: 2, myQuotedValue: 2000.5,
    models: 1, syncErrors: 1, openInvitations: 1,
  });

  // Quotations mirror SAP's: without Read on them, every quotation figure is 0, the workspace's counts included.
  const fenced = await makeUser("member", t.tenantId);
  await setUserState(t.tenantId, fenced.userId, SALES_PERSON_KEY, { code: 7 });
  await storePreset(t.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });
  expect(await call(router.home.overview, undefined, as(fenced.cookie))).toEqual({
    myRequests: 0, requests: 0, awaitingCustomer: 0, accepted: 0, myQuoted: 0, myQuotedValue: 0,
    models: 1, syncErrors: 1, openInvitations: 1,
  });
  await storePreset(t.tenantId, "member", DEFAULT_PRESETS.member);

  // No sales employee picked: nothing is mine.
  const nobody = await makeUser("member", t.tenantId);
  expect(await call(router.home.overview, undefined, as(nobody.cookie))).toMatchObject({
    myRequests: 0, awaitingCustomer: 0, accepted: 0, myQuoted: 0, myQuotedValue: 0, requests: 2,
  });
});
