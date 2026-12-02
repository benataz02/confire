import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, getTableColumns, inArray, isNotNull, max, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  billingIssuer, billingProfile, db, invoice, invoiceChain, profileProblems,
  type BillingProfileInput, type ChainLink, type InvoiceLine, type IssuerCopy, type TbaiMessage, type TbaiStatus,
} from "@confire/db";
import { decryptSecret, encryptSecret } from "../platform/crypto.ts";
import { sendMail } from "../platform/mail/mailer.ts";
import { InvoiceMail } from "./invoice-mail.tsx";
import { background } from "../notifications/notify.ts";
import { renderInvoicePdf } from "./pdf.tsx";
import { postTbai, type TbaiReply } from "./sender.ts";
import { readP12, type Certificate } from "./ticketbai/certificate.ts";
import { qrUrl, tbaiId, type TbaiEnv } from "./ticketbai/ids.ts";
import { amount, madrid, totals } from "./ticketbai/money.ts";
import { parseResponse, type TbaiAnswer } from "./ticketbai/response.ts";
import { sign } from "./ticketbai/sign.ts";
import { altaXml, anulacionXml, type CorrectiveCode, type Party } from "./ticketbai/xml.ts";

// Billing (admin-panel spec §5.4–§5.5): the only writer of billing_profile, billing_issuer, invoice and
// invoice_chain. Issuing is one transaction under the invoice_chain row's lock (number, copies, XML,
// signature, the chain moved), then the POST after commit; nothing is ever chained after an invoice
// Gipuzkoa has not received. A send never throws; a refusal is an ORPCError with a `reason` the panel names.

/** `TICKETBAI_ENV` (`||`: compose passes unset as ""). Numbering and the chain are per environment. */
export const tbaiEnv = (): TbaiEnv => (process.env.TICKETBAI_ENV || "prep") === "prod" ? "prod" : "prep";

const refuse = (reason: string, message: string) => new ORPCError("PRECONDITION_FAILED", { message, data: { reason } });
const year = (d: Date) => madrid(d).iso.slice(0, 4);
const plusDays = (days: number) => madrid(new Date(Date.now() + days * 86_400_000)).iso;

// --- the tenant's billing details (§5.4) ------------------------------------------------------------------

export async function profileOf(tenantId: string): Promise<BillingProfileInput | null> {
  const [p] = await db.select().from(billingProfile).where(eq(billingProfile.tenantId, tenantId)).limit(1);
  if (!p) return null;
  const { legalName, nif, street, postalCode, city, province, email } = p;
  return { legalName, nif, street, postalCode, city, province, email };
}

/** Validated at the boundary; `data.fields` names each bad field (profileProblems' codes). */
export async function saveProfile(tenantId: string, input: BillingProfileInput, userId: string): Promise<BillingProfileInput> {
  const fields = profileProblems(input);
  if (Object.keys(fields).length) throw new ORPCError("BAD_REQUEST", { message: "Check the billing details.", data: { fields } });
  const row = {
    legalName: input.legalName.trim(), nif: input.nif.trim().toUpperCase(), street: input.street.trim(),
    postalCode: input.postalCode.trim(), city: input.city.trim(), province: input.province.trim(), email: input.email.trim(),
  };
  await db.insert(billingProfile).values({ tenantId, ...row, updatedBy: userId })
    .onConflictDoUpdate({ target: billingProfile.tenantId, set: { ...row, updatedBy: userId, updatedAt: new Date() } });
  return row;
}

// --- Confire as the issuer (§5.5 *Issuer settings*) --------------------------------------------------------

const ISSUER_FIELDS = [
  "legalName", "nif", "street", "postalCode", "city", "province", "iban", "paymentTerms",
  "tbaiLicense", "developerNif", "softwareName", "softwareVersion",
] as const satisfies readonly (keyof IssuerCopy)[];
const OPTIONAL: readonly string[] = ["paymentTerms"];

async function issuerRow() {
  const [row] = await db.select().from(billingIssuer).where(eq(billingIssuer.id, "confire")).limit(1);
  return row;
}
const copyOf = (row: NonNullable<Awaited<ReturnType<typeof issuerRow>>>): IssuerCopy =>
  Object.fromEntries(ISSUER_FIELDS.map((k) => [k, row[k]])) as IssuerCopy;

/** What the panel shows: never the certificate or its password, only who it names and until when. */
export async function issuerStatus() {
  const row = await issuerRow();
  const settings = row ? copyOf(row) : null;
  const certificate = row?.certSubject ? { subject: row.certSubject, issuer: row.certIssuer ?? "", notAfter: row.certNotAfter! } : null;
  const complete = !!settings && !!certificate && ISSUER_FIELDS.every((k) => OPTIONAL.includes(k) || settings[k].trim());
  return { settings, certificate, complete, environment: tbaiEnv() };
}

export async function saveIssuer(input: IssuerCopy): Promise<void> {
  const set = Object.fromEntries(ISSUER_FIELDS.map((k) => [k, k === "nif" || k === "developerNif" ? input[k].trim().toUpperCase() : input[k].trim()]));
  await db.insert(billingIssuer).values({ id: "confire", ...set })
    .onConflictDoUpdate({ target: billingIssuer.id, set: { ...set, updatedAt: new Date() } });
}

/** Parsed before it is stored, so a wrong password or a broken file never replaces a working one. */
export async function uploadCertificate(p12: Buffer, password: string): Promise<{ subject: string; issuer: string; notAfter: Date }> {
  let cert: Certificate;
  try {
    cert = readP12(p12, password);
  } catch (e) {
    throw new ORPCError("BAD_REQUEST", { message: `The certificate could not be read: ${e instanceof Error ? e.message : e}` });
  }
  const set = {
    p12: encryptSecret(p12.toString("base64")), p12Password: encryptSecret(password),
    certSubject: cert.subject, certIssuer: cert.issuer, certNotAfter: cert.notAfter, updatedAt: new Date(),
  };
  await db.insert(billingIssuer).values({ id: "confire", ...set }).onConflictDoUpdate({ target: billingIssuer.id, set });
  return { subject: cert.subject, issuer: cert.issuer, notAfter: cert.notAfter };
}

async function loadCertificate(): Promise<Certificate> {
  const row = await issuerRow();
  if (!row?.p12 || !row.p12Password) throw refuse("certificate", "Upload the certificate first (Settings).");
  const cert = readP12(Buffer.from(decryptSecret(row.p12), "base64"), decryptSecret(row.p12Password));
  if (cert.notAfter.getTime() < Date.now()) throw refuse("certificate", "The certificate has expired: upload its renewal (Settings).");
  return cert;
}

// --- reading invoices --------------------------------------------------------------------------------------

const { pdf: _pdf, ...viewColumns } = getTableColumns(invoice);
const view = { ...viewColumns, hasPdf: sql<boolean>`${invoice.pdf} is not null` };
type InvoiceView = Awaited<ReturnType<typeof getInvoice>>;

export async function getInvoice(id: string) {
  const [row] = await db.select(view).from(invoice).where(eq(invoice.id, id)).limit(1);
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

/** `tenantView`: what the tenant may see — issued, received by Gipuzkoa, and not a `prep` test invoice. */
export async function listInvoices(tenantId: string, { tenantView }: { tenantView: boolean }) {
  const { xml: _x, annulmentXml: _a, ...cols } = view;
  return db.select(cols).from(invoice)
    .where(and(eq(invoice.tenantId, tenantId), tenantView ? visibleToTenant : undefined))
    .orderBy(desc(invoice.issuedAt), desc(invoice.createdAt));
}
const visibleToTenant = and(isNotNull(invoice.number), eq(invoice.tbaiStatus, "received"), eq(invoice.environment, "prod"));

/** What each tenant still owes, EUR cents, and how many of its invoices are past due. Reckoned per
 *  original invoice: its total plus its received correctives' (negative, by differences), while it is not
 *  paid — `rectified` is still owed — so a credit is never "owed" or "overdue" on its own. */
export async function unpaidByTenant(env: TbaiEnv): Promise<Map<string, { cents: number; overdue: number }>> {
  const orig = alias(invoice, "orig");
  const rows = await db.select({
    tenantId: invoice.tenantId, anchor: sql<string>`coalesce(${orig.id}, ${invoice.id})`, cents: invoice.totalCents,
    kind: invoice.kind, dueDate: invoice.dueDate,
  }).from(invoice).leftJoin(orig, eq(orig.id, invoice.correctsInvoiceId))
    .where(and(
      eq(invoice.environment, env), eq(invoice.tbaiStatus, "received"), ne(invoice.status, "annulled"),
      sql`coalesce(${orig.status}, ${invoice.status}) in ('open', 'rectified')`, sql`coalesce(${orig.paidAt}, ${invoice.paidAt}) is null`,
    ));
  const today = madrid(new Date()).iso;
  const owed = new Map<string, { tenantId: string; cents: number; overdue: boolean }>();
  for (const r of rows) {
    const a = owed.get(r.anchor) ?? { tenantId: r.tenantId, cents: 0, overdue: false };
    a.cents += r.cents;
    if (r.kind === "ordinary") a.overdue = r.dueDate < today;
    owed.set(r.anchor, a);
  }
  const out = new Map<string, { cents: number; overdue: number }>();
  for (const a of owed.values()) {
    if (a.cents <= 0) continue;
    const t = out.get(a.tenantId) ?? { cents: 0, overdue: 0 };
    out.set(a.tenantId, { cents: t.cents + a.cents, overdue: t.overdue + (a.overdue ? 1 : 0) });
  }
  return out;
}

// --- drafts ------------------------------------------------------------------------------------------------

export async function createDraft(tenantId: string, userId: string): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(invoice).values({ id, tenantId, environment: tbaiEnv(), series: `F${year(new Date())}`, dueDate: plusDays(30), createdBy: userId });
  return { id };
}

/** A draft, or an issued invoice Gipuzkoa rejected (its cause is fixed here, then Re-issue). */
export async function updateDraft(id: string, patch: { lines?: InvoiceLine[]; dueDate?: string; correctiveCode?: CorrectiveCode }) {
  const inv = await getInvoice(id);
  const t = patch.lines ? totals(patch.lines) : null;
  // The rule is in the UPDATE itself, so an edit racing Issue can never change an issued invoice's lines.
  const changed = await db.update(invoice).set({
    ...(patch.lines ? { lines: patch.lines, baseCents: t!.base, vatCents: t!.vat, totalCents: t!.total } : {}),
    ...(patch.dueDate ? { dueDate: patch.dueDate } : {}),
    ...(patch.correctiveCode && inv.kind === "corrective" ? { correctiveCode: patch.correctiveCode } : {}),
  }).where(and(eq(invoice.id, id), or(eq(invoice.status, "draft"), eq(invoice.tbaiStatus, "rejected")))).returning({ id: invoice.id });
  if (!changed.length) throw new ORPCError("CONFLICT", { message: "Only a draft or a rejected invoice can be edited." });
  return getInvoice(id);
}

export async function deleteDraft(id: string): Promise<void> {
  const gone = await db.delete(invoice).where(and(eq(invoice.id, id), eq(invoice.status, "draft"))).returning({ id: invoice.id });
  if (!gone.length) throw new ORPCError("CONFLICT", { message: "Only a draft can be deleted." });
}

/** By differences (TipoRectificativa I): the original's lines with their quantity negated, R1 by default. */
export async function createCorrective(id: string, userId: string): Promise<{ id: string }> {
  const orig = await getInvoice(id);
  if (!["open", "paid"].includes(orig.status) || orig.tbaiStatus !== "received") {
    throw new ORPCError("CONFLICT", { message: "Only an issued, received invoice can be corrected." });
  }
  const lines = orig.lines.map((l) => ({ ...l, quantity: -l.quantity }));
  const t = totals(lines);
  const newId = randomUUID();
  await db.insert(invoice).values({
    id: newId, tenantId: orig.tenantId, environment: orig.environment, kind: "corrective", series: `R${year(new Date())}`,
    dueDate: plusDays(30), lines, baseCents: t.base, vatCents: t.vat, totalCents: t.total,
    correctsInvoiceId: orig.id, correctiveCode: "R1", createdBy: userId,
  });
  return { id: newId };
}

// --- issuing (§5.5 *Issue*) --------------------------------------------------------------------------------

type Issuable = Pick<InvoiceView, "id" | "kind" | "lines" | "correctsInvoiceId" | "correctiveCode">;

/** The checks every signing makes first: lines, the tenant's profile, the issuer, the certificate. */
async function preconditions(inv: Issuable & { tenantId: string }) {
  if (!inv.lines.length) throw refuse("lines", "Add at least one line.");
  const profile = await profileOf(inv.tenantId);
  if (!profile || Object.keys(profileProblems(profile)).length) throw refuse("profile", "The workspace's billing details are missing or incomplete.");
  const issuer = await issuerStatus();
  if (!issuer.complete || !issuer.settings) throw refuse("issuer", "Complete Confire's issuer settings (Settings).");
  return { profile, issuer: issuer.settings, cert: await loadCertificate() };
}

async function correctedRef(inv: Issuable) {
  if (inv.kind !== "corrective" || !inv.correctsInvoiceId) return undefined;
  const orig = await getInvoice(inv.correctsInvoiceId);
  return { code: inv.correctiveCode ?? "R1", original: { series: orig.series, number: String(orig.number), date: madrid(orig.issuedAt!).date } };
}

/** The signed file and everything derived from it, for one number against one predecessor. */
async function build(inv: Issuable, s: Awaited<ReturnType<typeof preconditions>>, env: TbaiEnv, series: string, number: number, previous: ChainLink, now: Date) {
  const recipient: Party = {
    nif: s.profile.nif, name: s.profile.legalName, postalCode: s.profile.postalCode,
    address: `${s.profile.street}, ${s.profile.city} (${s.profile.province})`,
  };
  const t = totals(inv.lines);
  const signed = sign(altaXml({
    issuer: { nif: s.issuer.nif, name: s.issuer.legalName }, recipient, series, number: String(number), issued: now,
    lines: inv.lines, corrective: await correctedRef(inv), previous,
    software: { license: s.issuer.tbaiLicense, developerNif: s.issuer.developerNif, name: s.issuer.softwareName, version: s.issuer.softwareVersion },
  }), s.cert, now);
  const id = tbaiId(s.issuer.nif, now, signed.signatureValue);
  return {
    environment: env, series, number, issuedAt: now, recipient: s.profile, issuer: s.issuer, previous, lines: inv.lines,
    baseCents: t.base, vatCents: t.vat, totalCents: t.total,
    xml: signed.xml, signatureValue: signed.signatureValue, tbaiId: id, qrUrl: qrUrl(env, id, series, String(number), amount(t.total)),
    tbaiStatus: "pending" as const, tbaiMessages: null, tbaiCsv: null,
  };
}

/** The invoice as it is under the lock: what gets signed is exactly what is stored. */
async function lockInvoice(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
  const [row] = await tx.select({
    id: invoice.id, status: invoice.status, tbaiStatus: invoice.tbaiStatus, kind: invoice.kind, lines: invoice.lines,
    correctsInvoiceId: invoice.correctsInvoiceId, correctiveCode: invoice.correctiveCode,
  }).from(invoice).where(eq(invoice.id, id)).for("update");
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

/** The chain row of `env`, locked; created empty (no predecessor) the first time. */
async function lockChain(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], env: TbaiEnv) {
  await tx.insert(invoiceChain).values({ environment: env, invoiceId: "", series: "", number: "", date: "", signature100: "" }).onConflictDoNothing();
  const [chain] = await tx.select().from(invoiceChain).where(eq(invoiceChain.environment, env)).for("update");
  return chain!;
}

/** Draft → open: numbered, signed, chained, then posted. Refused while any invoice of this environment is
 *  not yet received — so nothing is ever chained after a file Gipuzkoa has not accepted. */
export async function issueInvoice(id: string, _userId: string) {
  const draft = await getInvoice(id);
  if (draft.status !== "draft") throw new ORPCError("CONFLICT", { message: "Already issued." });
  const s = await preconditions(draft);
  const env = tbaiEnv();
  // A test invoice is never corrected in production's numbering and chain, nor the other way round.
  if (draft.correctsInvoiceId && (await getInvoice(draft.correctsInvoiceId)).environment !== env) {
    throw refuse("environment", `The corrected invoice was issued in ${env === "prod" ? "pre-production" : "production"}: it cannot be corrected here.`);
  }
  await db.transaction(async (tx) => {
    const chain = await lockChain(tx, env);
    const inv = await lockInvoice(tx, id);
    if (inv.status !== "draft") throw new ORPCError("CONFLICT", { message: "Already issued." });
    if (!inv.lines.length) throw refuse("lines", "Add at least one line.");
    const [blocking] = await tx.select({ series: invoice.series, number: invoice.number }).from(invoice)
      .where(and(eq(invoice.environment, env), isNotNull(invoice.number), or(sql`${invoice.tbaiStatus} is null`, ne(invoice.tbaiStatus, "received"))))
      .limit(1);
    if (blocking) throw refuse("pending", `Invoice ${blocking.series}-${blocking.number} is not received by Gipuzkoa yet: resend or re-issue it first.`);
    const now = new Date();
    const series = `${inv.kind === "corrective" ? "R" : "F"}${year(now)}`;
    const [last] = await tx.select({ n: max(invoice.number) }).from(invoice).where(and(eq(invoice.environment, env), eq(invoice.series, series)));
    const number = (last?.n ?? 0) + 1;
    const previous: ChainLink = chain.invoiceId ? { series: chain.series, number: chain.number, date: chain.date, signature100: chain.signature100 } : null;
    const built = await build(inv, s, env, series, number, previous, now);
    await tx.update(invoice).set({ ...built, status: "open" }).where(eq(invoice.id, id));
    await tx.update(invoiceChain).set({ invoiceId: id, series, number: String(number), date: madrid(now).date, signature100: built.signatureValue.slice(0, 100) })
      .where(eq(invoiceChain.environment, env));
  });
  return submit(id, s.cert);
}

/** Re-posts the stored file: Gipuzkoa was unavailable, unreachable or answered something unparsable. */
export async function resendInvoice(id: string) {
  const inv = await getInvoice(id);
  if (inv.tbaiStatus !== "pending") throw new ORPCError("CONFLICT", { message: "Only a pending invoice is resent." });
  return submit(id, await loadCertificate());
}

/** A rejected file, its cause fixed: re-signed under the same series and number against the same
 *  predecessor, with the current date and time. Gipuzkoa registered nothing and nothing was mailed. */
export async function reissueInvoice(id: string) {
  const inv = await getInvoice(id);
  if (inv.tbaiStatus !== "rejected") throw new ORPCError("CONFLICT", { message: "Only a rejected invoice is re-issued." });
  const s = await preconditions(inv);
  await db.transaction(async (tx) => {
    const chain = await lockChain(tx, inv.environment);
    // Under the lock: a second Re-issue (a double click, another tab) finds it re-signed and pending.
    const row = await lockInvoice(tx, id);
    if (row.tbaiStatus !== "rejected") throw new ORPCError("CONFLICT", { message: "Only a rejected invoice is re-issued." });
    if (chain.invoiceId !== id) throw new ORPCError("CONFLICT", { message: "Another invoice was chained after this one." });
    if (!row.lines.length) throw refuse("lines", "Add at least one line.");
    const now = new Date();
    const built = await build(row, s, inv.environment, inv.series, inv.number!, inv.previous, now);
    await tx.update(invoice).set(built).where(eq(invoice.id, id));
    await tx.update(invoiceChain).set({ date: madrid(now).date, signature100: built.signatureValue.slice(0, 100) }).where(eq(invoiceChain.environment, inv.environment));
  });
  return submit(id, s.cert);
}

/** Gipuzkoa's answer as a status. Service-unavailable codes (006 alta, 012 anulación), a network failure,
 *  a non-200 or an unparsable answer = still pending: repeat the same request. "Already done" (005 alta:
 *  this file was received before — the first POST's answer was lost; 011 anulación: already annulled)
 *  = received. */
const CODES = { alta: { unavailable: "006", done: "005" }, baja: { unavailable: "012", done: "011" } } as const;
function outcome(reply: TbaiReply, kind: keyof typeof CODES): { status: TbaiStatus; messages: TbaiMessage[]; csv: string | null } {
  const { unavailable, done } = CODES[kind];
  if ("error" in reply) return { status: "pending", messages: [{ code: "network", es: reply.error, eu: reply.error }], csv: null };
  const a: TbaiAnswer = reply.status === 200 ? parseResponse(reply.body) : { estado: null, messages: [] };
  if (a.estado === null) {
    const why = `Unexpected answer (HTTP ${reply.status}): ${reply.body.slice(0, 200)}`;
    return { status: "pending", messages: [{ code: "answer", es: why, eu: why }], csv: null };
  }
  if (a.estado === "00") return { status: "received", messages: a.messages, csv: a.csv ?? null };
  if (a.messages.some((m) => m.code === done)) return { status: "received", messages: a.messages, csv: null };
  return { status: a.messages.some((m) => m.code === unavailable) ? "pending" : "rejected", messages: a.messages, csv: null };
}

async function submit(id: string, cert: Certificate) {
  const inv = await getInvoice(id);
  const o = outcome(await postTbai(inv.environment, "alta", inv.xml!, cert), "alta");
  // A late answer never takes a received invoice back (a second POST of the same file is a duplicate).
  await db.update(invoice).set({ tbaiStatus: o.status, tbaiMessages: o.messages, tbaiCsv: o.csv, sentAt: new Date() })
    .where(and(eq(invoice.id, id), or(sql`${invoice.tbaiStatus} is null`, ne(invoice.tbaiStatus, "received"))));
  if (o.status === "received") await received(id);
  return getInvoice(id);
}

/** After receipt: what receipt implies, then production mails it.
 *  ponytail: a `prep` invoice is not mailed by itself (a test invoice never reaches a tenant unasked);
 *  the panel's Send mails one on purpose. */
async function received(id: string) {
  const inv = await afterReceipt(id);
  if (inv.environment === "prod") background(() => mailInvoice(id));
}

/** The PDF, rendered once, and a corrective's original marked `rectified`. Idempotent, so Send runs it
 *  again for an invoice whose PDF was never stored (a crash or a deploy between receipt and render). */
async function afterReceipt(id: string) {
  const inv = await getInvoice(id);
  const corrects = inv.correctsInvoiceId ? await getInvoice(inv.correctsInvoiceId) : null;
  if (!inv.hasPdf) {
    const pdf = await renderInvoicePdf({
      kind: inv.kind, environment: inv.environment, series: inv.series, number: inv.number!, issuedAt: inv.issuedAt!, dueDate: inv.dueDate,
      issuer: inv.issuer!, recipient: inv.recipient!, lines: inv.lines, tbaiId: inv.tbaiId!, qrUrl: inv.qrUrl!,
      corrects: corrects ? { series: corrects.series, number: corrects.number!, issuedAt: corrects.issuedAt!, code: inv.correctiveCode ?? "R1" } : null,
    });
    await db.update(invoice).set({ pdf }).where(eq(invoice.id, id));
  }
  if (corrects) await db.update(invoice).set({ status: "rectified" }).where(and(eq(invoice.id, corrects.id), inArray(invoice.status, ["open", "paid"])));
  return inv;
}

// --- after issue -------------------------------------------------------------------------------------------

const day = (iso: string) => iso.split("-").reverse().join("/");
const eur = (cents: number) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cents / 100);

/** To the tenant's billing email now (else the one it had at issue), from facturacion@, the PDF attached.
 *  Never throws: a failure lands on `mailError`, and Send again retries. */
export async function mailInvoice(id: string) {
  if ((await getInvoice(id)).tbaiStatus !== "received") throw new ORPCError("CONFLICT", { message: "Only a received invoice is mailed." });
  await afterReceipt(id);
  const [row] = await db.select({ pdf: invoice.pdf }).from(invoice).where(eq(invoice.id, id)).limit(1);
  const inv = await getInvoice(id);
  if (!row?.pdf) throw new ORPCError("CONFLICT", { message: "The invoice has no PDF." });
  const to = (await profileOf(inv.tenantId))?.email ?? inv.recipient!.email;
  const number = `${inv.series}-${inv.number}`;
  const { error } = await sendMail({
    to, subject: `Factura ${number} de ${inv.issuer!.legalName}`, fromName: inv.issuer!.legalName, sender: "facturacion",
    body: InvoiceMail({ issuerName: inv.issuer!.legalName, number, total: eur(inv.totalCents), dueDate: day(inv.dueDate), iban: inv.issuer!.iban, test: inv.environment === "prep" }),
    attachments: [{ filename: `Factura-${number}.pdf`, content: row.pdf }],
  });
  await db.update(invoice).set(error ? { mailError: error } : { mailedAt: new Date(), mailError: null }).where(eq(invoice.id, id));
  return getInvoice(id);
}

/** Payment is by transfer, marked by hand (`paidAt` yyyy-mm-dd); null takes a mistaken mark back. A
 *  `rectified` invoice keeps that status — its paid mark is `paidAt` alone (what it still owed, net of its
 *  correctives, is settled); correctives follow their original and are never marked themselves. */
export async function markPaid(id: string, paidAt: string | null) {
  const inv = await getInvoice(id);
  const rectified = inv.status === "rectified";
  const ok = inv.kind === "ordinary" && inv.tbaiStatus === "received" && (paidAt
    ? inv.status === "open" || (rectified && !inv.paidAt)
    : inv.status === "paid" || (rectified && !!inv.paidAt));
  if (!ok) throw new ORPCError("CONFLICT", { message: paidAt ? "Only an open, received invoice is marked paid." : "It is not marked paid." });
  await db.update(invoice).set({ status: rectified ? "rectified" : paidAt ? "paid" : "open", paidAt }).where(eq(invoice.id, id));
  return getInvoice(id);
}

/** For an invoice that should never have existed (a mistake), open only; a corrective is the tool for a
 *  wrong amount. The annulment file is not part of the chain. 011 (already annulled) counts as done. */
export async function annulInvoice(id: string) {
  const inv = await getInvoice(id);
  if (inv.status !== "open" || inv.tbaiStatus !== "received") throw new ORPCError("CONFLICT", { message: "Only an open, received invoice can be annulled." });
  const cert = await loadCertificate();
  const i = inv.issuer!;
  const { xml } = sign(anulacionXml({
    issuer: { nif: i.nif, name: i.legalName }, series: inv.series, number: String(inv.number), date: madrid(inv.issuedAt!).date,
    software: { license: i.tbaiLicense, developerNif: i.developerNif, name: i.softwareName, version: i.softwareVersion },
  }), cert, new Date());
  const o = outcome(await postTbai(inv.environment, "baja", xml, cert), "baja");
  const done = o.status === "received";
  await db.update(invoice).set({
    annulmentXml: xml, annulmentStatus: done ? "received" : o.status, annulmentMessages: o.messages,
    ...(done ? { status: "annulled" as const, annulledAt: new Date() } : {}),
  }).where(eq(invoice.id, id));
  return getInvoice(id);
}

/** What a tenant's Settings lists: its issued, received production invoices, the fields it needs. */
export async function tenantInvoices(tenantId: string) {
  const today = madrid(new Date()).iso;
  const rows = await db.select({
    id: invoice.id, kind: invoice.kind, series: invoice.series, number: invoice.number, issuedAt: invoice.issuedAt,
    dueDate: invoice.dueDate, totalCents: invoice.totalCents, status: invoice.status, paidAt: invoice.paidAt,
  }).from(invoice).where(and(eq(invoice.tenantId, tenantId), visibleToTenant)).orderBy(desc(invoice.issuedAt));
  // A credit (a corrective) is never overdue; a rectified original is until it is marked paid.
  return rows.map(({ paidAt, ...r }) => ({
    ...r, overdue: r.kind === "ordinary" && !paidAt && (r.status === "open" || r.status === "rectified") && r.dueDate < today,
  }));
}

/** A tenant's own invoice PDF, by the same visibility rule; null for anything it may not see. */
export async function tenantInvoicePdf(tenantId: string, id: string) {
  const [row] = await db.select({ series: invoice.series, number: invoice.number, pdf: invoice.pdf }).from(invoice)
    .where(and(eq(invoice.id, id), eq(invoice.tenantId, tenantId), visibleToTenant)).limit(1);
  return row?.pdf ? { name: `Factura-${row.series}-${row.number}.pdf`, mime: "application/pdf", data: row.pdf } : null;
}

/** The panel's PDF of any invoice: the stored one once received, else a preview drawn now — a draft from
 *  its saved lines with the workspace's and Confire's current details, an unreceived one from the copies
 *  it was issued with — watermarked and without TBAI id or QR. A preview is never stored or sent. */
export async function invoicePreview(id: string): Promise<{ name: string; data: Buffer }> {
  const inv = await getInvoice(id);
  const stored = inv.hasPdf ? await invoicePdf(id) : null;
  if (stored) return { name: `Factura-${inv.series}-${inv.number}.pdf`, data: stored };
  if (!inv.lines.length) throw new ORPCError("CONFLICT", { message: "Add a line to preview the invoice." });
  const empty = { legalName: "", nif: "", street: "", postalCode: "", city: "", province: "" };
  const issuer = inv.issuer ?? { ...empty, iban: "", paymentTerms: "", tbaiLicense: "", developerNif: "", softwareName: "", softwareVersion: "", ...(await issuerStatus()).settings };
  const recipient = inv.recipient ?? (await profileOf(inv.tenantId)) ?? { ...empty, email: "" };
  const corrects = inv.correctsInvoiceId ? await getInvoice(inv.correctsInvoiceId) : null;
  const data = await renderInvoicePdf({
    kind: inv.kind, environment: inv.environment, series: inv.series, number: inv.number, issuedAt: inv.issuedAt, dueDate: inv.dueDate,
    issuer, recipient, lines: inv.lines, tbaiId: null, qrUrl: null, preview: inv.status === "draft" ? "draft" : "pending",
    corrects: corrects?.number ? { series: corrects.series, number: corrects.number, issuedAt: corrects.issuedAt!, code: inv.correctiveCode ?? "R1" } : null,
  });
  return { name: inv.number === null ? "Factura-borrador.pdf" : `Factura-${inv.series}-${inv.number}-sin-recibir.pdf`, data };
}

/** The stored PDF (null before receipt) — for the download routes. */
async function invoicePdf(id: string): Promise<Buffer | null> {
  const [row] = await db.select({ pdf: invoice.pdf }).from(invoice).where(eq(invoice.id, id)).limit(1);
  return row?.pdf ?? null;
}

