# Platform admin panel and TicketBAI invoicing — design

Date: 2026-11-16. Status: **phase 1 (the panel) approved** by the founder on 2026-11-16 and built; **phase 2**
(billing details and TicketBAI invoicing) built on 2026-11-16 at the founder's request
(plan `docs/superpowers/plans/2026-11-16-admin-panel-phase2.md`), with §8 resolved below. What is left for
phase 2 is the founder's (§9): the certificate, the software registration, Gipuzkoa's pre-production check.

## 1. Intent

Confire needs an operator's view of the platform and a legal way to bill its tenants. Today every role
is a workspace's own; nobody can see across tenants, and there is no invoicing at all. The founder wants:

- a panel at **`admin.<DOMAIN>`**, for Confire's own team (today: only the founder), not for tenants;
- to **monitor each tenant**: who is signed in right now, AI use, and the state of its invoices;
- **full account management** over users (Better Auth's `admin` plugin);
- to **issue invoices to tenants by hand**, compliant with **TicketBAI in Gipuzkoa** (Confire's tax
  residence), with **Confire's own TicketBAI implementation** — no third-party invoicing provider;
- every tenant to enter its **invoicing details during onboarding**, so an invoice can be issued from them.

Payment is **bank transfer, marked paid by hand**. Amounts are **typed by hand**. Stripe will probably
take over collection later; nothing here is built for it.

**Phases** (the founder, 2026-11-16):
- **Phase 1 — the panel** (approved, built now): §5.1 hosts, process and sign-in; §5.2 the operator's
  access and impersonation; §5.3 monitoring (online now, workspaces list, workspace page) without its
  invoice parts; the deploy items that belong to it (§5.6); the 2-Step Verification prerequisite (§9).
- **Phase 2 — billing** (draft): §5.4 tenant billing details (onboarding step, notice, Settings →
  Billing), §5.5 invoices and TicketBAI, the list's *Unpaid* column and the workspace page's *Invoices*
  and *Billing details* sections, §8, and the rest of §9. The billing details move with the invoices:
  they exist only to issue one, so collecting them earlier is data with no reader.
Sections and bullets below that belong to phase 2 are marked **(phase 2)**.

## 2. Goals, non-goals, anti-goals

**Goals**
- One person can, from `admin.<DOMAIN>`: see every workspace at a glance, open one and see its online
  users, AI spend, invoices and billing details; manage any user account; issue, correct, annul, resend
  and mark paid TicketBAI invoices. (Invoices and billing details: phase 2.)
- **(phase 2)** Every invoice Confire issues is a valid TicketBAI file received by Gipuzkoa, chained
  correctly, with the TBAI identifier and QR on its PDF.
- **(phase 2)** New workspaces cannot finish onboarding without billing details; existing ones are asked
  for them.

**Non-goals** (explicitly not now)
- Automatic amounts: usage-based lines, plans, recurring invoices.
- Online payment, direct debit, Stripe.
- Tenants outside Spain (EU reverse charge, non-Spanish tax IDs). Every tenant is a Spanish company with
  a NIF, invoiced at Spanish VAT.
- Sign-in history over time (only who is signed in now).
- Suspending a whole workspace (the plugin bans users, not organizations).
- An audit log of the operator's own actions.
- Per-workspace AI limits set from the panel (the global `ASSISTANT_MONTHLY_LIMIT_USD` stays).
- Bizkaia/Araba submission paths.

**Anti-goals** (would make this a failure even if it works)
- An issued invoice that can be edited or deleted after it was accepted, or a chain with a gap or fork.
- A second invoice issued while the previous one is not yet accepted by Gipuzkoa.
- A tenant ever seeing another tenant's invoices or billing details.
- The operator's powers reachable from a password session, an impersonation session, or anything but
  the Workspace sign-in (§5.2).
- The certificate or its password readable from the database or logs in clear.
- A test (pre-production) invoice mixed into the real numbering or chain.
- Tests reaching Gipuzkoa, Resend or any real endpoint.

## 3. Constraints

**Legal / TicketBAI (Gipuzkoa)** **(phase 2)** — sources at the end.
- Each invoice is an XML file following `ticketBai V1-2.xsd` (TicketBAI 1.2), **signed XAdES-EPES,
  enveloped only** (enveloping/detached refused), RSA-SHA256 or any algorithm in ETSI TS 119 312.
  `SignedProperties` must carry `SigningTime`, `SigningCertificate(V2)` and `SignaturePolicyIdentifier`
  with `SigPolicyId` = `https://www.gipuzkoa.eus/ticketbai/sinadura` and `SigPolicyHash` = the digest
  of that policy document. Prefixes `ds:` and `xades:`. No timestamp (TSA) required.
- Server-side signing is allowed with a certificate of: entity representative, company seal, natural
  person, self-employed, or device. (A device certificate on a server is refused only for invoicing on
  behalf of third parties, which Confire does not do.)
- The same certificate authenticates the HTTPS POST (client certificate, TLS ≥ 1.1). The issuer's NIF
  (`NIF_Emisor`) must be the taxpayer's, registered in Gipuzkoa.
- Every file carries `HuellaTBAI`: the chaining to the previous invoice (`EncadenamientoFacturaAnterior`:
  its series, number, issue date and the first 100 characters of its `SignatureValue`; absent on the
  first invoice) and the `Software` block (`LicenciaTBAI`, `EntidadDesarrolladora` NIF, `Nombre`,
  `Version`). **The licence comes from registering the software with Gipuzkoa**; pre-production takes a
  test licence. Registration is the founder's task (§9), not code.
- Two services: **alta** (submit an invoice) and **anulación** (annul one), both POST of XML, answered
  synchronously with XML: `IdentificadorTBAI`, `FechaRecepcion`, `Estado`, `Descripcion`, `Azalpena`,
  `ResultadosValidacion[] {Codigo, Descripcion, Azalpena}`, `CSV`.
  - Alta rejection codes 001–006 (006 = service unavailable, retry later); **warnings 007–014 come with a
    received invoice** — among them 008 *signature verification error*, 010 *chaining error*, 012
    *licence error*. A received invoice with a warning still needs fixing.
  - Anulación codes 001–012 (010 *invoice does not exist*, 011 *already annulled*, 012 unavailable).
  - A response that is not the expected XML = the request must be repeated.
  - XML text escapes `&`, `<`, `>`.
- The **TBAI identifier** (`TBAI-<NIF>-<DDMMYY>-<first 13 chars of SignatureValue>-<CRC-8>`) and a **QR
  code** (a Gipuzkoa URL carrying id, series, number, total and a CRC-8) go on the printed invoice.
- Spanish invoicing rules: corrective invoices in **their own series**; numbering consecutive within a
  series.

**Codebase**
- One Better Auth instance (`apps/server/src/platform/auth.ts`), mounted by both processes; one session cookie on
  `<DOMAIN>`, which every `*.<DOMAIN>` host receives — `admin.<DOMAIN>` must be this stack's own.
- `serve.ts` refuses a non-GET whose `Origin` is not the process's own; Better Auth checks its own
  `trustedOrigins` (today `[portalUrl]` besides `baseURL`).
- `packages/db/src/schema/auth.ts` is **generated** (`bun run auth:generate`): any column added to
  Better Auth's tables must be declared in the Better Auth config (`additionalFields`) or the next
  regeneration drops it. Plugins add their own tables/columns through the same regeneration.
- A schema change ships as a migration (`bun run db:generate`, committed).
- `host.ts` (`origins`, `safeRedirect`) only knows `app.` and `portal.` today; `tenant.ts` has `admin`
  reserved as a slug already.
- `Mail` (`apps/server/src/platform/mail/mailer.ts`) has no attachments today.
- Type-checking per project; tests preload `scripts/test-preload.ts`, which drops every key that would
  reach a real service.

## 4. Approaches

**Where the panel runs** — one sensible way, taken: a third SPA, **`apps/admin`**, served by the
**staff server process on its own port** (3002), with Caddy's `admin.{$DOMAIN}` site pointing there.
- *A third process/compose service* (like the portal) was dropped: the portal is separate so customer
  traffic never shares an event loop with staff; the panel has one user.
- *Pages inside the staff SPA* (`app.<DOMAIN>/admin`) was dropped: the founder asked for its own host.
- *A host split on port 3000* (as `mcp.<DOMAIN>` is) was dropped: in dev the session cookie is host-only
  on `localhost`, so the admin SPA must run on `localhost:<port>`, and a Vite proxy there cannot tell the
  server it is the admin. Its own port is unambiguous in dev and production alike.

**Who gets in** — chosen by the founder: **Better Auth's `admin` plugin**, for the full account
management (list/create users, ban, revoke sessions, set password, impersonate). The lighter
alternative (an `ADMIN_EMAILS` check in a procedure builder, no plugin, no schema change) was offered
and declined.

**Sessions** — chosen by the founder: **who is online right now**, not sign-in history. "Online" needs a
heartbeat, because a session's `updatedAt` moves at most once a day (Better Auth's default `updateAge`).

**How TicketBAI files are signed** **(phase 2)** — chosen by the founder: **B, written by us**.
- A. `xadesjs` — the only JS XAdES library; its repository was archived in August 2025 and it fully
  supports only XAdES-BES, so the EPES parts would be ours anyway. Dropped: an abandoned dependency at
  the centre of a legal obligation.
- **B. Our own signer.** We generate every byte of the XML, so we can emit it already in canonical form
  (the hard part of XML signatures); what is left is SHA-256 digests and one RSA signature with Bun's
  `node:crypto`. The PHP FacturaE libraries sign the same way. `node-forge` reads the PKCS#12 file.
- C. A Java sidecar (`xades4j`). Dropped: a JVM and a second process to sign a few invoices a month.

## 5. The design

### 5.1 Hosts, process, sign-in

- `tenant.ts`: `adminUrl` = `https://admin.<domain>`, dev `http://localhost:5190`.
- `apps/server/src/index.ts` starts a second listener on **3002**: a `serve()` instance with the admin
  router, `spaDist: "../admin/dist"`, `origin: adminUrl`, and the admin's plain routes (§5.5 downloads).
  The admin router is mounted **only** there — the staff app's `/rpc` never carries it. It listens only
  when `index.ts` is the entry point (`import.meta.main`): tests import `index.ts` and must not bind a
  port. Verified: `bun --hot` reloads both listeners in place, no `EADDRINUSE`.
- Caddy: `admin.{$DOMAIN} { encode zstd gzip; reverse_proxy server:3002 }`. Compose publishes nothing for
  3002 (Caddy reaches it over the compose network). DNS: an `admin` record like `app`'s.
- Better Auth `trustedOrigins` gains `adminUrl` (the admin SPA calls `/api/auth/admin/*` on its own
  origin).
- `host.ts`: `origins()` learns `admin.<domain>` (dev `:5190`), and `safeRedirect` accepts the admin
  origin, so signing in at `app.<DOMAIN>/login?redirect=https://admin.<DOMAIN>/…` comes back.
- `apps/admin`: React + Vite + TanStack Router + UI5, like the other SPAs, reusing `@confire/ui`
  (shells, `AuthLayout` for the "sign in with Google" page, formats). Dev: Vite on 5190 proxying `/rpc`, `/api`,
  `/files` to 3002; a `dev:admin` script joins `bun run dev`. Signed out → `loginUrl()` on the sign-in
  host. English only.

### 5.2 Access: the operator

- Add `admin()` (with `adminClient()` in the admin SPA) with **`adminRoles: ["operator"]`** — "admin"
  already means the workspace role (`member.role`); the platform one is `user.role = "operator"`.
- **`ADMIN_EMAILS`** (server env, comma-separated; the founder's address in production's `.env`, never
  in code): at startup the server sets `role = "operator"` on verified users with those emails and
  removes it from any other operator. No user IDs in configuration (they differ between databases).
  `ADMIN_EMAILS` is the **only** way to become an operator, so the `operator` role is the plugin's
  admin role **without the `set-role` permission** — otherwise a role set in the panel would silently
  vanish at the next restart. (Not `disabledPaths` on `/admin/set-role`: verified in 1.7.15's source,
  `/admin/update-user` with `data.role` and `/admin/create-user` with `role` set a role too, each gated
  by that same permission.) Every other plugin endpoint stays on; deleting a user is irreversible and
  the panel says so.
- **`operatorProcedure`** (`apps/server/src/admin/orpc/base.ts`): session user has role `operator`, is
  not banned, is not an impersonation session, and the session came from a **Google Workspace sign-in on
  the operator's own domain** (below). Every admin procedure uses it. The plugin's own endpoints
  (`/api/auth/admin/*`, mounted on every process) pass **the same gate** in a Better Auth `hooks.before`
  — the plugin's role check alone would let a password session of an operator ban or impersonate,
  which §2's anti-goals forbid. `/admin/stop-impersonating` is exempt: the impersonation session calls it.
- **Second factor = the Workspace's 2-Step Verification** (the founder signs in with Google Workspace,
  §10 Q1). No `twoFactor` plugin — it would not help anyway: verified in 1.7.15's source, it intercepts
  only `/sign-in/email`, `/sign-in/username` and `/sign-in/phone-number`, never a social sign-in.
  Instead:
  - a session `additionalField` **`signInProvider`**, stamped when Better Auth creates the session from a
    social sign-in (`databaseHooks.session.create.before` reads the endpoint path: `/callback/:provider`,
    or `/sign-in/social` with an ID token); password sessions and impersonation sessions get none;
  - the gate requires `signInProvider = "google"` **and** the stored Google ID token's `hd` equal to the
    operator's email domain — the same stored-token read `hasWorkAccount` (`auth.ts`) already does;
  - a password session of an operator opens the staff app as today, but the panel answers "sign in with
    Google": its button signs out, then opens the sign-in page with `redirect` back (signed in, `/login`
    would follow the redirect straight back to the panel).
  The protection is as strong as the Workspace's policy, which code cannot check — enforcing 2-Step
  Verification on the founder's account is a prerequisite (§9).
- **Impersonation.** The plugin swaps the session for the target's and keeps the operator's in an
  `admin_session` cookie. Both SPAs (staff and portal — a portal client can be impersonated too) show a
  strip "Signed in as <name> — Back to admin" while `session.impersonatedBy` is set, which calls
  `stopImpersonating` and returns to `admin.<DOMAIN>`. Anything done meanwhile (including assistant
  calls, metered to that tenant) is the user's as far as the data goes. Impersonation sessions cannot
  open the panel (`operatorProcedure` refuses them).
- Banning: the plugin's (sessions revoked, sign-in refused, `bannedUserMessage` default).

### 5.3 Monitoring

**Online now.** A `session.lastSeenAt` column (declared as a session `additionalField`). Both routers'
`notifications.unreadCount` — every SPA polls it every 30 s — stamps it at most once a minute
(`UPDATE … WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`).
Online = seen within the last 2 minutes; otherwise show "last seen".
A user's sessions appear under every workspace they are a member of; `session.activeOrganizationId`
says where they last worked.

**Workspaces list** (one row per organization):

```
Workspaces                                                              [ search ]
Name              Created     Staff  Clients  Online  AI (Nov)        Unpaid
Norvia Conveyors  2026-10-02    4      12       2     $18.20 / $25    €1,210.00 · 1 overdue
Hera              2026-09-11    7       3       —      $3.05 / $25    —
```

Staff/clients split by `EXTERNAL_ROLES`. AI is `monthUsage(tenantId)` against `MONTHLY_LIMIT_USD`
(**USD** — `ai_usage.cost` follows the provider's prices); unpaid is **EUR**, open + overdue invoices.
Never converted. **(phase 2: the Unpaid column.)**

**Workspace page** sections:
- **Sessions** — each member's live sessions: user, staff/client, online dot or last seen, device
  (user agent), IP, Revoke — an admin procedure deleting the row by id, not the plugin's
  `revokeUserSession`, which takes the session **token**: tokens never reach the panel's browser.
- **Users** — members with role; plugin actions: ban/unban, sign in as, set password, revoke all sessions.
  Plus an **All users** page across the platform (plugin `listUsers`, create user).
- **AI use** — `usageReport(tenantId)` (the workspace's own `/usage` report), drawn for any tenant.
- **Invoices** — §5.5. **(phase 2)**
- **Billing details** — §5.4, editable by the operator too. **(phase 2)**

### 5.4 Tenant billing details (phase 2)

- Table `billing_profile` (PK `tenantId` → organization, cascade): `legalName`, `nif`, `street`,
  `postalCode`, `city`, `province`, `email`, `updatedAt`, `updatedBy`. Country is Spain, not stored.
  Validation at the boundary: NIF/CIF/NIE format **and check character**; postcode 5 digits; email.
- **Onboarding**: a required **billing step between the company and the SAP agent**
  (`apps/app/src/routes/onboarding.tsx`). `sap.lobby`'s workspace gains `needsBilling` (admin, no
  profile, *and* no `sap_connection` yet — i.e. a workspace still onboarding) so a half-finished
  onboarding resumes at the right step.
- **Existing workspaces** are not sent back to onboarding: their admins see a notice (home and Settings)
  until the profile exists. An invoice cannot be issued to a workspace without a complete profile.
- **Settings → Billing** (new admin-only tab, same rule as the other non-notification tabs): edit the
  details; list the workspace's issued invoices (number, date, total, status) with PDF download. Drafts
  are never shown to the tenant.
- Changing the profile never changes an issued invoice: an invoice keeps its own copy (§5.5).

### 5.5 Invoices (phase 2)

**Module.** `apps/server/src/billing/` — `invoices.ts` is the **only writer** of the invoice tables;
`ticketbai/` holds the pure parts (XML, signature, TBAI id, CRC-8, QR URL, response parse) and the
sender; `pdf.tsx` the PDF. Pure parts are tested on their own.

**Issuer settings** (one row, `billing_issuer`, panel → Settings): Confire's legal name, NIF, address,
IBAN, payment terms text; TicketBAI licence, developer NIF, software name and version; the certificate
(.p12/.pfx upload + password, both stored with `encryptSecret`; the panel shows subject, issuer and
expiry, and warns from 30 days before expiry). Renewing a certificate is an upload, not a deploy.

**Environment.** `TICKETBAI_ENV` = `prep` (default) | `prod` picks Gipuzkoa's endpoints and QR host.
Every invoice records its environment; **numbering and the chain are per environment**, and `prep`
invoices are badged TEST everywhere (panel, PDF watermark, tenant Settings never lists them). Production
runs `prod` once the licence exists (§9).

**Data** (`packages/db/src/schema/billing.ts`, re-exported from the schema index):
- `invoice`: `id`, `tenantId`, `environment`, `kind` (`ordinary` | `corrective`), `series`, `number`
  (null while draft), `issuedAt` (date + time sent as `FechaExpedicionFactura`/`HoraExpedicionFactura`),
  `dueDate`, `status` (below), `paidAt`, `recipient` (jsonb copy of the billing profile at issue),
  `issuer` (jsonb copy of the issuer settings at issue), `lines` (jsonb: description, quantity, unit
  price, VAT rate), totals (base, VAT, total — numeric, computed in cents), `correctsInvoiceId` +
  `correctiveCode` (R1–R5) for a corrective, the TicketBAI result (`xml` signed text, `signatureValue`,
  `tbaiId`, `qrUrl`, `tbaiStatus` `pending | received | rejected`, `tbaiCsv`, `tbaiMessages` jsonb —
  codes and texts, warnings included — `sentAt`), the annulment (`annulmentXml`, `annulmentStatus`,
  `annulledAt`), `pdf` (bytea, stored once), `mailedAt`, `mailError`, `createdAt`, `createdBy`.
- `invoice_chain` (one row per environment): the last issued invoice's id, series, number, date and the
  first 100 characters of its signature. Locked `FOR UPDATE` by every issue — the one lock that keeps
  numbering gap-free and the chain linear (the repo's pattern: `transition()`, `sendInvitation`).

**Statuses** (payment status, set by hand, separate from `tbaiStatus`):
- `draft` — editable, deletable, no number, nothing signed (the founder's "pending").
- `open` — issued (numbered, signed), awaiting payment.
- `paid` — operator marks it, with the payment date; can be reverted to `open` (a mistake).
- *overdue* — not stored: `open` and `dueDate` < today, shown automatically.
- `rectified` — a corrective invoice for it has been issued.
- `annulled` — its TicketBAI annulment was received.

**Defaults and arithmetic.** A new draft: VAT 21% on each line, due date = issue date + 30 days, both
editable. Money in integer cents; VAT per rate on the sum of that rate's line bases, rounded half-up to
the cent. Dates and times (issue, due, overdue) in `Europe/Madrid`.

**Numbering.** Series per year: ordinary `F2026`, corrective `R2026` (TicketBAI `SerieFactura` max 20,
`NumFactura` max 20), numbers from 1 in each — no invoice has been issued under Confire's NIF this year
from any other tool (§10 Q2), so nothing collides. One chain per environment across both series.

**Issue** (draft → open):
1. Refuse unless: tenant profile complete; issuer settings complete; certificate present and unexpired;
   **every previously issued invoice in this environment is `received`** (so nothing is ever chained
   after an invoice Gipuzkoa has not accepted).
2. One transaction, `invoice_chain` locked: assign the next number; copy recipient and issuer; build the
   XML; sign; derive TBAI id and QR URL; store; status `open`, `tbaiStatus` `pending`; move the chain.
3. After commit: POST to alta with the certificate (Bun `fetch` `tls: { cert, key }`). Store the parsed
   answer. **Received with no warning** → render and store the PDF, mail it. **Received with warnings**
   → same, and the panel shows the warnings prominently (they must be fixed for the next ones, and 008/
   010/012 mean the implementation is wrong). **Rejected 006, a network failure or an unparsable answer**
   → stays `pending`; **Resend** re-posts the same stored file. **Rejected for content** → `rejected`;
   the operator fixes the cause (lines, the tenant's profile, issuer settings) and **Re-issue** re-signs
   the same series/number against the same predecessor, with the current date and time, and re-posts.
   Gipuzkoa does not register a rejected file, and nothing was mailed, so this breaks neither the chain
   nor what the tenant holds.

**Mail.** To the tenant's billing email, after receipt: Confire's mail (Resend) from
`facturacion@mail.<DOMAIN>` (`Mail.sender = "facturacion"`), **always in Spanish** — subject and body, whatever
the tenant's SAP or browser language (an exception to CLAUDE.md's "staff and account mail stay
English"; `mailLang` is not consulted) — a React Email template,
the PDF attached. `Mail` gains `attachments` (single sends only; the batch path stays without).
**`facturacion` is added to `RESERVED`** in `tenant.ts` and `host.ts` — otherwise a workspace with that slug
would send its client mail from the invoices' address. A failed send lands on `mailError`; the panel has
**Send again**. Sends never throw, as today.

**PDF.** `@react-pdf/renderer`, Spanish, A4: issuer and recipient blocks, series-number, issue and due
dates, lines, VAT breakdown per rate, total, payment by transfer to the issuer's IBAN, and the QR with
the TBAI identifier printed under it (QR from the `qrcode` package; size and placement per Gipuzkoa's
spec). Corrective: references the corrected invoice and its reason. TEST watermark in `prep`. Rendered
once and stored — a later template change never alters an invoice already sent.

**Corrective invoice.** From an `open` or `paid` invoice: a draft in the corrective series, **by
differences** (TicketBAI `TipoRectificativa` `I`), prefilled with the original's lines negated for the
operator to edit; reason code default **R1** with R2–R5 selectable; it carries the original's series,
number and date (`FacturasRectificadasSustituidas`). Issuing it follows the same flow and sets the
original to `rectified`.

**Annulment.** For an invoice issued by mistake, from `open` only: builds and signs the `AnulaTicketBai`
file, posts it to the anulación service, and on receipt sets `annulled`. The panel says when to use
it (an invoice that should never have existed) and when a corrective invoice is the right tool instead.
Annulment files are not part of the chain.

**XML content** (TicketBAI 1.2; the builder follows the XSD): `Cabecera/IDVersionTBAI` 1.2; `Sujetos`
(emitter NIF + name; one recipient: NIF, name, postcode, address); `Factura/CabeceraFactura` (series,
number, date `dd-mm-yyyy`, time; the corrective block when corrective); `DatosFactura` (description,
`DetallesFactura` lines, `ImporteTotalFactura`, `Claves` `01` — general regime);
`TipoDesglose/DesgloseFactura/Sujeta/NoExenta` `S1` with `DesgloseIVA` per rate; `HuellaTBAI`;
`ds:Signature` (references: the document with the enveloped-signature transform, `SignedProperties`
typed `http://uri.etsi.org/01903#SignedProperties`).

**Signature tests.** A self-signed test certificate in the repo's test fixtures: the test re-computes
every digest and verifies the RSA signature over `SignedInfo`; a fixed-input test pins the TBAI id and
CRC-8. The real check is Gipuzkoa's pre-production service: the builder runs a script against it (with
the founder's certificate and the test licence) and treats any warning as a failure.

**Tests never reach Gipuzkoa.** The sender is a seam like `sendMail`: without a certificate configured
(the test preload clears whatever the tests would otherwise read) it records to an in-memory
`tbaiOutbox` and answers a configurable fake response.

**Downloads.** A PDF is a link, so a plain route, as `files.ts` does: staff process
`/files/<slug>/invoices/<id>.pdf` for that workspace's admins (membership join, `received` and
non-`prep` only); admin listener `/files/invoices/<id>.pdf|.xml` for the operator.

### 5.6 Deploy

- Env: `ADMIN_EMAILS`; phase 2 adds `TICKETBAI_ENV` (compose passes `""` for unset — read with `||`,
  as the codebase does).
- Caddy site, DNS record, `DEPLOY.md` (new host, env; phase 2: certificate upload, switching to `prod`).
- Migrations: the admin plugin's columns (after `auth:generate`), `session.last_seen_at`,
  `session.sign_in_provider`; phase 2: `billing_profile`, `billing_issuer`, `invoice`, `invoice_chain`.

## 6. Security summary

Operator = role from the verified email list + a Google Workspace session on the operator's domain
(2-Step Verification enforced there) + not impersonating; admin router only on the
admin listener; origin guard per listener; (phase 2) certificate and password encrypted at rest and
never answered by any procedure (the panel gets subject/expiry only); (phase 2) tenant reads filtered
by the membership join; impersonation visible in the UI and refused by the panel.

## 7. Left to the builder

File layout inside the named modules; the admin SPA's page structure and which `@confire/ui` shells it
reuses; how the second listener coexists with `bun --hot` in dev; whether `listUsers` paging is the
plugin's or ours. Phase 2: exact XML element order and optional fields per the XSD; QR size; the PDF
layout within §5.5; NIF check-character code; the fake response shapes.

## 8. Verified against Gipuzkoa's documents (phase 2) — resolved 2026-11-16

- **Endpoints**: alta `https://tbai-z.egoitza.gipuzkoa.eus/sarrerak/alta`, anulación `…/sarrerak/baja`;
  pre-production on `tbai-z.prep.gipuzkoa.eus`. QR base `https://tbai.egoitza.gipuzkoa.eus/qr/`
  (pre-production `https://tbai.prep.gipuzkoa.eus/qr/`), parameters `id`, `s`, `nf`, `i`, then `cr`
  (barnetik/ticketbai, an open-source PHP implementation filing with all three provinces in production).
- **`SigPolicyHash`**: SHA-256 `4LDJbY5hqHHHX858s9QV1P8yVGzo6H23P/iNRRv+PnQ=` — computed from the document
  `https://www.gipuzkoa.eus/ticketbai/sinadura` serves today (TicketBAI_Política_firma_v_1_2.pdf, 19-02-2026);
  Gipuzkoa's own 2024 sample still carries v1.1's hash. A reissued policy changes it (`sign.ts` POLICY_HASH).
- **`Estado`**: `00` = received; anything else rejected (006/012 = unavailable → repeat); no `Estado` =
  not the expected XML → repeat. Still to confirm in pre-production (§9).
- **CRC-8** (Annex V §4, common text): polynomial 0x07, init 0, no reflection, no final xor, over UTF-8,
  3 decimal digits; Annex V's `TBAI-00000006Y-251019-btFpwP8dcLGAF-237` is a fixed test. The QR's `cr`
  covers the URL-encoded URL before `&cr`; `i` is `ImporteTotalFactura`'s exact text; QR 30–40 mm
  (printed 35 mm), error correction M.
- **Schema**: TicketBAI 1.2.2 (`IDVersionTBAI` stays `1.2`); its XSDs are in `apps/server/test/fixtures/tbai`.
- **Signature details** the spec left open: `SigningCertificateV2` with the certificate digest only (what
  the PHP library ships); `DataObjectFormat` (`text/xml`) naming the document reference; SPURI = the policy URL.

**Built differently from the text above**, each a ruling recorded in the plan's ledger:
- The TBAI identifier is printed on one line **above** the QR (Annex V §3), not under it.
- A detail line's `ImporteTotal` includes its VAT, as Gipuzkoa's sample does.
- VAT rates are 21/10/5/4 %: 0 % would need an exempt breakdown the XML does not build.
- A `prep` invoice is not mailed by itself (the panel's Send mails one on purpose), so a test invoice never
  reaches a tenant unasked.
- The original becomes `rectified` when its corrective is **received**, not when it is issued.

## 9. The founder's prerequisites (not code)

- In the Google Workspace admin console, **enforce 2-Step Verification** for the founder's account
  (a passkey or security key preferably) — it is the panel's second factor. **(phase 1)**
- The rest is phase 2. A certificate valid for TicketBAI (entity representative, company seal or device), as .p12/.pfx.
- Registering the software with Gipuzkoa's TicketBAI software register for the production licence
  (and the pre-production test licence); confirm the rules for software used only by its own developer.
- Confirm with the gestoría: corrective reason code default (R1) and "by differences".

## 10. Open questions (the founder's)

Both answered on 2026-11-16:

- **Q1. How does the operator sign in, and what is the second factor?** The founder signs in with
  Google Workspace; the panel trusts that sign-in, with 2-Step Verification enforced in the Workspace,
  instead of an authenticator app (§5.2).
- **Q2 (phase 2). Were invoices already issued this year from another tool?** No — `F2026`/`R2026` from 1 (§5.5).

## Sources

- Gipuzkoa, *Descripción Servicios Rest TicketBAI* v0.2 (alta, anulación, responses, codes).
- Gipuzkoa, *Especificaciones de la firma electrónica de los ficheros de alta y anulación* (19-02-2026),
  `https://www.gipuzkoa.eus/ticketbai/sinadura`.
- Gipuzkoa TicketBAI Annex III/IV (technical specification).
- `xadesjs`, archived 2025-08-12: `https://github.com/PeculiarVentures/xadesjs`.
