import { beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, invoice, invoiceChain } from "@confire/db";
import {
  annulInvoice, createCorrective, createDraft, getInvoice, issueInvoice, issuerStatus, listInvoices, mailInvoice, markPaid,
  reissueInvoice, resendInvoice, saveProfile, unpaidByTenant, updateDraft, uploadCertificate,
} from "../src/billing/invoices.ts";
import { fakeTbai, tbaiOutbox } from "../src/billing/sender.ts";
import { madrid } from "../src/billing/ticketbai/money.ts";
import { devOutbox } from "../src/mail/mailer.ts";
import { notificationsSettled } from "../src/notify.ts";
import { BILLING_PROFILE, billingReady, makeTenant, makeUser } from "./harness.ts";

// Invoices (admin-panel spec §5.5): issue, chain, submit, PDF, mail, correct, annul. Gipuzkoa is the fake
// sender (TICKETBAI_SEND=off in the test preload): every POST lands in tbaiOutbox and gets fakeTbai's answer.

const P12 = readFileSync(join(import.meta.dir, "fixtures/tbai/test.p12"));
const YEAR = madrid(new Date()).iso.slice(0, 4);
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: { reason?: string } }) => `${e.code}:${e.data?.reason ?? ""}`);

export const answer = (estado: string, codes: string[] = []) => ({
  status: 200,
  body: `<TicketBaiResponse><Salida><IdentificadorTBAI>x</IdentificadorTBAI><Estado>${estado}</Estado>${codes
    .map((c) => `<ResultadosValidacion><Codigo>${c}</Codigo><Descripcion>d${c}</Descripcion><Azalpena>a${c}</Azalpena></ResultadosValidacion>`).join("")}<CSV>C1</CSV></Salida></TicketBaiResponse>`,
});

const profile = BILLING_PROFILE;
let operator: string;

beforeAll(async () => {
  await billingReady();
  operator = (await makeUser()).userId;
});
beforeEach(() => { fakeTbai.answers.length = 0; tbaiOutbox.length = 0; });

async function draftFor(tenantId: string, lines = [{ description: "Licencia", quantity: 1, unitPrice: 100000, vatRate: 21 }]) {
  const { id } = await createDraft(tenantId, operator);
  await updateDraft(id, { lines });
  return id;
}
async function tenantWithProfile() {
  const { tenantId } = await makeTenant();
  await saveProfile(tenantId, profile, operator);
  return tenantId;
}

test("the issuer: a wrong certificate password is refused; nothing secret is answered", async () => {
  expect(await codeOf(uploadCertificate(P12, "wrong"))).toBe("BAD_REQUEST:");
  const s = await issuerStatus();
  expect(s.complete).toBe(true);
  expect(s.certificate?.subject).toContain("TicketBAI Test");
  expect(JSON.stringify(s)).not.toMatch(/p12|password/i);
});

test("issue: numbered in F<year>, chained to the previous one, refused while that one is not received", async () => {
  const tenantId = await tenantWithProfile();
  const a = await issueInvoice(await draftFor(tenantId), operator);
  expect(a).toMatchObject({ series: `F${YEAR}`, number: 1, status: "open", tbaiStatus: "received", previous: null, totalCents: 121000 });
  expect(tbaiOutbox.at(-1)!.url).toBe("https://tbai-z.prep.gipuzkoa.eus/sarrerak/alta");
  const b = await issueInvoice(await draftFor(tenantId), operator);
  expect(b.number).toBe(2);
  expect(b.previous).toEqual({ series: `F${YEAR}`, number: "1", date: madrid(a.issuedAt!).date, signature100: a.signatureValue!.slice(0, 100) });
  expect(b.xml).toContain(`<NumFacturaAnterior>1</NumFacturaAnterior>`);

  fakeTbai.answers.push({ error: "connect ECONNREFUSED" });
  const c = await issueInvoice(await draftFor(tenantId), operator);
  expect(c.tbaiStatus).toBe("pending");
  const next = await draftFor(tenantId);
  expect(await codeOf(issueInvoice(next, operator))).toBe("PRECONDITION_FAILED:pending");
  fakeTbai.answers.push(answer("01", ["006"])); // service unavailable: still pending
  expect((await resendInvoice(c.id)).tbaiStatus).toBe("pending");
  const xml = tbaiOutbox.at(-1)!.xml;
  expect((await resendInvoice(c.id)).tbaiStatus).toBe("received");
  expect(tbaiOutbox.at(-1)!.xml).toBe(xml); // the same stored file, re-posted
  expect((await issueInvoice(next, operator)).number).toBe(4);
});

test("two issues at once: one gets the next number, the other is refused, no gap", async () => {
  const tenantId = await tenantWithProfile();
  const [d1, d2] = [await draftFor(tenantId), await draftFor(tenantId)];
  fakeTbai.answers.push({ error: "slow" }); // one POST: the loser never reaches Gipuzkoa
  const results = await Promise.all([codeOf(issueInvoice(d1, operator)), codeOf(issueInvoice(d2, operator))]);
  expect(results.sort()).toEqual(["OK", "PRECONDITION_FAILED:pending"]);
  const issued = [await getInvoice(d1), await getInvoice(d2)].find((i) => i.number !== null)!;
  await resendInvoice(issued.id);
  const all = (await db.select({ n: invoice.number }).from(invoice).where(eq(invoice.series, `F${YEAR}`))).flatMap((r) => (r.n === null ? [] : [r.n])).sort((x, y) => x - y);
  expect(all).toEqual(all.map((_, i) => i + 1));
});

test("rejected for content → rejected; fixed and re-issued under the same number and predecessor", async () => {
  const tenantId = await tenantWithProfile();
  fakeTbai.answers.push(answer("01", ["004"]));
  const r = await issueInvoice(await draftFor(tenantId), operator);
  expect(r).toMatchObject({ tbaiStatus: "rejected", tbaiMessages: [{ code: "004", es: "d004", eu: "a004" }] });
  expect(await codeOf(issueInvoice(await draftFor(tenantId), operator))).toBe("PRECONDITION_FAILED:pending");
  await updateDraft(r.id, { lines: [{ description: "Licencia corregida", quantity: 1, unitPrice: 90000, vatRate: 21 }] });
  const again = await reissueInvoice(r.id);
  expect(again).toMatchObject({ tbaiStatus: "received", number: r.number, previous: r.previous, totalCents: 108900 });
  expect(again.signatureValue).not.toBe(r.signatureValue);
  const [chain] = await db.select().from(invoiceChain).where(eq(invoiceChain.environment, "prep"));
  expect(chain).toMatchObject({ invoiceId: r.id, signature100: again.signatureValue!.slice(0, 100) });
});

test("received with warnings: stored and shown; PDF stored; prep is not mailed by itself, Send mails it", async () => {
  const tenantId = await tenantWithProfile();
  fakeTbai.answers.push(answer("00", ["010"]));
  const inv = await issueInvoice(await draftFor(tenantId), operator);
  expect(inv).toMatchObject({ tbaiStatus: "received", tbaiMessages: [{ code: "010" }], hasPdf: true });
  await notificationsSettled();
  const subject = `Factura F${YEAR}-${inv.number} de Confire S.L.`;
  expect(devOutbox.some((m) => m.subject === subject)).toBe(false); // prep: nothing went by itself
  await mailInvoice(inv.id);
  const mail = devOutbox.findLast((m) => m.subject === subject)!;
  expect(mail).toMatchObject({ to: profile.email, attachments: [{ filename: `Factura-F${YEAR}-${inv.number}.pdf` }] });
  expect(mail.from).toContain("facturacion@");
  expect((await getInvoice(inv.id)).mailedAt).not.toBeNull();
});

test("what was issued stays issued: a later profile change leaves the invoice's copy and PDF alone", async () => {
  const tenantId = await tenantWithProfile();
  const inv = await issueInvoice(await draftFor(tenantId), operator);
  const [before] = await db.select({ pdf: invoice.pdf }).from(invoice).where(eq(invoice.id, inv.id));
  expect(before!.pdf!.subarray(0, 4).toString()).toBe("%PDF");
  await saveProfile(tenantId, { ...profile, legalName: "Otra S.A." }, operator);
  await mailInvoice(inv.id);
  const [after] = await db.select({ pdf: invoice.pdf, recipient: invoice.recipient }).from(invoice).where(eq(invoice.id, inv.id));
  expect(after!.recipient!.legalName).toBe(profile.legalName);
  expect(after!.pdf!.equals(before!.pdf!)).toBe(true);
});

test("corrective: a draft in R<year> by differences; issuing it marks the original rectified", async () => {
  const tenantId = await tenantWithProfile();
  const orig = await issueInvoice(await draftFor(tenantId), operator);
  const { id } = await createCorrective(orig.id, operator);
  const draft = await getInvoice(id);
  expect(draft).toMatchObject({ kind: "corrective", series: `R${YEAR}`, correctiveCode: "R1", correctsInvoiceId: orig.id, status: "draft" });
  expect(draft.lines[0]!.quantity).toBe(-1);
  const issued = await issueInvoice(id, operator);
  expect(issued).toMatchObject({ number: 1, totalCents: -121000 });
  expect(issued.xml).toContain(`<FacturaRectificativa><Codigo>R1</Codigo><Tipo>I</Tipo></FacturaRectificativa>`);
  expect((await getInvoice(orig.id)).status).toBe("rectified");
});

test("annul: from open only, posted to baja, annulled on receipt", async () => {
  const tenantId = await tenantWithProfile();
  const inv = await issueInvoice(await draftFor(tenantId), operator);
  await markPaid(inv.id, madrid(new Date()).iso);
  expect(await codeOf(annulInvoice(inv.id))).toBe("CONFLICT:");
  await markPaid(inv.id, null);
  const done = await annulInvoice(inv.id);
  expect(done).toMatchObject({ status: "annulled", annulmentStatus: "received" });
  expect(tbaiOutbox.at(-1)!.url).toBe("https://tbai-z.prep.gipuzkoa.eus/sarrerak/baja");
  expect(tbaiOutbox.at(-1)!.xml).toContain("<T:AnulaTicketBai");
});

test("paid, overdue and unpaid; drafts: profile required, deletable, never in the tenant's list", async () => {
  const { tenantId } = await makeTenant();
  const d = await draftFor(tenantId);
  expect(await codeOf(issueInvoice(d, operator))).toBe("PRECONDITION_FAILED:profile");
  await saveProfile(tenantId, profile, operator);
  const inv = await issueInvoice(d, operator);
  await db.update(invoice).set({ dueDate: "2020-01-01" }).where(eq(invoice.id, inv.id));
  expect((await unpaidByTenant("prep")).get(tenantId)).toEqual({ cents: 121000, overdue: 1 });
  expect((await markPaid(inv.id, "2026-11-16")).status).toBe("paid");
  expect((await unpaidByTenant("prep")).get(tenantId)).toBeUndefined();
  await draftFor(tenantId);
  expect((await listInvoices(tenantId, { tenantView: false })).map((i) => i.status).sort()).toEqual(["draft", "paid"]);
  expect(await listInvoices(tenantId, { tenantView: true })).toEqual([]); // prep and drafts: never the tenant's
  expect(await codeOf(saveProfile(tenantId, { ...profile, nif: "B12345675" }, operator))).toBe("BAD_REQUEST:");
});

// --- the final review's findings (each failed before its fix) ---------------------------------------------

test("re-issue twice at once: one re-signs and posts, the other is refused; what is stored is what was sent", async () => {
  const tenantId = await tenantWithProfile();
  fakeTbai.answers.push(answer("01", ["004"]));
  const r = await issueInvoice(await draftFor(tenantId), operator);
  tbaiOutbox.length = 0;
  const results = await Promise.all([codeOf(reissueInvoice(r.id)), codeOf(reissueInvoice(r.id))]);
  expect(results.sort()).toEqual(["CONFLICT:", "OK"]);
  expect(tbaiOutbox.length).toBe(1);
  expect((await getInvoice(r.id)).xml).toBe(tbaiOutbox[0]!.xml);
});

test("a lost answer, then Resend answered 005 (already received): the invoice is received, not rejected", async () => {
  const tenantId = await tenantWithProfile();
  fakeTbai.answers.push({ error: "timeout" }, answer("01", ["005"]));
  const inv = await issueInvoice(await draftFor(tenantId), operator);
  expect(inv.tbaiStatus).toBe("pending");
  expect(await resendInvoice(inv.id)).toMatchObject({ tbaiStatus: "received", hasPdf: true });
});

test("an edit racing Issue never leaves the signed file and the stored lines apart", async () => {
  const tenantId = await tenantWithProfile();
  const id = await draftFor(tenantId);
  const other = [{ description: "Otra", quantity: 3, unitPrice: 5000, vatRate: 10 }];
  await Promise.all([issueInvoice(id, operator).catch(() => null), updateDraft(id, { lines: other }).catch(() => null)]);
  const inv = await getInvoice(id);
  const signedTotal = inv.xml!.match(/<ImporteTotalFactura>([^<]+)</)![1];
  expect(signedTotal).toBe((inv.totalCents / 100).toFixed(2));
  expect(await codeOf(updateDraft(id, { lines: other }))).toBe("CONFLICT:");
});

test("a received invoice whose PDF was never stored gets it on Send", async () => {
  const tenantId = await tenantWithProfile();
  const inv = await issueInvoice(await draftFor(tenantId), operator);
  await db.update(invoice).set({ pdf: null }).where(eq(invoice.id, inv.id));
  expect((await mailInvoice(inv.id)).hasPdf).toBe(true);
});

test("a partial corrective: the original still owes the difference and can be marked paid; a credit is never overdue", async () => {
  const tenantId = await tenantWithProfile();
  const orig = await issueInvoice(await draftFor(tenantId), operator); // 1,210.00
  await db.update(invoice).set({ dueDate: "2020-01-01" }).where(eq(invoice.id, orig.id));
  const { id } = await createCorrective(orig.id, operator);
  await updateDraft(id, { lines: [{ description: "Descuento", quantity: -1, unitPrice: 10000, vatRate: 21 }], dueDate: "2020-01-01" });
  await issueInvoice(id, operator); // −121.00
  expect((await getInvoice(orig.id)).status).toBe("rectified");
  expect((await unpaidByTenant("prep")).get(tenantId)).toEqual({ cents: 108900, overdue: 1 });
  expect((await markPaid(orig.id, "2026-11-16"))).toMatchObject({ status: "rectified", paidAt: "2026-11-16" });
  expect((await unpaidByTenant("prep")).get(tenantId)).toBeUndefined();
  await markPaid(orig.id, null);
  expect((await getInvoice(orig.id)).paidAt).toBeNull();
});

test("a corrective is issued in its original's environment or not at all", async () => {
  const tenantId = await tenantWithProfile();
  const orig = await issueInvoice(await draftFor(tenantId), operator); // prep
  const { id } = await createCorrective(orig.id, operator);
  process.env.TICKETBAI_ENV = "prod";
  try {
    expect(await codeOf(issueInvoice(id, operator))).toBe("PRECONDITION_FAILED:environment");
  } finally {
    delete process.env.TICKETBAI_ENV;
  }
});
