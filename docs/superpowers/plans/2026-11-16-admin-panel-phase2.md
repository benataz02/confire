# Admin panel phase 2 — billing details and TicketBAI invoicing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every tenant gives its billing details; the operator issues TicketBAI invoices (Gipuzkoa) to tenants from
`admin.<DOMAIN>`: signed, chained, submitted, PDF'd with QR, mailed, marked paid, corrected or annulled.

**Architecture:** `apps/server/src/billing/` — `ticketbai/` pure parts (CRC-8, TBAI id, QR URL, XML, XAdES-EPES
signer, PKCS#12 reader, response parser) and a sender seam; `invoices.ts` the only writer of the invoice tables;
`pdf.tsx` the PDF. The admin router (admin listener only) drives it; the staff router and app carry the tenant's
side (onboarding step, Settings → Billing, notice, PDF download).

**Tech Stack:** Bun `node:crypto` (SHA-256, RSA), `node-forge` (PKCS#12 only), `qrcode`, `@react-pdf/renderer`,
Drizzle, oRPC v2, React + UI5. All three new packages spiked under Bun on 2026-11-16 (OpenSSL 3 and legacy .p12
both read; a PDF with a QR renders in ~30 ms).

**Spec:** `docs/superpowers/specs/2026-11-16-admin-panel-design.md` (phase 2 sections).

## Global Constraints

- §8 resolved on 2026-11-16 (record these in the spec's §8 in Task 8):
  - alta `https://tbai-z.egoitza.gipuzkoa.eus/sarrerak/alta`, anulación `…/sarrerak/baja`; `prep`: host
    `tbai-z.prep.gipuzkoa.eus`. QR base `https://tbai.egoitza.gipuzkoa.eus/qr/`, `prep` `https://tbai.prep.gipuzkoa.eus/qr/`.
  - `SigPolicyHash` = SHA-256 `4LDJbY5hqHHHX858s9QV1P8yVGzo6H23P/iNRRv+PnQ=` (computed: the policy PDF v1.2 served at
    `https://www.gipuzkoa.eus/ticketbai/sinadura` today; Gipuzkoa's 2024 sample still carries v1.1's hash).
  - `Estado` `00` = received; anything else = rejected; no `Estado` = unparsable (repeat).
  - CRC-8: poly 0x07, init 0, no reflection, no xorout, over UTF-8, written as 3 decimal digits. Fixed vector:
    `crc8("TBAI-00000006Y-251019-btFpwP8dcLGAF-") === "237"` (Annex V).
  - QR: `<base>?id=<enc>&s=<enc>&nf=<enc>&i=<enc>` then `&cr=<crc8 of everything before &cr>`; `i` is exactly
    `ImporteTotalFactura`'s text; error correction M; printed 30–40 mm (we print 35 mm).
- XML: TicketBAI schema 1.2.2 (`IDVersionTBAI` `1.2`), namespaces `T` = `urn:ticketbai:emision` /
  `urn:ticketbai:anulacion`, `ds`, `xades` = `http://uri.etsi.org/01903/v1.3.2#`. Text escapes `&`, `<`, `>`.
- Signature: enveloped, RSA-SHA256, digests SHA-256, inclusive C14N 1.0 (`http://www.w3.org/TR/2001/REC-xml-c14n-20010315`).
  SignedProperties: `SigningTime`, `SigningCertificateV2` (CertDigest only — what barnetik/ticketbai ships in
  production), `SignaturePolicyIdentifier` (Identifier + SPURI = the policy URL), `DataObjectFormat` (MimeType
  `text/xml`, ObjectReference = the document reference). No timestamp.
- Money in integer cents; VAT per rate on the sum of that rate's bases, half-up. Detail line `ImporteTotal` includes
  VAT (Gipuzkoa's sample: 4 × 25 at 21 % → `121.00`). Amounts written with 2 decimals.
- Dates and times in `Europe/Madrid`. Series `F<yyyy>` / `R<yyyy>`, numbers from 1, one chain per environment.
- `TICKETBAI_ENV` = `prep` (default) | `prod`, read with `||`. Tests never reach Gipuzkoa or Resend.
- Mail from `facturacion@mail.<DOMAIN>`, always Spanish. `facturacion` reserved as a slug (tenant.ts and host.ts).
- Certificate and its password `encryptSecret`ed; never answered by any procedure (subject, issuer, expiry only).
- Tenant reads go through the membership join; tenants never see drafts, `prep` invoices or non-`received` ones.

## Review Focus

1. Two operators' tabs (or a double click) issuing at once → one gets the next number, the other is refused; no
   gap, no fork. *Test in Task 3: two concurrent `issueInvoice` calls.*
2. An invoice stuck `pending` (network down) → nothing else can be issued in that environment until Resend gets it
   received. *Test in Task 3.*
3. Profile or issuer changed after issue → the PDF, XML and re-sent mail still show what was issued. *Test in Task 3.*
4. A tenant admin asking for another tenant's invoice id in the file route, or for a `prep`/draft one → 404.
   *Test in Task 5.*
5. Names with `&`, `<`, accents (`Ñ`, `€`) in a line or a legal name → valid XML whose digest still verifies.
   *Test in Task 1 (xmlsec1 verifies a signed file with such text).*

---

### Task 1: TicketBAI pure core

**Files:**
- Create: `apps/server/src/billing/ticketbai/{crc8.ts,ids.ts,money.ts,xml.ts,sign.ts,certificate.ts,response.ts}`
- Create: `apps/server/test/fixtures/tbai/{test.p12,ticketbaiv1-2-2.xsd,anula_ticketbaiv1-2-2.xsd,xmldsig-core-schema.xsd}`
  (p12: self-signed RSA-2048, password `test`, made with `openssl req -x509` + `openssl pkcs12 -export`)
- Test: `apps/server/test/ticketbai.test.ts`
- Modify: `apps/server/package.json` (add `node-forge`, `@types/node-forge`)

**Interfaces — Produces:**
- `crc8(s: string): string` (3 digits)
- `tbaiId(nif: string, issued: Date, signatureValue: string): string`;
  `qrUrl(env: TbaiEnv, id: string, series: string, number: string, total: string): string`; `type TbaiEnv = "prep" | "prod"`;
  `ENDPOINTS: Record<TbaiEnv, { alta: string; baja: string; qr: string }>`
- `type Line = { description: string; quantity: number; unitPrice: number /* cents */; vatRate: number /* % */ }`;
  `totals(lines: Line[]): { base: number; vat: number; total: number; byRate: { rate: number; base: number; vat: number }[]; lineTotals: number[] }` (cents);
  `amount(cents: number): string` (`"121.00"`, `"-5.00"`)
- `madrid(d: Date): { date: string /* dd-mm-yyyy */; time: string /* HH:MM:SS */; ddmmyy: string; iso: string /* yyyy-mm-dd */ }`
- `type Party`, `type Software`, `type Previous = { series: string; number: string; date: string; signature100: string } | null`;
  `altaXml(input: AltaInput): string` and `anulacionXml(input: AnulacionInput): string` — unsigned, canonical, no
  whitespace between elements, no XML declaration, root declares only `xmlns:T`
- `sign(unsigned: string, cert: Certificate, now: Date): { xml: string; signatureValue: string }`
- `readP12(p12: Buffer, password: string): Certificate` where
  `type Certificate = { keyPem: string; certPem: string /* leaf + chain */; certDer: Buffer; subject: string; issuer: string; notAfter: Date }`
- `parseResponse(xml: string): { estado: string | null; id?: string; csv?: string; receivedAt?: string; messages: { code: string; es: string; eu: string }[] }`

- [ ] **Step 1: Write the failing tests** — `crc8` vector `237`; `tbaiId("00000006Y", <25-10-2019 Madrid>, "btFpwP8dcLGAF…")`
  → `"TBAI-00000006Y-251019-btFpwP8dcLGAF-237"`; `qrUrl` ends `&cr=` + crc8 of its prefix and starts with the `prep`
  base for `prep`; `totals` of `[4 × 2500 @21, 1 × 1001 @21, 1 × 333 @10]` → VAT per rate rounded half-up,
  `lineTotals[0] === 12100`; `madrid(new Date("2026-03-29T00:30:00Z")).time === "01:30:00"` (DST day);
  `altaXml` with `&`/`<`/`Ñ€` in names validates against the 1.2.2 XSD after `sign` (xmllint, `test.skipIf(!Bun.which("xmllint"))`);
  `sign` → recompute both reference digests from the output with our own c14n-free rule (the document is emitted
  canonical) and verify the RSA signature over the canonical `SignedInfo` with `crypto.verify`; **xmlsec1 verifies
  the signed file** (`xmlsec1 --verify --id-attr:Id SignedProperties --trusted-pem cert.pem`, skipIf absent);
  `readP12` of the fixture → subject contains `TicketBAI Test`, wrong password throws;
  `parseResponse` of a received sample (`Estado` `00`, a warning `ResultadosValidacion` 010) and of a rejected one,
  and of `"<html>"` → `estado: null`.
- [ ] **Step 2: Run** `bun test apps/server/test/ticketbai.test.ts` — FAIL (modules missing).
- [ ] **Step 3: Implement.** The signer's canonical-form rule: inclusive C14N of a subtree renders every namespace in
  scope on its apex, sorted by prefix by code point — so canonical `SignedInfo` carries `xmlns:T` then `xmlns:ds`, and
  canonical `SignedProperties` carries `xmlns:T`, `xmlns:ds`, `xmlns:xades`. Emit `ds:Signature` with `xmlns:ds` on
  itself and `xades:QualifyingProperties` with `xmlns:xades` on itself, so the in-document text differs from the
  digested text only by those added declarations. Empty elements as `<a></a>`. Reference 1: `URI=""`, transforms
  enveloped-signature then C14N; digest = SHA-256 of the unsigned document. `KeyInfo` carries the leaf
  `X509Certificate`. Ids from `crypto.randomUUID()`.
- [ ] **Step 4: Run** the test — PASS (and the xmllint/xmlsec1 checks ran, not skipped, on this machine).
- [ ] **Step 5: Commit** `feat(billing): TicketBAI core — CRC-8, TBAI id, QR, XML, XAdES-EPES signer`

### Task 2: Schema, profile rules, migration

**Files:**
- Create: `packages/db/src/schema/billing.ts`; `packages/db/src/billing.ts` (pure rules, exported from `@confire/db`)
- Modify: `packages/db/src/schema/index.ts`, `packages/db/src/index.ts`
- Create: `packages/db/drizzle/00NN_billing.sql` (`bun run db:generate`)
- Test: `apps/server/test/billing-profile.test.ts`

**Interfaces — Produces:**
- Tables per spec §5.4/§5.5: `billingProfile` (PK `tenantId` → organization cascade), `billingIssuer` (PK `id` text
  `"confire"`; `p12`/`p12Password` encrypted text; `certSubject`, `certIssuer`, `certNotAfter`), `invoice` (columns
  of §5.5 plus `previous` jsonb `Previous` — the predecessor it was chained to, which Re-issue reuses), `invoiceChain`
  (PK `environment`).
- `type BillingProfileInput = { legalName; nif; street; postalCode; city; province; email }` (strings);
  `profileProblems(p: BillingProfileInput): Partial<Record<keyof BillingProfileInput, string>>` (codes:
  `required`, `nif`, `postalCode`, `email`); `nifValid(s: string): boolean` (DNI, NIE, CIF incl. check char).
- [ ] **Step 1: Failing tests** — `nifValid`: `12345678Z` ✓, `12345678A` ✗, `X1234567L` ✓, `B12345674` ✓ (CIF digit),
  `P2000000F` ✓ (CIF letter), `B1234567` ✗; `profileProblems` flags a 4-digit postcode and a bad email.
- [ ] **Step 2: Run** — FAIL. **Step 3:** implement; `bun run db:push`, `bun run db:test`, `bun run db:generate`.
- [ ] **Step 4: Run** — PASS. **Step 5: Commit** `feat(billing): billing schema and profile rules`

### Task 3: invoices.ts — the only writer; sender, PDF, mail

**Files:**
- Create: `apps/server/src/billing/invoices.ts`, `apps/server/src/billing/sender.ts`, `apps/server/src/billing/pdf.tsx`,
  `apps/server/src/mail/invoice-mail.tsx`
- Modify: `apps/server/src/mail/mailer.ts` (`attachments?: { filename: string; content: Buffer }[]` on `Mail`, single
  sends only; `SentMail.attachments` names for tests), `apps/server/src/tenant.ts` + `packages/ui/src/host.ts`
  (`facturacion` in `RESERVED`), `apps/server/package.json` (`qrcode`, `@types/qrcode`, `@react-pdf/renderer`)
- Test: `apps/server/test/invoices.test.ts`

**Interfaces — Produces** (all take the acting operator's `userId` where they write):
- `tbaiEnv(): TbaiEnv`; `issuerStatus(): Promise<{ settings; certificate: { subject; issuer; notAfter } | null; complete: boolean }>`;
  `saveIssuer(input, userId)`; `uploadCertificate(p12: Buffer, password: string)` (parses first — a wrong password is
  `BAD_REQUEST`)
- `saveProfile(tenantId, input: BillingProfileInput, userId)` (validates with `profileProblems`), `profileOf(tenantId)`
- `createDraft(tenantId, userId)`, `updateDraft(id, { lines, dueDate, correctiveCode? })`, `deleteDraft(id)`
- `issueInvoice(id, userId)`: §5.5 Issue steps 1–3; refusals are `PRECONDITION_FAILED` with a reason code
  (`profile`, `issuer`, `certificate`, `pending` — naming the blocking invoice)
- `resendInvoice(id)` (re-posts the stored file; only `pending`), `reissueInvoice(id)` (only `rejected`; same
  number and `previous`, now's date/time; moves `invoice_chain`'s date/signature), `mailInvoice(id)`,
  `markPaid(id, paidAt: string | null)`, `createCorrective(id, userId)` (draft in `R<yyyy>`, lines negated by
  quantity, `correctiveCode` `R1`), `annulInvoice(id)` (only `open` + `received`)
- `listInvoices(tenantId, { tenantView: boolean })`, `getInvoice(id)` (never `p12`), `unpaidByTenant(env)` →
  `Map<tenantId, { cents; overdue: number }>`
- `sender.ts`: `postTbai(kind: "alta" | "baja", xml, cert): Promise<{ status: number; body: string } | { error: string }>`
  — Bun `fetch` with `tls: { cert, key }` when a certificate is configured *and* `TICKETBAI_SEND` is not `"off"`;
  the test preload sets `TICKETBAI_SEND=off`, then it pushes to `tbaiOutbox` and answers `fakeTbai.next` (default:
  a received `00` response). Exports `tbaiOutbox`, `fakeTbai`.
- `renderInvoicePdf(inv): Promise<Buffer>` (Spanish, A4, QR 35 mm with the TBAI id on one line under it at the
  bottom, TEST watermark for `prep`)
- [ ] **Step 1: Failing tests** — issue numbers `F<yyyy>-1` then `-2`, the second's `previous.signature100` = the
  first's first 100 chars; issuing while the first is `pending` (`fakeTbai.next` = `{ error }`) → `pending` refusal;
  Resend makes it `received`, then the next issues; two concurrent `issueInvoice` on two drafts → one wins, numbers
  have no gap; a rejected (`Estado 01`, code 004) invoice → `rejected`, Re-issue → `received` with the same number;
  warnings 010 stored on `tbaiMessages`; received → PDF stored (`%PDF`), one `devOutbox` mail from `facturacion@`
  with the PDF attachment and a Spanish subject; changing the profile after issue leaves `recipient` and the stored
  PDF unchanged; corrective issues in `R<yyyy>` and sets the original `rectified`; annul posts to `baja` and sets
  `annulled`; `markPaid` / revert; a draft without a complete profile is refused `profile`.
- [ ] **Step 2: Run** — FAIL. **Step 3:** implement (lock `invoice_chain` `FOR UPDATE` in the issue transaction, as
  `models.ts` does; POST after commit; a send never throws). **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(billing): invoices — issue, chain, submit, PDF, mail, correct, annul`

### Task 4: Admin router, file routes, Unpaid

**Files:**
- Modify: `apps/server/src/admin/orpc/router.ts` (`billing.issuer.{get,save,uploadCertificate}`,
  `billing.profile.{get,save}`, `invoices.{list,get,create,update,remove,issue,resend,reissue,mail,markPaid,corrective,annul}`),
  `apps/server/src/admin/index.ts` (`/files/invoices/:file` — `<id>.pdf|.xml`, gated by `operatorDenial`),
  `apps/server/src/admin/monitor.ts` (`WorkspaceRow.unpaid: { cents: number; overdue: number }` for the current env)
- Test: `apps/server/test/admin-billing.test.ts`
- [ ] **Step 1: Failing tests** — a non-operator gets `FORBIDDEN` on `invoices.issue`; `billing.issuer.get` never
  contains the p12 or the password; the file route serves a PDF to the operator and 401/403 otherwise;
  `listWorkspaces` shows `unpaid` for an open overdue invoice.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS). **Step 5: Commit** `feat(admin): billing procedures and invoice downloads`

### Task 5: Tenant side — server

**Files:**
- Create: `apps/server/src/orpc/routers/billing.ts` (`profile` + `saveProfile` adminProcedure; `invoices`
  adminProcedure (issued, `received`, non-`prep`); `onboardingSave` sessionProcedure through `ownedTenant`)
- Modify: `apps/server/src/orpc/routers/sap.ts` (export `ownedTenant`; `lobby.workspace.needsBilling` = admin && no
  profile && no `sap_connection`), `apps/server/src/orpc/router.ts`, `apps/server/src/files.ts`
  (`/files/:tenant/invoices/:id.pdf`, `whoFor("internal")` + `isAdmin`, the same visibility rule), `home.overview`
  gains `billingMissing` for admins
- Test: `apps/server/test/billing-tenant.test.ts`
- [ ] **Step 1: Failing tests** — another tenant's invoice id → 404; a `prep` or draft id → 404; a member (not admin)
  → 403; `lobby` says `needsBilling` for a fresh workspace and not once a profile or a `sap_connection` exists;
  `saveProfile` refuses a bad NIF with the field named.
- [ ] **Step 2–4:** run, implement, run. **Step 5: Commit** `feat(billing): the tenant's billing details and invoices`

### Task 6: Tenant side — app

**Files:**
- Modify: `apps/app/src/routes/onboarding.tsx` (step `"billing"` between company and agent; `SetupSteps` gets three
  steps), `apps/app/src/routes/$slug/settings.tsx` (tab `billing`), `apps/app/src/routes/$slug/index.tsx` (notice),
  `apps/app/src/i18n/messagebundle_{en,es}.properties`
- Create: `apps/app/src/components/settings/BillingSettings.tsx` (profile form + issued invoices with PDF links).
  Onboarding draws the seven fields as `AuthField`s, Settings as a UI5 `Form`; they share only `profileProblems`.
- [ ] **Step 1:** `bunx tsc -p apps/app/tsconfig.json --noEmit` and `bun --cwd apps/app build` pass.
- [ ] **Step 2:** headless probe (memory: playwright-core + cached chromium): a fresh signup reaches the billing step
  after the company, a bad NIF shows its message, saving moves to the agent step; Settings → Billing saves.
- [ ] **Step 3: Commit** `feat(app): billing step in onboarding, Settings → Billing, notice`

### Task 7: Admin SPA

**Files:**
- Create: `apps/admin/src/routes/settings.tsx` (issuer form, certificate upload, expiry warning from 30 days),
  `apps/admin/src/routes/invoices.$id.tsx` (draft editor: lines grid, due date, corrective code; issued: TBAI state,
  warnings prominent, actions per state; PDF/XML links), `apps/admin/src/components/BillingProfileForm.tsx`
- Modify: `apps/admin/src/routes/workspaces.$id.tsx` (sections *Invoices* + *Billing details*),
  `apps/admin/src/routes/index.tsx` (Unpaid column, EUR), `apps/admin/src/components/AdminShell.tsx` (Settings item)
- [ ] **Step 1:** `bunx tsc -p apps/admin/tsconfig.json --noEmit`; `bun --cwd apps/admin build`.
- [ ] **Step 2:** headless probe against a dev stack with a fake operator: create a draft, issue it (prep, test p12,
  `TICKETBAI_SEND=off`), see `received`, download the PDF.
- [ ] **Step 3: Commit** `feat(admin): invoices, issuer settings, billing details`

### Task 8: Pre-production check, docs, deploy

**Files:**
- Create: `scripts/tbai-prep.ts` (hand-run: signs a sample invoice with a real .p12 + test licence from env/args,
  posts it to `prep` alta, prints the answer, exits non-zero on any rejection *or warning*)
- Modify: `docker-compose.yml` (`TICKETBAI_ENV: ${TICKETBAI_ENV:-}`), `scripts/test-preload.ts`
  (`TICKETBAI_SEND=off`), `DEPLOY.md` (certificate upload, test licence, switching to `prod`), `CLAUDE.md` (billing
  paragraph), the spec (§8 resolved with the values above; status: phase 2 built)
- [ ] **Step 1:** full gates: `bun test` (server), `tsc` for `packages/db`, `packages/ui`, `apps/server`, `apps/app`, `apps/admin`.
- [ ] **Step 2: Commit** `docs(billing): TicketBAI runbook and pre-production check`
