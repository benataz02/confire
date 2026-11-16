import { date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { z } from "zod";
import { organization } from "./auth.ts";
import { bytea } from "./configurator.ts";

// Billing (admin-panel spec 2026-11-16 §5.4–§5.5, phase 2): each tenant's billing details, Confire's own
// issuer settings, and the TicketBAI invoices Confire issues to tenants. apps/server/src/billing/invoices.ts
// is the only writer of every table here.

// --- the tenant's billing details (§5.4) ------------------------------------------------------------------

export type BillingProfileInput = {
  legalName: string; nif: string; street: string; postalCode: string; city: string; province: string; email: string;
};
export const BILLING_PROFILE_FIELDS = ["legalName", "nif", "street", "postalCode", "city", "province", "email"] as const;
/** The wire shape (lengths only): profileProblems is the rule, so a refusal names each field. */
export const BillingProfileZ = z.object({
  legalName: z.string().max(120), nif: z.string().max(20), street: z.string().max(200), postalCode: z.string().max(10),
  city: z.string().max(80), province: z.string().max(80), email: z.string().max(200),
});

const DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

/** A Spanish tax id with its check character: DNI, NIE (X/Y/Z) or CIF. Case and outer spaces ignored.
 *  ponytail: K/L/M NIFs (minors, non-residents without NIE) are refused; no tenant is one. */
export function nifValid(raw: string): boolean {
  const s = raw.trim().toUpperCase();
  let m = s.match(/^([XYZ]?)(\d{7,8})([A-Z])$/);
  if (m && m[1]!.length + m[2]!.length === 8) {
    const nie = m[1] ? String("XYZ".indexOf(m[1])) : ""; // X/Y/Z count as 0/1/2
    return DNI_LETTERS[Number(nie + m[2]) % 23] === m[3];
  }
  m = s.match(/^([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/);
  if (!m) return false;
  const d = m[2]!.split("").map(Number);
  let sum = 0;
  d.forEach((x, i) => { sum += i % 2 ? x : Math.floor((2 * x) / 10) + ((2 * x) % 10); });
  const c = (10 - (sum % 10)) % 10;
  const letter = "JABCDEFGHI"[c]!, digit = String(c);
  if ("PQRSNW".includes(m[1]!)) return m[3] === letter;
  if ("ABEH".includes(m[1]!)) return m[3] === digit;
  return m[3] === letter || m[3] === digit;
}

/** Field → problem code (`required`, `nif`, `postalCode`, `email`); empty = valid. Country is Spain. */
export function profileProblems(p: BillingProfileInput): Partial<Record<keyof BillingProfileInput, string>> {
  const out: Partial<Record<keyof BillingProfileInput, string>> = {};
  for (const k of BILLING_PROFILE_FIELDS) if (!p[k]?.trim()) out[k] = "required";
  if (!out.nif && !nifValid(p.nif)) out.nif = "nif";
  if (!out.postalCode && !/^\d{5}$/.test(p.postalCode.trim())) out.postalCode = "postalCode";
  if (!out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())) out.email = "email";
  return out;
}

export const billingProfile = pgTable("billing_profile", {
  tenantId: text("tenant_id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  legalName: text("legal_name").notNull(),
  nif: text("nif").notNull(),
  street: text("street").notNull(),
  postalCode: text("postal_code").notNull(),
  city: text("city").notNull(),
  province: text("province").notNull(),
  email: text("email").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

// --- Confire as the issuer (§5.5 *Issuer settings*): one row ---------------------------------------------

export const billingIssuer = pgTable("billing_issuer", {
  id: text("id").primaryKey().default("confire"),
  legalName: text("legal_name").notNull().default(""),
  nif: text("nif").notNull().default(""),
  street: text("street").notNull().default(""),
  postalCode: text("postal_code").notNull().default(""),
  city: text("city").notNull().default(""),
  province: text("province").notNull().default(""),
  iban: text("iban").notNull().default(""),
  paymentTerms: text("payment_terms").notNull().default(""),
  tbaiLicense: text("tbai_license").notNull().default(""),
  developerNif: text("developer_nif").notNull().default(""),
  softwareName: text("software_name").notNull().default("Confire"),
  softwareVersion: text("software_version").notNull().default("1.0"),
  /** The .p12/.pfx, base64, then crypto.ts encryptSecret; and its password, encrypted. Never answered. */
  p12: text("p12"),
  p12Password: text("p12_password"),
  certSubject: text("cert_subject"),
  certIssuer: text("cert_issuer"),
  certNotAfter: timestamp("cert_not_after", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// --- invoices (§5.5 *Data*) ------------------------------------------------------------------------------

export type TbaiEnvironment = "prep" | "prod";
export type InvoiceStatus = "draft" | "open" | "paid" | "rectified" | "annulled";
export type TbaiStatus = "pending" | "received" | "rejected";
/** Cents and percent, as billing/ticketbai/money.ts computes them. */
export type InvoiceLine = { description: string; quantity: number; unitPrice: number; vatRate: number };
/** Gipuzkoa's validation results, warnings included (codes 007–014 come with a received invoice). */
export type TbaiMessage = { code: string; es: string; eu: string };
export type IssuerCopy = {
  legalName: string; nif: string; street: string; postalCode: string; city: string; province: string;
  iban: string; paymentTerms: string; tbaiLicense: string; developerNif: string; softwareName: string; softwareVersion: string;
};
/** The invoice it was chained to (null = the first): Re-issue signs against the same one. */
export type ChainLink = { series: string; number: string; date: string; signature100: string } | null;

export const invoice = pgTable("invoice", {
  id: text("id").primaryKey(),
  // No cascade: an issued invoice outlives its tenant (a workspace with invoices cannot be deleted).
  tenantId: text("tenant_id").notNull().references(() => organization.id),
  environment: text("environment").$type<TbaiEnvironment>().notNull(),
  kind: text("kind").$type<"ordinary" | "corrective">().notNull().default("ordinary"),
  series: text("series").notNull(),
  /** Null while a draft. */
  number: integer("number"),
  /** Sent as FechaExpedicionFactura / HoraExpedicionFactura (Europe/Madrid). */
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  dueDate: date("due_date", { mode: "string" }).notNull(),
  status: text("status").$type<InvoiceStatus>().notNull().default("draft"),
  paidAt: date("paid_at", { mode: "string" }),
  recipient: jsonb("recipient").$type<BillingProfileInput>(),
  issuer: jsonb("issuer").$type<IssuerCopy>(),
  lines: jsonb("lines").$type<InvoiceLine[]>().notNull().default([]),
  baseCents: integer("base_cents").notNull().default(0),
  vatCents: integer("vat_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull().default(0),
  correctsInvoiceId: text("corrects_invoice_id"),
  correctiveCode: text("corrective_code").$type<"R1" | "R2" | "R3" | "R4" | "R5">(),
  previous: jsonb("previous").$type<ChainLink>(),
  xml: text("xml"),
  signatureValue: text("signature_value"),
  tbaiId: text("tbai_id"),
  qrUrl: text("qr_url"),
  tbaiStatus: text("tbai_status").$type<TbaiStatus>(),
  tbaiCsv: text("tbai_csv"),
  tbaiMessages: jsonb("tbai_messages").$type<TbaiMessage[]>(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  annulmentXml: text("annulment_xml"),
  annulmentStatus: text("annulment_status").$type<TbaiStatus>(),
  annulmentMessages: jsonb("annulment_messages").$type<TbaiMessage[]>(),
  annulledAt: timestamp("annulled_at", { withTimezone: true }),
  /** Rendered once, after receipt: a later template change never alters an invoice already sent. */
  pdf: bytea("pdf"),
  mailedAt: timestamp("mailed_at", { withTimezone: true }),
  mailError: text("mail_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdBy: text("created_by"),
}, (t) => [
  index("invoice_tenant_idx").on(t.tenantId),
  // Numbering is gap-free by the chain lock; this makes a duplicate impossible besides.
  uniqueIndex("invoice_number_uq").on(t.environment, t.series, t.number),
]);

/** One row per environment: the last issued invoice, which the next one chains to. Locked FOR UPDATE by
 *  every issue — the one lock that keeps numbering gap-free and the chain linear. */
export const invoiceChain = pgTable("invoice_chain", {
  environment: text("environment").$type<TbaiEnvironment>().primaryKey(),
  invoiceId: text("invoice_id").notNull(),
  series: text("series").notNull(),
  number: text("number").notNull(),
  /** dd-mm-yyyy, as FechaExpedicionFacturaAnterior wants it. */
  date: text("date").notNull(),
  signature100: text("signature100").notNull(),
});
