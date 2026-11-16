import { beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, invoice } from "@confire/db";
import { adminApp } from "../src/admin/index.ts";
import { adminRouter } from "../src/admin/orpc/router.ts";
import { listWorkspaces } from "../src/admin/monitor.ts";
import { BILLING_PROFILE, billingReady, call, makeOperator, makeTenant, makeUser } from "./harness.ts";

// The panel's billing (admin-panel spec §5.3–§5.5): operator-only procedures over billing/invoices.ts, the
// invoice downloads on the admin listener, and the workspaces list's Unpaid column.

const ctx = (cookie?: string) => ({ context: { headers: new Headers(cookie ? { cookie } : {}) } });
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
let op: { cookie: string };

beforeAll(async () => {
  await billingReady();
  op = await makeOperator();
});

async function issued() {
  const { tenantId } = await makeTenant();
  await call(adminRouter.billing.saveProfile, { tenantId, profile: BILLING_PROFILE }, ctx(op.cookie));
  const { id } = await call(adminRouter.invoices.create, { tenantId }, ctx(op.cookie));
  await call(adminRouter.invoices.update, { id, lines: [{ description: "Licencia", quantity: 1, unitPrice: 100000, vatRate: 21 }] }, ctx(op.cookie));
  return { tenantId, inv: await call(adminRouter.invoices.issue, { id }, ctx(op.cookie)) };
}

test("billing procedures: operators only", async () => {
  const someone = await makeUser();
  const { tenantId } = await makeTenant();
  expect(await codeOf(call(adminRouter.invoices.create, { tenantId }, ctx(someone.cookie)))).toBe("FORBIDDEN");
  expect(await codeOf(call(adminRouter.billing.issuer, undefined, ctx()))).toBe("UNAUTHORIZED");
  expect(await codeOf(call(adminRouter.invoices.issue, { id: "x" }, ctx(someone.cookie)))).toBe("FORBIDDEN");
});

test("the issuer as the panel sees it: subject and expiry, never the certificate or its password", async () => {
  const s = await call(adminRouter.billing.issuer, undefined, ctx(op.cookie));
  expect(s).toMatchObject({ complete: true, environment: "prep", certificate: { subject: expect.stringContaining("TicketBAI Test") } });
  expect(JSON.stringify(s)).not.toMatch(/p12|password|PRIVATE KEY/i);
});

test("lines: only the VAT rates the XML can carry, a description, whole cents", async () => {
  const { tenantId } = await makeTenant();
  const { id } = await call(adminRouter.invoices.create, { tenantId }, ctx(op.cookie));
  const bad = (line: Record<string, unknown>) => codeOf(call(adminRouter.invoices.update, { id, lines: [{ description: "x", quantity: 1, unitPrice: 100, vatRate: 21, ...line }] }, ctx(op.cookie)));
  expect(await bad({ vatRate: 0 })).toBe("BAD_REQUEST");
  expect(await bad({ description: " " })).toBe("BAD_REQUEST");
  expect(await bad({ unitPrice: 1.5 })).toBe("BAD_REQUEST");
  expect(await bad({})).toBe("OK");
});

test("downloads: the operator gets the PDF and the signed XML; nobody else does", async () => {
  const { inv } = await issued();
  const get = (file: string, cookie?: string) => adminApp.fetch(new Request(`http://localhost:3002/files/invoices/${file}`, { headers: cookie ? { cookie } : {} }));
  const pdf = await get(`${inv.id}.pdf`, op.cookie);
  expect(pdf.status).toBe(200);
  expect(pdf.headers.get("content-disposition")).toContain(`Factura-${inv.series}-${inv.number}.pdf`);
  expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 4))).toBe("%PDF");
  const xml = await get(`${inv.id}.xml`, op.cookie);
  expect(await xml.text()).toContain("<ds:SignatureValue>");
  expect((await get(`${inv.id}.pdf`)).status).toBe(401);
  expect((await get(`${inv.id}.pdf`, (await makeUser()).cookie)).status).toBe(403);
  expect((await get(`${crypto.randomUUID()}.pdf`, op.cookie)).status).toBe(404);
  expect((await get(`../etc.pdf`, op.cookie)).status).toBe(404);
});

test("the workspaces list: unpaid EUR and how many overdue, for this environment", async () => {
  const { tenantId, inv } = await issued();
  await db.update(invoice).set({ dueDate: "2020-01-01" }).where(eq(invoice.id, inv.id));
  const row = (await listWorkspaces()).rows.find((r) => r.id === tenantId)!;
  expect(row.unpaid).toEqual({ cents: 121000, overdue: 1 });
  const none = await makeTenant();
  expect((await listWorkspaces()).rows.find((r) => r.id === none.tenantId)!.unpaid).toEqual({ cents: 0, overdue: 0 });
});

test("preview: a draft renders as a BORRADOR PDF before it is issued; an empty one is refused", async () => {
  const { tenantId } = await makeTenant();
  const { id } = await call(adminRouter.invoices.create, { tenantId }, ctx(op.cookie));
  const get = () => adminApp.fetch(new Request(`http://localhost:3002/files/invoices/${id}.pdf`, { headers: { cookie: op.cookie } }));
  expect((await get()).status).toBe(409); // no lines yet
  await call(adminRouter.invoices.update, { id, lines: [{ description: "Licencia", quantity: 1, unitPrice: 100000, vatRate: 21 }] }, ctx(op.cookie));
  const res = await get(); // no billing details yet either: the preview still draws, with the gaps shown
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toContain("Factura-borrador.pdf");
  expect(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 4))).toBe("%PDF");
  expect((await call(adminRouter.invoices.get, { id }, ctx(op.cookie))).hasPdf).toBe(false); // nothing stored
});
