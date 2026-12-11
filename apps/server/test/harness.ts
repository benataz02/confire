import { and, eq, inArray } from "drizzle-orm";
import {
  account, configuration, db, EXTERNAL_ROLES, externalRole, license, licenseGrant, member, organization, portalCompany, portalRoleOf, quotation,
  request, session, user, type CacheKind, type PortalRole, type RequestLine, type RequestStatus,
} from "@confire/db";
import type { LineRow, ModelDef } from "@confire/config-engine";
import { auth, OPERATOR } from "../src/platform/auth.ts";
import { authUrl, TENANT_HEADER } from "../src/platform/tenant.ts";
import { tenantCompany } from "../src/sap/b1.ts";
import { put } from "../src/sap/sap-cache.ts";

export { call } from "@orpc/server";

const uid = () => crypto.randomUUID().slice(0, 8);

/** Born licensed (active, every add-on, band L) so feature tests need no setup; pass `values` to
 *  override columns, or `null` for a workspace with no license row. */
export async function makeTenant(lic: Partial<typeof license.$inferInsert> | null = {}): Promise<{ tenantId: string; slug: string }> {
  const slug = `t${uid()}`;
  const tenantId = crypto.randomUUID();
  await db.insert(organization).values({ id: tenantId, name: slug, slug, createdAt: new Date() });
  if (lic) {
    const now = new Date();
    await db.insert(license).values({ activeSince: now, configuratorSince: now, portalSince: now, crmSince: now, band: "l", ...lic, tenantId });
  }
  return { tenantId, slug };
}

/** Upsert a workspace's license row (columns not named keep their value; a new row starts empty). */
export async function setTestLicense(tenantId: string, values: Partial<typeof license.$inferInsert>): Promise<void> {
  await db.insert(license).values({ ...values, tenantId }).onConflictDoUpdate({ target: license.tenantId, set: values });
}

/** An open grant for `email` (demo unless `values` say otherwise); resolves its id. */
export async function makeGrant(email: string, values: Partial<typeof licenseGrant.$inferInsert> = {}): Promise<string> {
  const [g] = await db.insert(licenseGrant).values({ demo: true, createdBy: "test-operator", ...values, email: email.toLowerCase() }).returning({ id: licenseGrant.id });
  return g!.id;
}

/** The company a posted test quotation lives in unless said otherwise: the mock agent's (mock-agent.ts). */
export const TEST_COMPANY = "SBODEMO";

/** A quotation side as tests need it, inserted directly: at `quoted` in TEST_COMPANY, quoted now, unless said
 *  otherwise. */
export async function makeQuotation(tenantId: string, o: {
  b1DocEntry: number; fromPortal?: boolean; cardCode?: string; step?: string; b1Company?: string; salesPersonCode?: number; createdBy?: string;
}): Promise<{ id: string }> {
  const [q] = await db.insert(quotation).values({
    tenantId, fromPortal: o.fromPortal ?? false, step: o.step ?? "quoted",
    cardCode: o.cardCode ?? null, salesPersonCode: o.salesPersonCode ?? null, createdBy: o.createdBy ?? null,
    b1DocEntry: o.b1DocEntry, b1Company: o.b1Company ?? TEST_COMPANY, quotedAt: new Date(),
  }).returning({ id: quotation.id });
  return q!;
}

/** A customer's request as tests need it, inserted directly: sent unless said otherwise. With `b1DocEntry`, posted as
 *  that SAP quotation (in TEST_COMPANY unless `b1Company`). */
export async function makeRequest(tenantId: string, o: {
  cardCode: string; status?: RequestStatus; lines?: RequestLine[]; salesPersonCode?: number; createdBy?: string;
  b1DocEntry?: number; b1Company?: string;
}): Promise<{ id: string }> {
  const posted = o.b1DocEntry !== undefined;
  const [r] = await db.insert(request).values({
    tenantId, cardCode: o.cardCode, status: o.status ?? "submitted", header: { CardCode: o.cardCode }, lines: o.lines ?? [],
    salesPersonCode: o.salesPersonCode ?? null, createdBy: o.createdBy ?? null,
    ...(posted ? { b1DocEntry: o.b1DocEntry, b1Company: o.b1Company ?? TEST_COMPANY, quotedAt: new Date() } : {}),
  }).returning({ id: request.id });
  return r!;
}

/** A configuration of `modelId`: of no request or quotation unless `requestId` or `quotationId`, over `lines` (engine rows, in
 *  `tables.lines`; default one line of TEST_MODEL's quote item). */
export async function makeConfiguration(
  tenantId: string, modelId: string,
  o: Partial<typeof configuration.$inferInsert> & { quotationId?: string; lines?: LineRow[] } = {},
): Promise<{ configId: string }> {
  const { lines = [{ ItemCode: "CFG", Quantity: 1 }], tables, ...rest } = o;
  const [c] = await db.insert(configuration).values({
    name: "Configuration", createdBy: "test", ...rest, tables: { ...tables, lines }, tenantId, modelId,
  }).returning({ id: configuration.id });
  return { configId: c!.id };
}

export async function makeUser(
  role?: "member" | "admin" | "owner",
  tenantId?: string,
): Promise<{ userId: string; email: string; cookie: string; cookies: string }> {
  const email = `u${uid()}@test.local`;
  // Sign-up opens no session while email verification is required (auth.ts), so the harness
  // verifies the address the way the emailed link would, then signs in for the cookies.
  await auth.api.signUpEmail({ body: { email, password: "test1234", name: email } });
  await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
  const res = await auth.api.signInEmail({
    body: { email, password: "test1234" },
    returnHeaders: true,
  });
  // First cookie is session_token (what most tests send). `cookies` is the full Cookie header
  // including session_data — that's the Better Auth cookie cache, and the hole requireSession
  // has to punch through.
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
  const cookie = cookies.split("; ")[0] ?? res.headers.get("set-cookie")!.split(";")[0]!;
  const userId = res.response.user.id;
  if (role && tenantId) {
    await db.insert(member).values({
      id: crypto.randomUUID(), organizationId: tenantId, userId, role, createdAt: new Date(),
    });
  }
  return { userId, email, cookie, cookies };
}

// --- the platform admin (spec 2026-11-16-admin-panel-design.md §5.2) ---------------------------

/** An ID token as Better Auth stores it: only its payload is ever read (auth.ts idTokenClaims), so the
 *  header and signature are placeholders. */
export const fakeIdToken = (claims: Record<string, unknown>) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;

/** An operator signed in as the panel requires: role `operator`, and a session that came from Google
 *  Workspace on the user's own domain (`test.local`) — stamped directly, since no test reaches Google. */
export async function makeOperator(): Promise<{ userId: string; email: string; cookie: string }> {
  const u = await makeUser();
  await db.update(user).set({ role: OPERATOR }).where(eq(user.id, u.userId));
  await db.insert(account).values({
    id: crypto.randomUUID(), accountId: `g${uid()}`, providerId: "google", userId: u.userId,
    idToken: fakeIdToken({ email: u.email, email_verified: true, hd: "test.local" }), createdAt: new Date(), updatedAt: new Date(),
  });
  await db.update(session).set({ signInProvider: "google" }).where(eq(session.userId, u.userId));
  return { userId: u.userId, email: u.email, cookie: u.cookie };
}

/** The operator signs in as `userId` (the plugin's impersonate-user): the Cookie header of the
 *  impersonation — its session_token and the admin_session the plugin keeps the operator's in. */
export async function impersonate(operatorCookie: string, userId: string): Promise<string> {
  const res = await auth.handler(new Request(`${authUrl}/api/auth/admin/impersonate-user`, {
    method: "POST", headers: { cookie: operatorCookie, origin: authUrl, "content-type": "application/json" },
    body: JSON.stringify({ userId }),
  }));
  if (!res.ok) throw new Error(`impersonate-user: ${res.status} ${await res.text()}`);
  // The plugin clears the old session_token before setting the new one: the last non-empty value wins.
  const jar = new Map<string, string>();
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const at = pair!.indexOf("=");
    if (pair!.slice(at + 1)) jar.set(pair!.slice(0, at), pair!.slice(at + 1));
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** A call from a page under `/<slug>/`, in either app: the SPA sends the path's slug as `x-tenant`. */
export const tenantHeaders = (slug: string, cookie?: string): Headers =>
  new Headers({ [TENANT_HEADER]: slug, ...(cookie ? { cookie } : {}) });

// --- customer portal (apps/server/src/portal) ---------------------------------------------------

/** Another session for `email`. There is one Better Auth instance, so it works on both processes. */
export async function portalSignIn(email: string): Promise<string> {
  const res = await auth.api.signInEmail({ body: { email, password: "test1234" }, returnHeaders: true });
  return res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
}

/** A verified user with no internal membership anywhere: a would-be customer. */
export async function makePortalUser(email = `p${uid()}@test.local`): Promise<{ userId: string; email: string; cookie: string }> {
  const { user: u } = await auth.api.signUpEmail({ body: { email, password: "test1234", name: email } });
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, u.id));
  return { userId: u.id, email, cookie: await portalSignIn(email) };
}

/** A seat: a `portal_*` member row of the tenant, inserted directly rather than through
 *  addPortalMember. */
export const insertSeat = (tenantId: string, cardCode: string, userId: string, role: PortalRole) =>
  db.insert(member).values({
    id: crypto.randomUUID(), organizationId: tenantId, userId, role: externalRole(role), cardCode, createdAt: new Date(),
  });

/** A company is (tenant, CardCode): a portal_company row, or anything shaped like its key. */
export type CompanyKey = { tenantId: string; cardCode: string };

/** A user's role in a company — their external member row naming it — or undefined. */
export const seatRole = async (c: CompanyKey, userId: string) =>
  (await db.select({ role: portalRoleOf(member.role) }).from(member)
    .where(and(eq(member.organizationId, c.tenantId), inArray(member.role, EXTERNAL_ROLES), eq(member.cardCode, c.cardCode), eq(member.userId, userId))))[0]?.role ?? undefined;

/** Every seat a user holds, across suppliers. */
export const seatsOf = (userId: string) =>
  db.select().from(member).where(and(inArray(member.role, EXTERNAL_ROLES), eq(member.userId, userId)));

/** A customer company with one seat. */
export async function makePortalSeat(tenantId: string, userId: string, role: PortalRole, cardName = "Kunde GmbH") {
  const [company] = await db.insert(portalCompany)
    // English (SAP 3): a company with no language reads Spanish (layout.tsx `mailLang`), and the tests
    // that mean that set it null.
    .values({ tenantId, cardCode: `C${uid()}`, cardName, cardType: "cCustomer", languageCode: 3 })
    .returning();
  await insertSeat(tenantId, company!.cardCode, userId, role);
  return company!;
}

// Agent-free model (no query masterdata, no query domains): runs entirely from manual options.
export const TEST_MODEL: ModelDef = {
  name: "Cable",
  parameters: [
    {
      key: "material", label: "Material", type: "string", ui: "select",
      domain: { kind: "options", ref: { source: "manual", options: [{ value: "steel" }, { value: "alu" }] } },
    },
    { key: "coated", label: "Coated", type: "boolean", ui: "checkbox", defaultExpr: "false" },
  ],
  structure: {
    sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["material", "coated"] }] }],
  },
  computed: [],
  constraints: [],
  // No BOM: a priced BOM is a live price-list read, and the tests that use this model are the
  // ones that must resolve without an agent. BOM pricing is covered in config-engine's own tests.
  bom: [],
  routing: [{ resource: "SAW", setupMin: "10", runMinPerUnit: "0.5", ratePerHour: "60" }],
  pricing: { margin: 50, quoteItemCode: "CFG", priceList: 1 },
  batchDefaults: [100, 500],
};

/** A cache entry as the tenant's agent would have left it: under the tenant's company now. */
export async function seedCache(tenantId: string, kind: CacheKind, key: string, data: unknown): Promise<void> {
  await put(tenantId, kind, [{ key, data }], { company: await tenantCompany(tenantId) });
}

// --- billing (spec 2026-11-16-admin-panel-design.md §5.4–§5.5) ------------------------------------------

/** A clean chain and a complete issuer with the fixture certificate. It wipes every invoice, so it refuses
 *  to run anywhere but the tests' own database. Gipuzkoa is the fake sender (TICKETBAI_SEND=off). */
export async function billingReady(): Promise<void> {
  if (!/_test(\?|$)/.test(process.env.DATABASE_URL ?? "")) throw new Error("billingReady: not the test database");
  const { billingIssuer, invoice, invoiceChain } = await import("@confire/db");
  const { saveIssuer, uploadCertificate } = await import("../src/billing/invoices.ts");
  await db.delete(invoiceChain);
  await db.delete(invoice);
  await db.delete(billingIssuer);
  await saveIssuer({
    legalName: "Confire S.L.", nif: "B12345674", street: "Paseo 2", postalCode: "20002", city: "Donostia", province: "Gipuzkoa",
    iban: "ES9121000418450200051332", paymentTerms: "Transferencia a 30 días", tbaiLicense: "TBAIGIPRE00000000501",
    developerNif: "B12345674", softwareName: "Confire", softwareVersion: "1.0",
  });
  await uploadCertificate(await Bun.file(`${import.meta.dir}/fixtures/tbai/test.p12`).bytes().then(Buffer.from), "test");
}

export const BILLING_PROFILE = {
  legalName: "Norvia & Söhne S.L.", nif: "B12345674", street: "Calle Mayor 1", postalCode: "20001",
  city: "Donostia", province: "Gipuzkoa", email: "facturas@norvia.example",
};
