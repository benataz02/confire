# CLAUDE.md

Confire: multi-tenant SaaS quoting for SME manufacturers on on-prem SAP Business One. Library skills
ship in their npm packages (TanStack Intent, `intent.skills` in the root `package.json`): load the
matching one before editing. Design records per feature: `docs/superpowers/specs/` (dated); read the
spec before changing a feature. `docs/*.md` are operator guides; update them with the surface.

## Commands

Everything runs on **Bun** (no npm).

```bash
docker compose up -d db      # Postgres 19 on :5432 (after a major bump: sh deploy/pg-upgrade.sh)
bun install
bun run dev                  # sign in at localhost:5173/login. staff :5173/<slug>/ (server :3000),
                             # portal :5180/<slug>/ (:3001), admin :5190 (:3002), site :4321,
                             # agent :4000, MCP http://mcp.localhost/mcp (port 80 → :3000)
bun run dev:pair             # pair a real SAP server's agent with dev via a quick tunnel (once)
bun run db:push              # dev schema sync (never production)
bun run db:test              # create/sync `confire_test` (bun test uses it); rerun after schema changes
bun run db:generate          # migration SQL for a schema change. commit it
bun run auth:generate        # regenerate schema/auth.ts after a Better Auth config change
bun run build:site / test:site   # dist tests need build:site; browser tests need CHROME=<chromium>
bun run test:ui              # @confire/ui tests
bun run dead                 # knip: unused files, exports and deps; exit 0 = clean
bun scripts/move.ts <map.tsv> # move files (old<TAB>new): git mv + every import and repo path rewritten
```

No lint. **Type-checking is the gate, per project** (no root tsconfig):

```bash
bunx tsc -p <project>/tsconfig.json --noEmit
# packages/{b1,config-engine,db,ui}, apps/{server,app,portal,admin,site}
# apps/site: `bun --cwd apps/site astro sync` first. apps/server also covers ../../scripts, not its
# *.test.ts (never type-checked)
bun --cwd apps/app build     # also regenerates routeTree.gen.ts (gitignored); same for apps/portal
```

Agent (Go, `apps/agent`): `go test ./...`, `GOOS=windows go vet ./...`. Build with
`bun --cwd apps/agent build`, never bare `go build`: it must be Go 1.26 (1.27 won't load on Windows
Server 2012 R2).

**Tests never send**: `bunfig.toml` preloads `scripts/test-preload.ts`, which drops
`RESEND_API_KEY`, `CF_API_TOKEN`, `MICROSOFT_CLIENT_SECRET`, `ANTHROPIC_API_KEY`, sets
`TICKETBAI_SEND=off` and points `DATABASE_URL` at `confire_test`. Tests read `devOutbox` /
`documentOutbox` / `tbaiOutbox` and await `notificationsSettled()`. Run `bun test` from the root.

Versions live in the root catalog (`"catalog"` in `package.json`; workspaces say `"catalog:"`): bump
them there. The `bunx auth@1.7.15` script (`apps/server`) follows `better-auth` by hand. **oRPC is
v2**: pretrained knowledge is v1, so load the `orpc*` skills (no `ORPCError.status`; `errorStatus` in
`serve.ts` maps codes). `react-email` pinned at 6.11.2. `drizzle-kit` is patched (`patches/`: on
Postgres 18+ `push` read composite keys out of order and rebuilt them); a bump must carry the patch over.

## Processes

```
apps/app (staff) ─ oRPC /rpc ─▶ server (apps/server/src/index.ts) ─┐
apps/portal (customers) ──────▶ portal server (src/portal/index.ts)├─ Postgres
apps/admin (operators) ───────▶ staff process's :3002 listener ────┘
server ─ HTTPS (agentUrl) ─▶ confire-agent (Go Windows service on the SAP box) ─▶ B1 Service Layer
```

- All three are `serve.ts`: Better Auth on `/api/auth`, oRPC on `/rpc` (2 MB cap), SPA on the rest;
  also `/api/openapi` (signed-in users only, not a public API). `serve.ts` refuses non-GET requests
  whose `Origin` is not its own (Better Auth and the demo form aside).
- The portal is a separate process from the same image so customer traffic never shares the staff
  event loop.
- **Admin panel** (`apps/admin`): operators are `user.role = "operator"` from `ADMIN_EMAILS`, signed
  in with Google Workspace on that domain (`operatorDenial`, `auth.ts`). Billing/TicketBAI:
  `apps/server/src/billing/` (`invoices.ts` the only writer of billing tables; spec
  `2026-11-16-admin-panel-design.md`).
- **Agent**: thin. It holds SAP sessions and forwards an
  allowlist (`allow.go`, the security boundary) on `/{b1|beas}/request`, `/print`, `/health`. SAP
  credentials never leave the box. Pairing: `agent-pairing.ts` + `cloudflare.ts`; with
  `CF_API_TOKEN` unset the agent URL is localhost. **Dev vs prod is a database row
  (`sapConnection.agentUrl`), never a branch in code.**
- **One SAP company at a time**: every call carries `X-Confire-Company`; a mismatch is 409
  `COMPANY_CHANGED` and `adoptCompany` (`b1.ts`) clears the tenant's cache. Decide company-bound
  steps off `Connector.companyDb`, never a second read.

## Layout (a folder is a module)

- **Server** (`apps/server/src/`): one folder per feature. Its procedures are `router.ts` (or `<name>-router.ts`: `entities/b1-router.ts`,
  `portal/staff-router.ts`, `access/invitations-router.ts`); its mail templates and its tests
  (`*.test.ts`) sit beside it; `test/` keeps the harness, mock agent and fixtures. Sales work:
  `quotations/` (post, duplicate, SAP's view by DocEntry, the procedures), `requests/` (a portal customer's
  request: the writer, the view, timeline reads, staff's procedures), `lifecycle/` (status, events, files, the SAP walk), `configurator/` (configurations: a quotation's configured lines). `platform/` is what every feature
  stands on (auth, serve, tenant, i18n, mail transport, crypto, list SQL). `orpc/base.ts` holds the
  builders; `orpc/router.ts`, `portal/orpc/router.ts` and `admin/orpc/router.ts` compose the three APIs.
- **Frontends**: `src/routes/` (file routes; paths are URLs, never imported), `src/shell/` (the
  frame), `src/features/<feature>/` (pages, declared configs, and in the staff app the feature's i18n
  part `<area>.<locale>.properties`; nav/shell/notifications/admin parts stay in `i18n/parts/`).
  `features/quotations/` (staff: `features/docs/quotations/`, beside the B1 documents in `features/docs/`):
  the Quotations list and page; the portal's page is also the request page. `features/requests/`: the
  Requests list (the portal's with a board by status) and, on staff, the request page.
- **`@confire/ui`**: `shell/`, `feedback/` (toast, confirm, PageMessages), `format/`, `views/`,
  `home/`, `list-report/`, `object-page/`, `timeline/`, `cfl/`, `configurator/`, `journey/` …; the root keeps host, i18n, source, client (the apps' QueryClient and RPC
  link), types.
- **Boundaries** (`scripts/architecture.test.ts`, runtime imports, part of `bun test`): packages
  never import an app; nothing imports a route file; `platform/` imports no feature except auth.ts'
  org-creation hook; no feature imports another's router (the assistant's tools are the
  procedures); no file-level import cycle crosses two server folders. Folder dependencies are not yet
  one-way: the folder pairs that import each other are listed in the test, a list that may only shrink.

## Tenancy and auth (security-critical)

Staff on `app.<DOMAIN>/<slug>/…`, portal on
`portal.<DOMAIN>/<slug>/…`. The slug is the `$slug` route param. Navigate with
`useNavigate({ from: "/$slug" })` and `to: "/$slug/…"`; switching tenants is a full page load.

- The client sends the slug as `x-tenant`; `tenant.ts` is the only place a slug is read off a
  request. **The membership join (`orpc/base.ts`) is the tenant boundary.** Builders:
  `sessionProcedure` (signed in) → `pendingProcedure` (staff, any non-external role; the license read in
  the same join, no check: billing) → `userProcedure` (active license or demo) → `adminProcedure`
  (admin/owner); add-ons: `configurator*`, `portalStaff*`, `crm*` (`requireLicense`).
- One Better Auth instance, one session cookie on `<DOMAIN>` for both hosts. **Never point a
  `*.confire.ai` name at a service this stack doesn't control** (subdomain takeover = stolen
  sessions). Agents live on `confire.app`, where nothing sets cookies.
- **Customers are members** of the supplier org with roles `portal_owner|buyer|viewer`
  (`EXTERNAL_ROLES`) plus `cardCode`. Every staff query filters out external roles. Staff and
  customer of one tenant are exclusive. Better Auth's org endpoints are all disabled except `create`
  and `check-slug`. Portal builders: `portal/orpc/base.ts`; every tenant-scoped one refuses the
  supplier's own staff.
- Auto-join by domain only for Google Workspace / Microsoft work accounts (`hasWorkAccount`); never
  free-mail domains.
- Email sign-in requires a verified address. The test harness verifies users directly.
- **Per-user SAP access** (`2026-11-26-sap-permissions-design.md`): all SAP calls use one service
  login, so **Confire is the only fence**. Pure rule in `@confire/db/sap-access`; `sap-access.ts`
  reads and writes it (fails closed); procedures use `requireSap` / `assertSap`; every write is
  checked once in `prepareWrite`. Background reads are exempt.
- Portal reads are fenced by CardCode (`portal/orpc/docs.ts`; a request by its locked `card_code`, lifecycle.ts
  `fencedRequest`; a quotation by a live SAP read, `portal/proof.ts`); `portal/doc-fields.ts` filters fields
  on read. The portal never receives a `ModelDef`: `portal/projection.ts` is the fence.

## Single writers

Write these only through their module; both processes import them.

| Data | Module |
|---|---|
| external member rows, portal invitations, company domains | `portal/members.ts` |
| staff invitations and accepted staff members | `staff-invitations.tsx` |
| `request.status` (and its `b1_doc_entry`/`b1_company`, set at posting), `quotation_event`, timeline `quotation_file`; a new `request` row (`createRequest`) | `lifecycle/lifecycle.ts` (`markPosted`, `enterFixed`, `submit`, `withdraw`, `decline`, `answer`, `assertRequestWritable`; pure rules in `@confire/db/lifecycle`, SQL mirror `lifecycle-sql.ts`) |
| a request's header and lines, the link of the customer's drafts its lines name, its deletion | `requests/requests.ts` |
| a configuration's `b1_doc_entry`/`b1_company` (the SAP quotation it was posted on), its quoted figures | `quotations/post.ts` |
| SAP quotation posts and updates | `quotations/post.ts` (`postQuotation`, `updateQuotation` = `quotations.update`, through `entity-write.ts`); `entities.update` refuses Quotations |
| `notification`, `notification_optout` | `notifications.ts` (who is eligible: `notify.ts`) |
| `sap_cache` | `sap-cache.ts` |
| SAP access tables | `sap-access.ts` |
| SAP creates/updates/copies | `entity-write.ts` |
| billing tables | `billing/invoices.ts` |
| `license`, `license_grant` | `license/license.ts` (a workspace's birth row and its grant's use: `applyGrant`, `@confire/db/license`) |
| model versions | `model-versions.ts` |
| Service Layer URLs | `packages/b1/src/query.ts` |

## Domain map

- **Quotations** (`2026-12-06-quotations-design.md`, `2026-12-07-configure-lines-design.md`,
  `2026-12-08-requests-design.md`, `2026-12-11-no-quotation-table-design.md`): Confire stores no SAP quotation
  data; a SAP quotation's one key everywhere is its DocEntry. Staff quote in SAP's create form (`QuotationCreate`,
  kept in session storage): Save posts it (`quotations.post`, header + lines) and links the lines' configurations
  (`b1_doc_entry`/`b1_company`); a staff-made quotation is a plain SAP quotation (no row, no timeline). Only a
  portal customer has a record: a **request** (`request` table, `/Requests` in both apps), posted from the create
  form filled from it (`/Requests/<id>`), which keeps it, now `quoted`, with its DocEntry: its timeline and status
  carry on to the invoice, and its page reads SAP's quotation and chain live. A configured line is a line on a model's quote item tagged
  `U_CF_Config`; a configuration prices its lines together (`priceLines`, `@confire/db/draft-lines`; extra
  quantities post as `dlt_Alternative`), one design picked. Configure (one flow and component in both apps:
  `@confire/ui/configurator/Configure.tsx`, the configurator drawn over the form) starts a draft (`createDraft`:
  `configs.create`, the portal's `blocks.create`; a customer's carries its `card_code`) before any
  quotation exists. The Quotations list is SAP's, live. A request's assignee is the `sales_person_code` it was
  posted with (notifications route by it). Quotations and requests are base; configured lines need the
  Configurator, the portal's quotations the Portal.
- **Lifecycle** (`2026-12-11-no-quotation-table-design.md` §4.2–4.3): only a request has one, fixed in code
  (`draft` · `submitted` · `quoted` · `accepted` | `declined` · `ordered` · Beas `in_production` · `delivered` ·
  `invoiced`, Beas `reclamation` an overlay); nothing is configurable — editable pipelines are the CRM's, for
  deals. The customer Submits / Withdraws and answers (`accepted` | `declined`); staff Decline, Post and record
  the answer. Statuses past the answer move only by SAP documents of the request's own CardCode:
  `lifecycle/walk.ts` follows every line of its quotation (`doc-chain.ts` `quotationChain`, one stored SQL query)
  when Confire copies (`entity-write.ts`) or someone opens the request; nothing walks in the background.
- **CRM** (`2026-11-23-sales-lifecycle-crm-design.md` §5.3–5.4): an add-on like Configurator and Portal
  (`crmProcedure`). Leads (site form, in-app demo requests) land in the one workspace an operator marks
  as Confire's sales workspace (`license.sales`, `salesTenant`). Writers: `crm.ts` (companies, people, activities), `deals.ts`, `pipelines.ts`,
  `prospect.ts` (runs, `crm_settings`). AI research (`research.ts`) keeps a web fact only if its quote is
  in a page fetched in that call; outside requests go through `prospect.ts`' `net` (refused in tests).
  Nothing sends: `tel:` / `mailto:` only.
- **Portal**: customers request quotations from what their company ordered before
  (`portal/ordered-before.ts`, one stored SQL query) and published models' configured lines; submit is
  validated at the trust boundary and staff post. The engine runs server-side. Documents lists orders,
  deliveries and invoices; quotations live under Quotations (`/Quotations/<DocEntry>`, one posted from the
  company's request opens that request), requests under Requests (a list or a board by status). Files are `quotation_file` rows behind
  `files.ts`. Onboarding: `portal/onboarding-form.ts`.
- **Mail** (`platform/mail/`; each template beside its feature, e.g. `documents/letter.tsx`): `sendMail` is Resend or console; fire-and-forget, never throws,
  except the demo form, which awaits. Client mail uses the company's SAP language (Spanish when unset); staff mail the recipient's saved language (`user.preferences`, English when none; en/es/eu). Business documents
  go out from the tenant's Microsoft 365 mailbox (`document-mail.ts`), never from the assistant or MCP.
- **Assistant** (`apps/server/src/assistant/`, `2026-10-24-ai-assistant-design.md`): staff only.
  `model.ts` is the provider seam. The prompt prefix must stay stable across turns (`route.ts`): a
  skill's tools and a page's model block join mid-thread through the adapter's channels, and the API
  drops replayed thinking that no longer binds. Threads are append-only. Tools are the oRPC procedures called with the user's
  headers. **SAP writes are proposals** (MCP confirms them by elicitation); the model can never call `b1.post`. Metered (`usage.ts`) and capped; every tool call, chat or MCP, is logged (`actions.ts`, `ai_action`).
  Evals: `scripts/assistant-*eval.ts` (they cost money).
- **MCP** (`mcp.ts`): Better Auth is the authorization server; the tenant comes from the token's
  claim, never the request. No SAP write without MCP elicitation.
- **Reports** (`apps/server/src/reports/`): the model writes a `ReportDef`; the server computes every
  figure.
- **Printing** (`print.ts`, `2026-11-05-print-service-design.md`): the agent renders via the SAP API
  Gateway or Crystal (`apps/agent/print`, C#).
- **Deployment**: `DOMAIN` is the whole deployment (`tenant.ts`); unset = dev. `confire.ai` is a demo
  VM (`deploy/vm.sh`, Cloudflare Tunnel), not production; runbook `DEPLOY.md`. A commit on `main`
  deploys (hook in `deploy/hooks`; the image is built in the VM); if the VM is off, its next start does.

## config-engine (`packages/config-engine`)

Pure, zod only. **The server is the one source of every figure**; the browser runs the engine only
in the model builder's preview. `ModelDef` (one jsonb) → `propagate` → `enumerate` (cap 200) →
`computeOutputs`. `check.ts` gates save, so a saved model can't fail to parse at runtime. A configuration's
quotation lines are the engine's rows under `lines`: formulas read `lines_<Field>` (a sum over the lines; a
sole line's value) and `lines_count`, checked against SAP's line fields; the joint cost splits by quantity.
`ResolvedLookups` is the seam (`apps/server/src/configurator/lookups.ts`); BOM prices come from a cached B1 price
list (`price-list.ts`); a missing price costs 0 and is flagged, never an error.

- **Nothing is snapshotted**: a configuration is one row, re-priced live (`liveEngine`); only
  `quotedValue` / `quotedCost` are frozen.
- **Inputs and candidates move in one statement**: `candidates` is emptied in the same UPDATE as
  `entries`. `calculatedAt !== null` is the freshness signal. Edits are patches (`config-patch.ts`)
  merged in SQL. The calculation write is conditional on `updated_at`.
- Tenant visuals: `config-engine/src/visuals/<tenant>` + `@confire/ui/configurator/visuals/` (keep the
  lists equal).

## SAP

- `packages/b1`: `query.ts` builds every URL; `B1Transport` is the seam. **No `readAll`**:
  `readPages` requires a page cap.
- **The runtime never touches SAP for lookups**: everything cached is `sap_cache`
  (`2026-11-09-sap-cache-design.md`). Freshness is a TTL checked on read (no job runner); refills
  stream inside one transaction; an entry from another company counts as absent.
- **Writes**: ETag always (412 → `CONFLICT`, no force path). Which sets a user writes is their SAP access (Settings →
  Users) alone; the tools write every schema field, the pages only their `entity-profiles.ts` fields
  (plus `U_`); DeliveryNotes/Invoices pages make them by copy only.
  Copies carry `BaseType`/`BaseEntry`/`BaseLine`.
- **Idempotent quote write-back**: `U_CF_Key` hash checked before create;
  a missing UDF refuses to post. UDFs are installed by `ensureUdfs`, never by hand. Copying a quotation to an
  order turns a configured line into its part (`U_CF_ItemCode`); one without is refused
  (`CONFIGURED_NO_PART_CODE`).
- `compileList`: a filter or search on a missing field is an error; select/orderby on one is dropped.

## UI (`packages/ui`, `@confire/ui`, imported by path)

List Report / Object Page shells driven by **declared** feature configs (`apps/app/src/features/`);
metadata only merges, it never generates a page. Data comes through injected `UiSource`. Two ways to
save, both explicit: the shared `ObjectPage` (Save, `useObjectRecord`; an existing B1 document's lines go as
one replace PATCH, `entity-write.ts` `replaceLines`, a moved-on line locked) or the configurator's Edit/Save
(`useConfigEdit`: previews through `usePatchQueue`, nothing stored until Save). Problems are messages (`PageMessages.tsx`), never a red strip. Never set
`labelSpan`. Texts go through UI5 i18n (`messagebundle_<locale>.properties`).

## Conventions

- `// ponytail:` comments mark deliberate simplifications with their ceiling. Respect them; add one
  for a shortcut with a known limit.
- Comments explain why. Keep the verified live-B1 error strings.
- Big configs are one jsonb document saved whole (models are sent as a `diffModel` patch).
- Imports use explicit `.ts`; `verbatimModuleSyntax` is on (`import type`).
- Workspace packages must be **direct** dependencies (Bun isolated install); edit `package.json` and
  rerun `bun install`.
- **A schema change ships as a migration** (`db:generate`, committed; the deploy refuses a schema
  without one). Re-export new schema files from `packages/db/src/schema/index.ts`.
- Read env with `||`, not `??` (compose passes unset variables as `""`).
