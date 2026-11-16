import { beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, invoice, sapConnection } from "@confire/db";
import { router } from "../src/orpc/router.ts";
import { createDraft, issueInvoice, saveProfile, updateDraft } from "../src/billing/invoices.ts";
import staff from "../src/index.ts";
import { BILLING_PROFILE, billingReady, call, makeTenant, makeUser, tenantHeaders } from "./harness.ts";

// The tenant's side of billing (admin-panel spec §5.4–§5.5): its details in onboarding and Settings, its
// issued invoices and their PDFs — only its own, only received, never a draft or a test (`prep`) one.

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: { fields?: object } }) => `${e.code}${e.data?.fields ? ` ${JSON.stringify(e.data.fields)}` : ""}`);
const ctx = (slug: string, cookie: string) => ({ context: { headers: tenantHeaders(slug, cookie) } });
const session = (cookie: string) => ({ context: { headers: new Headers({ cookie }) } });
let operator: string;

beforeAll(async () => {
  await billingReady();
  operator = (await makeUser()).userId;
});

/** A workspace with an admin, a member and one issued invoice, received in `env`. */
async function workspace(env: "prep" | "prod" = "prod") {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId), member = await makeUser("member", t.tenantId);
  await saveProfile(t.tenantId, BILLING_PROFILE, operator);
  const { id } = await createDraft(t.tenantId, operator);
  await updateDraft(id, { lines: [{ description: "Licencia", quantity: 1, unitPrice: 100000, vatRate: 21 }] });
  const inv = await issueInvoice(id, operator);
  // The chain is prep's; only visibility is tested, under a series of its own so numbers never collide.
  if (env === "prod") await db.update(invoice).set({ environment: env, series: `T${t.slug}` }).where(eq(invoice.id, inv.id));
  const draft = await createDraft(t.tenantId, operator);
  return { ...t, admin, member, inv, draftId: draft.id };
}

test("the workspace's details: admins read and save them; a bad NIF is named", async () => {
  const w = await workspace();
  expect(await call(router.billing.profile, undefined, ctx(w.slug, w.admin.cookie))).toMatchObject({ nif: "B12345674" });
  expect(await codeOf(call(router.billing.profile, undefined, ctx(w.slug, w.member.cookie)))).toBe("FORBIDDEN");
  expect(await codeOf(call(router.billing.saveProfile, { ...BILLING_PROFILE, nif: "B12345675" }, ctx(w.slug, w.admin.cookie))))
    .toBe('BAD_REQUEST {"nif":"nif"}');
  await call(router.billing.saveProfile, { ...BILLING_PROFILE, city: "Tolosa" }, ctx(w.slug, w.admin.cookie));
  expect((await call(router.billing.profile, undefined, ctx(w.slug, w.admin.cookie)))!.city).toBe("Tolosa");
});

test("the tenant's invoices: issued, received, production only; what it needs and nothing more", async () => {
  const w = await workspace();
  const rows = await call(router.billing.invoices, undefined, ctx(w.slug, w.admin.cookie));
  expect(rows.map((r) => r.id)).toEqual([w.inv.id]);
  expect(Object.keys(rows[0]!).sort()).toEqual(["dueDate", "id", "issuedAt", "kind", "number", "overdue", "series", "status", "totalCents"]);
  const test = await workspace("prep");
  expect(await call(router.billing.invoices, undefined, ctx(test.slug, test.admin.cookie))).toEqual([]);
});

test("PDF downloads: the workspace's admins, its own received production invoices only", async () => {
  const w = await workspace(), other = await workspace(), testing = await workspace("prep");
  const get = (slug: string, id: string, cookie: string) => staff.fetch(new Request(`http://localhost:3000/files/${slug}/invoices/${id}.pdf`, { headers: { cookie } }), undefined as never);
  const ok = await get(w.slug, w.inv.id, w.admin.cookie);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("application/pdf");
  expect((await get(w.slug, other.inv.id, w.admin.cookie)).status).toBe(404); // another tenant's id
  expect((await get(other.slug, other.inv.id, w.admin.cookie)).status).toBe(403); // not a member there
  expect((await get(w.slug, w.inv.id, w.member.cookie)).status).toBe(403);
  expect((await get(w.slug, w.draftId, w.admin.cookie)).status).toBe(404);
  expect((await get(testing.slug, testing.inv.id, testing.admin.cookie)).status).toBe(404);
});

test("onboarding: the lobby asks for billing details before the agent; the step saves them", async () => {
  const t = await makeTenant();
  const owner = await makeUser("owner", t.tenantId);
  const lobby = () => call(router.sap.lobby, undefined, session(owner.cookie));
  expect((await lobby()).workspace).toMatchObject({ needsBilling: true, needsAgent: true });
  expect(await codeOf(call(router.billing.saveOnboardingProfile, { ...BILLING_PROFILE, postalCode: "123" }, session(owner.cookie))))
    .toBe('BAD_REQUEST {"postalCode":"postalCode"}');
  await call(router.billing.saveOnboardingProfile, BILLING_PROFILE, session(owner.cookie));
  expect((await lobby()).workspace).toMatchObject({ needsBilling: false, needsAgent: true });
  // An existing workspace (it has its SAP agent) is not sent back to onboarding: Settings and a notice ask.
  const old = await makeTenant();
  const admin = await makeUser("admin", old.tenantId);
  await db.insert(sapConnection).values({ tenantId: old.tenantId, agentUrl: "http://localhost:4000", secret: "x" } as typeof sapConnection.$inferInsert);
  expect((await call(router.sap.lobby, undefined, session(admin.cookie))).workspace).toMatchObject({ needsBilling: false, needsAgent: false });
  const member = await makeUser("member", t.tenantId);
  expect((await call(router.sap.lobby, undefined, session(member.cookie))).workspace).toMatchObject({ needsBilling: false });
});
