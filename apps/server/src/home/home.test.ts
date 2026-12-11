import { expect, test } from "bun:test";
import { db, configMasterdata, configModel, DEFAULT_PRESETS, invitation, sapConnection } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { fail } from "../sap/sap-cache.ts";
import { router } from "../orpc/router.ts";
import { SALES_PERSON_KEY, setUserState } from "../views/ui-views.ts";
import { call, makeRequest, makeTenant, makeUser, tenantHeaders, TEST_COMPANY, TEST_MODEL } from "../../test/harness.ts";

// The home page's counts: each one the caller's or the workspace's, never another tenant's. "Mine" is the
// request's sales employee = the caller's own (spec 2026-12-06-quotations-design.md §5.5); the quotation tiles count
// portal requests (spec 2026-12-11-no-quotation-table-design.md §4.4).

test("home.overview counts the caller's own requests and the workspace's to-dos", async () => {
  const t = await makeTenant();
  const me = await makeUser("member", t.tenantId);
  await setUserState(t.tenantId, me.userId, SALES_PERSON_KEY, { code: 7 });
  await db.insert(sapConnection).values({ tenantId: t.tenantId, agentUrl: "http://x", secret: "x", companyDb: TEST_COMPANY });
  await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL });
  const lastYear = new Date(Date.now() - 400 * 86_400_000);
  let doc = 100;
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7 }); // a request for me
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 8 }); // a colleague's: the workspace's, not mine
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7, status: "draft" }); // a client's unsent one: no one's
  await makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode: 7, status: "declined" }); // declined: done
  const posted = (salesPersonCode: number, status: "quoted" | "accepted" | "ordered") =>
    makeRequest(t.tenantId, { cardCode: "C1", salesPersonCode, status, b1DocEntry: doc++ });
  await posted(7, "quoted"); // mine, awaiting the customer
  await posted(7, "quoted");
  await posted(7, "accepted"); // mine, to copy to an order
  await posted(7, "ordered"); // on its way: no tile
  await posted(8, "quoted"); // not mine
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
    myRequests: 1, requests: 2, awaitingCustomer: 2, accepted: 1,
    models: 1, syncErrors: 1, openInvitations: 1,
  });

  // Requests are read with Read on Quotations: without it, every request figure is 0, the workspace's counts included.
  const fenced = await makeUser("member", t.tenantId);
  await setUserState(t.tenantId, fenced.userId, SALES_PERSON_KEY, { code: 7 });
  await storePreset(t.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });
  expect(await call(router.home.overview, undefined, as(fenced.cookie))).toEqual({
    myRequests: 0, requests: 0, awaitingCustomer: 0, accepted: 0,
    models: 1, syncErrors: 1, openInvitations: 1,
  });
  await storePreset(t.tenantId, "member", DEFAULT_PRESETS.member);

  // No sales employee picked: nothing is mine.
  const nobody = await makeUser("member", t.tenantId);
  expect(await call(router.home.overview, undefined, as(nobody.cookie))).toMatchObject({
    myRequests: 0, awaitingCustomer: 0, accepted: 0, requests: 2,
  });
});
