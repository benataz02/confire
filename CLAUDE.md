# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Confire is a multi-tenant SaaS quoting platform for SME manufacturers running on-prem SAP Business One.
Library skills ship inside their npm packages (TanStack Intent: `intent.skills` in the root
`package.json` lists which); load the matching one before editing — @AGENTS.md

## Commands

Everything runs on **Bun** (no npm — see `package.json` workspaces).

```bash
docker compose up -d db                 # Postgres 17 on :5432 (dev runs server/app with bun)
bun install
bun run dev                             # sign in at http://localhost:5173/login; staff app
                                        # localhost:5173/<slug>/ (server :3000), portal
                                        # localhost:5180/<slug>/ (server :3001), the marketing
                                        # site localhost:4321, agent :4000, MCP
                                        # http://mcp.localhost (port 80 -> :3000), the
                                        # platform admin localhost:5190 (server :3002)
                                        # (Go: `go run . run` in apps/agent — Go must be installed)
bun run dev:pair                        # pair a real SAP server's agent with dev: a public quick
                                        # tunnel to :3000; on that server run `confire-agent.exe
                                        # setup --server https://<printed>.trycloudflare.com`, then
                                        # stop it. Pairing is the only call the agent makes to us:
                                        # after it, dev reaches the agent on its <label>.confire.app
                                        # (CF_* in .env), so later dev runs need no tunnel
bun run db:push                         # drizzle-kit push: dev's schema sync, never production's
bun run db:test                         # create/sync `confire_test`: bun test uses it, never dev's DB
                                        # (test-preload.ts rewrites DATABASE_URL); rerun after a schema change
bun run db:generate                     # a schema change's migration SQL — commit it with the change
bun run auth:generate                   # regenerate schema/auth.ts after a Better Auth config change
bun run build:site                      # apps/site → apps/site/dist (its prebuild first, see below)
bun run test:site                       # the site's tests; the dist ones need build:site first,
                                        # the browser ones CHROME=<a Chromium executable>
```

The Better Auth CLI is the `auth` package (`@better-auth/cli` stopped at 1.4). Its version is pinned
in `apps/server/package.json` and moves together with `better-auth` — exact in every package that
lists it, with `@better-auth/mcp` and `@better-auth/oauth-provider` (1.7.15: the first with
`clientRegistrationDefaultApplicationType`, which MCP CLIs' localhost callbacks need).

There is no lint step. Type-checking is the gate, and it is **per project** — there is no root
tsconfig that covers everything, so a change can typecheck in one package and break another:

```bash
bunx tsc -p apps/server/tsconfig.json --noEmit
# projects: packages/{b1,config-engine,db,ui}, apps/{server,app,portal,admin,site}
# (apps/site: `bun --cwd apps/site astro sync` first, which writes the content collections' types)
bun --cwd apps/app build                # also regenerates routeTree.gen.ts (gitignored)
bun --cwd apps/portal build             # same, for the portal's route tree
```

Note `apps/server/tsconfig.json` also includes `../../scripts`, so the seed/migration/e2e scripts
are checked there rather than in a project of their own. The agent is Go: in `apps/agent`,
`go test ./...` and `GOOS=windows go vet ./...` (the Windows half only compiles there). Build the exe
dev serves with `bun --cwd apps/agent build`, never a bare `go build`: it must be Go 1.26 (Go 1.27's
exe will not load on Windows Server 2012 R2 — see `apps/server/Dockerfile`). That build pairs with
`http://localhost:3000`, or with `CONFIRE_SERVER` when set (the `dev:pair` URL, for a remote box);
only the Dockerfile's build pairs with `app.confire.ai`.

## The processes

```
Browser: apps/app (staff)               Browser: apps/portal (the manufacturer's customers)
   │ oRPC over /rpc, same-origin            │ (dev: Vite proxy; prod: each server serves its SPA)
   ▼                                        ▼
Confire server (apps/server/src/index.ts)   Portal server (apps/server/src/portal/index.ts)
   │                        └── Postgres ──┘
   │ HTTPS to the tenant's agentUrl (prod: <label>.confire.app, Cloudflare Access + Tunnel)
   ▼
confire-agent (Go, a Windows service on the customer's SAP server) ── SAP B1 Service Layer /b1s/v2
```

The customer portal is a second process from the same image (compose service `portal`, CMD
`start:portal`) so external traffic never shares an event loop with staff. **The platform admin
panel** (`apps/admin`, `admin.<DOMAIN>`, Confire's own operators — `docs/superpowers/specs/2026-11-16-admin-panel-design.md`)
is the staff process's second listener, :3002 (`admin/index.ts`, started only when `index.ts` is the
entry point), the only one that mounts the admin router. An operator is `user.role = "operator"` from
`ADMIN_EMAILS` (`syncOperators` at startup, the only way in) and must be signed in with Google
Workspace on that address's domain: `operatorDenial` (`auth.ts`) gates both `operatorProcedure` and
Better Auth's admin-plugin endpoints (`hooks.before`), and the role lacks `set-role`. Sessions carry
`signInProvider` and `lastSeenAt` (the bell's poll stamps it, `markSeen`: "online now"); `me` in both
apps says `impersonating`, and their shells draw `ImpersonationStrip`. All three are `serve.ts`:
Better Auth on `/api/auth`, oRPC on `/rpc` with the 2 MB body cap, the SPA on the rest. The same
router is also plain HTTP under **`/api/openapi`** (`OpenAPIHandler`, router-derived paths:
`configs.calculate` is `POST /api/openapi/configs/calculate`), with its spec at `/api/openapi/spec.json`
and a Scalar page at `/api/openapi` — both for signed-in users only, auth unchanged (cookie +
`x-tenant`); it is for people, not a public API (no keys). oRPC is **v2 beta, pinned exactly**
(every `@orpc/*` on one `2.0.0-beta.N`, bumped together): v2 has no `ORPCError.status` (`errorStatus`
in `serve.ts` maps a code), and pretrained oRPC knowledge is v1 — the `orpc*` skills carry v2. The design
record is `docs/superpowers/specs/2026-10-07-portal-redesign.md`; P0–P6 are built (see its §15).

**Billing** (the admin panel's phase 2, same spec §5.4–§5.5): Confire invoices its tenants from the panel,
with **its own TicketBAI implementation** (Gipuzkoa). `apps/server/src/billing/invoices.ts` is the only
writer of `billing_profile`, `billing_issuer`, `invoice` and `invoice_chain`; issuing is one transaction
under the environment's `invoice_chain` row lock (number, copies of the profile and issuer, XML, signature,
chain moved), the POST after commit, and nothing issues while an invoice of that environment is not
`received`. `billing/ticketbai/` holds the pure parts: `xml.ts` writes the file already canonical, so
`sign.ts` (XAdES-EPES, enveloped, inclusive C14N, `POLICY_HASH` = the v1.2 policy PDF's SHA-256) needs no
canonicalizer; `readP12` (node-forge) is the only non-`node:crypto` step. `sender.ts` is the seam:
`TICKETBAI_SEND=off` (the test preload) records to `tbaiOutbox` and answers `fakeTbai`; tests check every
signed file with xmllint (schema 1.2.2, `test/fixtures/tbai`) and xmlsec1 when installed.
`TICKETBAI_ENV` (`prep` default | `prod`) picks Gipuzkoa's endpoints; numbering (`F<year>`, correctives
`R<year>`) and the chain are per environment, and a tenant never sees a `prep`, draft or unreceived
invoice. The tenant's details: onboarding's billing step (`sap.lobby`'s `needsBilling`), Settings →
Billing, a notice for older workspaces. Invoice mail is Spanish, from `facturacion@` (reserved as a slug).
`scripts/tbai-prep.ts` is the hand-run check against Gipuzkoa's pre-production.

The agent (`apps/agent`, Go; `docs/superpowers/specs/2026-10-21-agent-autosetup-design.md`) is one
self-installing Windows exe: a wizard asks the SAP questions on the box (each tested with a real
login) and a one-time **pairing code** last; it then runs as a Windows service with `cloudflared` as
its child. SAP credentials live in its `agent.json` and never reach the cloud. It is **thin**: it holds
the SAP sessions and forwards an **allowlist** (`allow.go`, the security boundary, tested) of
`{ method, path }` requests on `/{b1|beas}/request`, plus `/print` and `/health`; every path is still
built by `packages/b1/src/query.ts`, now on the cloud side, so most changes ship with Confire and need
no agent update. **Printing** (`docs/superpowers/specs/2026-11-05-print-service-design.md`):
`print.ts` resolves the document's default layout through B1's `ReportLayoutsService_GetDefaultReport`
(per customer and item/service type, a `print_layout` entry of the SAP cache for 2 h, a PLD default refused) and sends
`/print { entity, docEntry, layout, engine }`; the agent checks the layout's prefix against the entity
and renders it through the SAP API Gateway or, when `sap_connection.print_engine` is `crystal`, through
**Direct printing**: `confire-print.exe` (`apps/agent/print`, C# on .NET Framework 4.8, Crystal loaded
from the box's runtime), a child like `cloudflared` with the SQL login in its environment only, one
print at a time (`crystal.go`). Settings → SAP agent offers Direct only once `/health` reports it.
**Pairing** (`agent-pairing.ts`): `sap.pairingCode` stores a code in Better Auth's
`verification` table; the agent redeems it on the plain route `POST /api/agent/pair` for its secret and
tunnel token, and `cloudflare.ts` creates the tunnel, its route and the DNS name — with `CF_API_TOKEN`
unset (dev) the answer is `http://localhost:<port>` instead. The Access service token is one for all
tenants, so it is server env. `sapConnection.agentUrl` is that localhost URL in dev and a tunnel
hostname in production — **that difference is a database row, not a branch in the code**, which is why
nothing here is conditional on "dev vs prod". The deployment itself is one setting, `DOMAIN` (below);
the root `.env` needs only `DATABASE_URL` and `BETTER_AUTH_SECRET` in dev.

**One SAP company at a time, switched on the SAP server only** (wizard or `agent.json`). Every call
carries `X-Confire-Company` (`agentPost`); an agent on another company answers 409 `COMPANY_CHANGED`
before it touches SAP, and `adoptCompany` (`b1.ts`) takes the agent's company once and clears the old
one's caches (the tenant's whole `sap_cache`, one statement — see The SAP cache). A posted quotation remembers its company
(`configuration.b1_company`): only there is it patched, linked or shown on the timeline. Decide a
company-bound step off `Connector.companyDb` — the company the call itself carries — never a second
read. Portal clients are deliberately not fenced by company (spec §6.2).

## Tenancy is the path

Two fixed hosts, no tenant subdomains (`docs/superpowers/specs/2026-10-19-path-tenancy-design.md`): the
staff app on `app.<DOMAIN>/<slug>/…`, the portal on `portal.<DOMAIN>/<slug>/…`. In each SPA the slug is
the **`$slug` route param** (`routes/$slug.tsx`: the tenant's guard and the app's shell, in both SPAs — the portal's
pages before a seat are `$slug_.*`, same URLs but not nested, guarded by `lib/guards.ts`; the bare
origin is `routes/index.tsx`, the dispatcher's). A link never names or changes it: typed navigation is
`useNavigate({ from: "/$slug" })` + `to: "/$slug/…"`, which carries the param over, and the shells'
declared routes (`/b1/Items`) go through `useEntityNav` (`@confire/ui/EntityLink.tsx`), which puts them
under `/$slug`. Moving to another tenant is always a full page load — the query cache never holds two.
SAP Business One pages (`/b1/*`) follow each staff member's SAP access (`me.sap`; below). **Staff join by invitation** (`staff-invitations.tsx`, the only writer of staff invitations and of the
member row an accept inserts): the owner invites from Settings → Users (`access.invite`, admin or
member), the link is `app.<DOMAIN>/<slug>/accept/<id>` (`$slug_.accept.$invitationId.tsx`, outside the
shell's guard; `invitations.*`), and send and accept both refuse staff of any workspace and a customer
of this one. Settings is the admin-only page: its
Notifications tab is every member's (`?tab=notifications`; a non-admin opening Settings lands there),
and the other tabs (Users among them: roles and SAP access) are admin-only in the route and in the page. The model builder and portal
invitations stay admin-only.
The oRPC link sends the slug as **`x-tenant`** on every call; the plain file routes carry it in their
path (`/files/<slug>/…`), because a download is a link. `tenant.ts` is the only place a slug is read
off a request (`tenantSlug`, with the reserved names: the staff SPA's top-level pages and the server's
routes). `orpc/base.ts` joins it against `member` — **the membership join is the tenant boundary**,
so a forged `x-tenant` can only ever select an org the user already belongs to. Three procedure
builders compose that check:

| Builder | Who |
|---|---|
| `sessionProcedure` | signed in; `me` resolves membership itself |
| `userProcedure` | staff of this workspace: any `member` role but `external` |
| `adminProcedure` | admin/owner — model builder, settings |

**One sign-in for both:** one Better Auth instance (`auth.ts`), one `session` table, one cookie. The
sign-in host is the staff app's origin (`baseURL`); the cookie is on `<DOMAIN>` itself so it reaches
both hosts, and host-only on `localhost` in dev (cookies ignore ports). Both processes mount it on
`/api/auth`. A session says who you are, never where you may go: that is the membership join here and
the seat join on the portal. The session **remembers** where it last worked: each app's `me` writes
`session.activeOrganizationId` (`rememberActiveOrganization`) — the path decides, the session only
remembers. `/login` is also the **dispatcher** (`sap.lobby` lists the workspace and every portal seat,
with server-built URLs and `active` marked): signed in, it follows a safe `redirect`, else goes to the
active place, else the one place, else renders "Where to?" (`?choose` asks for it outright: the
portal's *Switch supplier*); no place at all is workspace setup. A portal stays invite-only because a
portal-originated sign-in carries `redirect` back to the portal, whose own guard shows the invite-only
page — sign-in itself cannot know who is "a customer".

**A customer is a member of the supplier's organization** whose role is its role in its company:
**`portal_owner`/`portal_buyer`/`portal_viewer`** (`EXTERNAL_ROLES`, access-control roles with no
permissions; prefixed because Better Auth compares role names exactly, so `portal_owner` is never its
`owner`). The API and UI say `owner`/`buyer`/`viewer` (`PortalRole`); `externalRole()` and
`portalRoleOf()` (`@confire/db`) convert at the DB. One extra member field, `cardCode`, is its company:
a `portal_company` is (tenant, CardCode) and has no id of its own, so a CardCode is never matched
without the tenant. One member row
per (organization, user) is "one company per user per tenant" and makes staff and customer of one
tenant exclusive. Every staff query filters `role not in EXTERNAL_ROLES`; `organizationLimit` counts staff rows
only, so a customer may still found their own workspace. Better Auth's organization endpoints treat
all members as peers (`list-members` would show a customer every other customer), so `auth.ts`
disables every one but `create` and `check-slug` (`disabledPaths`, computed from the plugin).
Builders (`portal/orpc/base.ts`); every tenant-scoped one refuses the supplier's own staff:

| Builder | Who |
|---|---|
| `portalAuthedProcedure` | signed in; no tenant (`lobby`); `me` resolves the rest itself |
| `portalSessionProcedure` | + the request's tenant, maybe no seat yet |
| `portalMemberProcedure` | + a seat: the `external` member row ⋈ its `portal_company` |
| `portalBuyerProcedure` / `portalOwnerProcedure` | seat role `buyer`/`owner` / `owner` |

**`portal/members.ts` is the only writer** of external member rows (`addPortalMember`, `changeMember`), `portal_company_domain`
(`claimDomain`) and portal invitations (`sendInvitation`, `cancelInvitations`), and both processes
import it. The internal router (`orpc/routers/portal.ts`: `portalInvitations`, `portalCompanies`)
and the portal's (`onboarding`, `company`) therefore enforce one rule set. Invitations are Better Auth's own `invitation` rows with a `portal_*` role plus `cardCode` (null = a new
client); accepting one (or its onboarding submit) always registers the invitee's domain to the company. Better Auth's accept stays off (it inserts the member bare,
before a new client has a company, and never checks an existing membership), so accept and onboarding
submit end in `addPortalMember` instead, with the organization and the company both known. The rules:
- One open invitation per email: `sendInvitation` locks the organization row and checks (the generated schema cannot carry the partial unique index). An expired row stays `pending` and blocks nothing.
- A second way into the same company never lowers a role.
- No change may leave a company that had an owner with none.
- Free-mail domains are never registered or auto-joined.
- Staff and customer of one tenant are mutually exclusive: `addPortalMember` refuses a staff row. It
  locks the user row first — the generated Better Auth schema cannot carry a unique
  (organizationId, userId) index, so the lock is what stops two concurrent joins both inserting.

Ways in are an invitation (`/<slug>/accept/<id>`, existing-BP from the BP Object Page's *Invite to portal*)
or auto-join (`onboarding.join`, as viewer, on a domain registered to a company — only for a Google Workspace
or Microsoft work account, `hasWorkAccount` in `auth.ts`, read off the stored ID token's `hd`/`tid`+`xms_edov`;
a verified email alone or a personal Google/Microsoft account never auto-joins).
Signed out, an invitation link goes to sign-up when the invited address has no account yet, else
sign-in, the address filled in (`invitationGuard`): it asks `onboarding.invitee`, the portal's one
procedure without a session — the link's random id is the credential.
`bun run seed:portal` gives a dev tenant a company and an owner login.

**New-client onboarding** (spec §5.3–5.4): *Invite new client* on the BP List Report sends an invitation
with `cardCode` null; its link goes on to `/onboarding/<id>`, the BP-create `ObjectPage` unchanged over
`apps/portal/src/features/onboarding.ts`. `portal/onboarding-form.ts` is the one form rule (pure,
tested): the denylist, what the settings picker offers, the form's fields (addresses and contact as flat
`BillTo.*`/`ShipTo.*`/`Contact.*` keys), validation and the lead payload. `onboarding.formSchema` returns
it as `EntityConstraints` plus a **seed**, and `submit` validates the form laid over that same seed
(ObjectPage's create diff never sends a value equal to the seed). Submit is check-then-create on
`U_CF_Key` over OCRD, keyed per invitation, then one transaction: company (`cLid`), invitation accepted,
the invitee its owner. Settings → Portal holds the extras and the lead series (`SeriesService`, empty =
B1's default lead series).

**Pipelines** (`docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md`, phase 1): every
configuration — staff's own or a client's request — has a `pipeline` (per workspace; Requests and Quotes
seeded, Settings → Pipelines edits them on a canvas) and one current `step`. A pipeline's steps are
custom ones (a label, whose turn, open/won/lost, editable, stall days, "passed when") and the **fixed
steps**, which only their documents move: `quoted` (createQuote), `ordered`, `delivered`, `invoiced`
(SAP lines) and, with Beas (`sap_connection.beas`, from the agent's `/health`), `in_production` (a work
order position on an order line) and `reclamation` (an overlay while an open Beas reclamation hangs off
an order line, then back to the furthest document). The rules are pure in **`@confire/db/pipeline`**
(`movesFor`/`allowedMove`, `canEdit`, `stepState`, `journeyOf`, `pipelineProblems`, `canDrop`), and
`pipeline-sql.ts`' `perStepSql` writes the same rule as one SQL CASE per (pipeline, step), so a list's
`outcome`/`turn`/`stalled`/`first`/`ours` filters and the portal's `next` never disagree with the page.
**`lifecycle.ts` is the only writer of `configuration.step` and `configuration_event`**, imported by
both processes: `move()` (staff and clients, custom steps, the note a client reads) and `enterFixed()`
(documents) lock the row and write the step and its `moved` event (`{ to, from, by }`) in one
transaction, then notify after commit; `assertWritable(…, actor)` is `canEdit` (a custom, editable step
before the first fixed one, the actor's turn); a client's own draft is `client_private`, which staff
never see (`staffVisible`). Reopening is staff's move out of `quoted` back to a custom step: its next
quote PATCHes the open quotation in place, and it keeps `b1DocEntry`, so `configs.remove` refuses it.
`pipelines.ts` is the only writer of `pipeline` (every problem in one refusal; a step configurations sit
on keeps what they stand on). The fixed steps follow SAP on
a copy (`postWrite`'s `stepAfterCopy`, any path: page, chat, MCP) and on a page's SAP read
(`advanceSapSteps` behind `configs.progress`/`progressMany`, `home.progress`) —
each configuration following **its own quotation lines** (`lineChain`, with the Beas hops on the Beas
transport), so one quoted beside it moves only when its lines do.

**Portal projects** (spec §7): a published model (`config_model.portal`, saved by `models.save` beside
the definition; only a definition change bumps `updatedAt`) becomes a client's request — a
`configuration` with `portalCardCode` set, on the portal default pipeline; the portal keeps calling it a
project, the staff app says request ("project" there means the folder). **The engine runs on the server**:
`portal/orpc/projects.ts` returns the projection in `portal/projection.ts` (pure, tested) and never a
`ModelDef`, lookups or a candidate — that module is the fence outward (`toPortalForm` over the shared
form state), and `config-patch.ts`' external rules are what a client may write. Its moves (submit,
withdraw, accept or decline the quote) are the payload's `moves` through `projects.move`, which gates a
hand-over (§7). **Files** (D14) are `configuration_file` bytea rows behind plain Hono routes,
`files.ts`, mounted by both processes past the 2 MB RPC cap: `addFile` writes the row and its `file`
event together, a download is always an attachment, and the one row served without a session is the
tenant's branding logo (`configurationId` null), which mail links to absolutely. Staff work requests in
Portal → Requests (`orpc/routers/requests.ts`; both lists have a List | Board switch, the board's cards
moved by `Move to`) and on the existing process page. The timeline is `config-timeline.ts`: events from
Postgres, SAP document chains as a separate live read. A client
project opens, in both apps, on its progress and chaptered timeline (`@confire/ui/project/ProjectOverview.tsx`, a
DynamicPage, `docs/superpowers/specs/2026-11-06-client-project-page-design.md`), its form at `…/configuration` (portal
`/projects/<id>/configuration`, staff `/configurations/<id>/configuration`, the title's first action); internal configurations
are unchanged. The timeline is one entry per document (`mergeEntries`, `timeline/chapters.ts`): a quotation is its
`quoted` event, a mailed document folds its `document_sent` in, and `revised` is not drawn.

**Portal documents** (spec §13.1): a client's own quotations, orders, deliveries and invoices.
`portal/doc-fields.ts` is the one field rule — `ALWAYS` (DocNum, status, total…), `NEVER` (CardCode),
a cost/margin/purchase-price denylist and code defaults — and `portalSchema` applies it **on read**,
so a stale setting cannot expose a field. `portal/orpc/docs.ts` fences every read: `rows` passes
`CardCode eq '<company>'` as `readRows`' `extraFilter` and seals its cursor to `portal:<cardCode>`;
`one`, `print` and `project` read the document's CardCode before returning anything. `docs.project`
walks back through the lines' `BaseType`/`BaseEntry` to the quotation a project quoted. Admins pick
fields in Settings → Portal (`portalSettings`, one jsonb `portal_settings` document; P5 writes
`docFields`). The portal plugs `docs.*` into `UiSource`, so the shells run unchanged. Print is Preview
only, in both apps (`@confire/ui/PrintActions.tsx`).

There is no bot check and no supplier branding on sign-in: account mail is always Confire's. The pages
before an app (sign-in, sign-up, password, Where to?, setup, the portal's invitation pages) share one
frame, `@confire/ui/auth/AuthLayout.tsx` (`docs/superpowers/specs/2026-10-31-auth-pages-redesign-design.md`,
restyled by `2026-11-11-site-and-auth-redesign-design.md` §10): the site's sheet of paper on its deep-blue
ground over UI5's theme (the ground is one `color-mix()` valid in both themes), every colour a Horizon variable, fields native in a real
`<form>` so password managers fill them (UI5's Input has no `autocomplete`). The theme follows the OS
(Horizon Auto) until a user picks one in the user menu (`appearance.ts`). Each `main.tsx` awaits it
before its first render: UI5 always boots in Morning, because the bundle runs UI5's shared chunks
before main.tsx's own imports register the other themes (and UI5 drops a theme registered mid-boot).
Until then `index.html` paints Horizon's shell colour by the OS, and the build preloads the 72 fonts
UI5's `@font-face` names (`preloadFonts.ts`) — together, the step from confire.ai has no white, grey or
textless frame. Host
rules for both SPAs (the path's slug, the three origins — `admin.<domain>`, dev :5190, beside
the two apps' — `safeRedirect` — an absolute URL on one of them) are `@confire/ui/host.ts`. The SPAs carry no build setting: each reads its origins off
its own location (`app.<domain>` / `portal.<domain>`, any other host = dev's `:5173` / `:5180`), so
one image serves any domain.

**`DOMAIN` is the whole deployment** (`tenant.ts`): `DOMAIN=confire.ai` puts the staff app and sign-in
on `https://app.confire.ai`, the portal on `https://portal.confire.ai`, the cookie on `confire.ai` and
Confire's mail on `mail.confire.ai`; the apex is the marketing site (below), static files Caddy serves. Unset is dev: `localhost:5173`
and `localhost:5180`. **Every `*.confire.ai` host receives the session cookie: never point a name
under it at a service this stack does not control** (a subdomain takeover would collect sessions).
There is no exception: customer agents live on a separate registrable domain (`AGENT_DOMAIN`,
`confire.app`) behind one wildcard Access *Service Auth* application, so the cookie can never reach a
customer's machine — and nothing that sets a cookie is ever served under `confire.app`. The production runbook (first deploy, shipping a change, migrations, backup and restore, agents) is `DEPLOY.md`;
`deploy/update.sh` ships a version and the compose `backup` service dumps Postgres to R2 nightly.
Caddy has three fixed app sites (`app`, `portal`, `admin`) and `mcp`, plus the apex (the site's files) and its `www` redirect, certificates from Let's Encrypt over the HTTP
challenge (Caddy's automatic HTTPS) — no wildcard, no DNS API. There is no local full stack: dev is
`bun run dev` on localhost, and compose has no `DOMAIN` default (unset = localhost URLs, which no
deployment serves).

## The marketing site

`apps/site` is `confire.ai` (`docs/superpowers/specs/2026-10-30-marketing-site-design.md`, its look and
pages replaced by `2026-11-11-site-and-auth-redesign-design.md`): Astro,
static HTML and CSS with no framework runtime and **no UI5** (its components render only in a browser,
so a crawler would see empty tags). The Fiori look comes from SAP's own files:
`scripts/prebuild.ts` prunes Horizon's variables (`sap_horizon` / `sap_horizon_dark`) to the ones the
site's CSS uses. It writes them into `src/generated/sap.css`, which `Base.astro` inlines, following
`prefers-color-scheme`. It also copies the 72 fonts and
inlines the icons' SVG paths. **Every colour is a SAP variable or a `color-mix()` of them.** The
prebuild fails the build on a raw colour, and the variable list it writes (`brand-contract.txt`) is
what a future `brand.css` overrides. Copy is one typed dictionary per language (`src/i18n/{en,es,eu}.ts`,
English's shape is the type, so a missing key is a type error); long pages are Markdown per language
(`src/content/legal/<lang>/`). English at `/`, `/es/`, `/eu/`, paths English in every language, never
an `Accept-Language` redirect. Unlike the SPAs it has a build setting (`site`): canonicals, hreflang
and the sitemap are absolute. `src/site.config.ts` holds the undecided values (contact address,
Plausible, pixel IDs); empty renders nothing. Ad pixels load only after consent (`Consent.astro`,
`lib/consent.ts`); the only JS is that, Plausible and the demo form's draft keeper.

**The page is one SAP quotation being written** (`.impeccable/` holds the direction; `DESIGN.md` the
system): sheets of paper (`Sheet.astro`, `styles/document.css`: letterhead, fields, line table,
totals, stamp, attachment) on a ground mixed from brand blue and Horizon's shadow colour. The home's
hero is the quotation (HTML, animated once in CSS); the Product menu, the home's switcher (radio inputs
and `:checked`) and a page per solution (`/product/<slug>/`) come from `src/solutions.ts` (`SOLUTIONS`,
`NEIGHBOURS`) and `solutions[slug]` in the dictionaries. Every page closes with the offer, a quotation
addressed to the visitor whose fields are the demo form (`DemoSheet.astro`): ERP, quotations per month
and role qualify it, and the server's pure `demoFit` tags the mail's subject `[call]`/`[email]`/`[not-b1]`
— an unknown or missing answer is mailed, never refused, since the site deploys apart from the server.
**Product screens are real captures**: `bun run seed:demo` makes a demo workspace ("Norvia Conveyors",
everything invented; it runs under the test preload so it never mails), and with the app running
`CHROME=… bun --cwd apps/site snapshots` writes `src/assets/snapshots/<name>-{light,dark}.png` and
`snapshots.json` (`scripts/shots.ts` lists them; live SAP reads are page.route fixtures). The PNGs are
committed; `Snapshot.astro` serves AVIF/WebP with the dark one by the OS, and a dist test refuses any
page still drawing its pending placeholder.

It **deploys on its own** (`.github/workflows/site.yml` → `deploy/site.sh`, DEPLOY.md §16): Caddy
serves `~/site/current`, a link each deploy switches, so a copy fix is never an app release. The demo
form is the one server part: `POST /api/demo-request` on the **portal** process (`demo-request.ts`),
which **awaits** the mail to `DEMO_INBOX` (the request's only record, unlike every other mail) and
answers 303 to `/<lang>/thanks/` or `/<lang>/demo-error/`. Because the apex is same-site with `app.`
and runs ad scripts, `serve.ts` refuses any non-GET whose `Origin` is not the process's own (Better
Auth and the demo form aside).

## Mail

`apps/server/src/mail/`: `sendMail` is the seam — Resend when `RESEND_API_KEY` is set, otherwise the
console (the server log prints each mail, links included; tests read `devOutbox`). One sending
domain, `mail.<DOMAIN>` (`mailDomain`, Resend eu-west-1): Confire's mail from `notify@`, a tenant's
client mail from `<slug>@` (`Brand.sender`, set by `tenantBrand` — which is why `tenant.ts` reserves
the mail names as slugs), the display name quoted by `formatFrom`. Dev with a key also sets
`MAIL_DOMAIN=mail.confire.ai`: `mail.localhost` is unverifiable, so Resend refuses every send with a
403 the UI never shows. **Client mail is in its company's SAP language** (`mailLang`, `layout.tsx`):
`portal_company.languageCode` copies `BusinessPartners.LanguageCode` (→ `UserLanguages.Code`; 23/25
Spanish, anything else English) on an invite, an onboarding submit and a BP edit in Confire. A
new-client invitation has no BP yet, so it carries the sender's app language (`invitation.languageCode`),
which its lead gets in SAP. Staff and account mail stay English. Templates are React Email
components (`react-email`, pinned: 6.11.3 requires a `@react-email/render` that was never
published), one typed props object each, drawn in `layout.tsx`'s frame with a `Brand`. Sends are
fire-and-forget and never throw — a mail is never on a request's critical path.

**Two senders.** Confire's mail above (Resend) is for notifications and account mail only. A tenant's
**business documents** go from the tenant's own **Microsoft 365** mailbox (`document-mail.ts`,
`docs/superpowers/specs/2026-11-06-document-mail-design.md`), so a customer's reply reaches the
supplier: an admin connects it in Settings → Email (two plain routes, `/api/mail/microsoft/{connect,callback}`,
Microsoft's delegated code flow with PKCE through the sign-in app's registration, state in Better
Auth's `verification` table; one `document_mail` row per tenant, its refresh token `encryptSecret`ed and
never answered). The create pages that post a sales document (the quote page, Quotations/Orders
create, Copy to) draw a **Notify the client** box while a mailbox is connected, starting at the type's
default — never the quote page of a client's request, whose client hears by Confire's own mail (the
`quoted` notification) and answers in the portal, so `createQuote` ignores `notify` there; `configs.createQuote`/`entities.create`/`entities.copy` take `notify` (absent = no — the
assistant and MCP never send) and answer `mail` (`{ to }` / `{ skipped }`), the recipients read during
the request (`recipientsOf`: the document's active contact person, else the BP's `EmailAddress`).
After the response (`afterPost`, tracked by `notify.ts`' `background`): `printDocument` → one Graph
`sendMail` (the PDF attached, under 3 MB, as the type's *Send from* or the account; `letterHtml`, never
`sendMails`) → per project the document belongs to (createQuote's own; a copy's by walking its sources
back to quotations, `quotationsBehind` in `doc-chain.ts`) a `document_sent` event plus the PDF as a
`configuration_file` (`addDocumentSent`) — written after the send, and whether or not it went (`to` empty,
`error` staff-only). A failure is the poster's `document.mail_failed`; nothing retries (sendMail has
no idempotency key). Without `MICROSOFT_CLIENT_SECRET` the send goes to the console and `documentOutbox`.

**Notifications are a bell and a mail, each switched per event by every user**
(`docs/superpowers/specs/2026-10-22-notifications-design.md`; no admin decides for anyone).
`notifications.ts` holds the catalog (`NOTIFICATION_TYPES`: id, audience `staff`/`client`, group) and
is the only writer of `notification` (bell rows carrying their own `params` and tenant-relative
`path`, never a key to the event) and `notification_optout` (everything is on: a row is one
switch-off, so a new type needs no backfill). `deliver()` drops each person's switched-off channels,
then inserts the bell rows and sends the mails, each independent of the other. **Who is eligible is
`notify.ts`**, the project-event producer, fired after commit by `lifecycle.ts` (a
move, comment, file, `assign` — staff's Reassign — or a document's step, `ordered`/`in_production`/`delivered`/`invoiced` being
`project.order`/`.production`/`.delivery`/`.invoice`, an opened reclamation staff's `reclamation.opened`; a sent document tells nobody, its step already did) and by onboarding submit
and a document mail's failure (`notifyMailFailed`, to the poster): the client side
is the project's creator while still seated at its company; the staff side is the assignee while
still on staff, else every staff member (each kept or not by their own switch), so a request is never
silent; never the actor; an internal event tells nobody, `assigned` aside. Client mail wears the
tenant's branding and its slug as the sender; staff mail is Confire's, from `notify@`. Recipients are
read at send time; a mail failure lands on the event's `mailError`. Both routers carry the same six
`notifications.*` procedures over (the path's tenant, the session's user), and each SPA polls
`unreadCount` every 30 s for its ShellBar bell (`@confire/ui/notifications`). **Tests never send:**
`bunfig.toml` preloads `scripts/test-preload.ts`, which drops `RESEND_API_KEY` (and `CF_API_TOKEN`, or
the pairing tests create real tunnels, and `MICROSOFT_CLIENT_SECRET`, or document mail reaches Graph);
tests read `devOutbox`/`documentOutbox` and await `notificationsSettled()`, which waits out work that
started more work (a document mail's run ends in its event's notification).

Email + password sign-in requires a verified address (`requireEmailVerification`): sign-up returns
no session, and an unverified sign-in is refused with `EMAIL_NOT_VERIFIED` after mailing a fresh
link (`sendOnSignIn`). The test harness verifies its users directly before signing them in.

## The assistant

`apps/server/src/assistant/` and `apps/app/src/assistant/` (`docs/superpowers/specs/2026-10-24-ai-assistant-design.md`;
phases 1–3 built; MCP is §4.10). Claude through TanStack AI (`@tanstack/ai` + `-anthropic` on the
server, `@tanstack/ai-react` in the app); `model.ts` is the one provider seam (`ASSISTANT_MODEL`,
default `claude-sonnet-5-5`, for the chat and the extraction; `ASSISTANT_INTAKE_MODEL`, default
`claude-haiku-5-5` at low effort, for the intake; `ASSISTANT_EFFORT`, the chat's, default `high`;
tests swap in `fakeText` with `useTestAdapter`, and the preload drops `ANTHROPIC_API_KEY`). Staff
only: the portal has no assistant.

- **One chat, four agents by skill** (`skills.ts`, `@tanstack/ai-skills`' `withSkills`): `SYSTEM` is the
  general agent; the model loads the `configure` skill (quoting a request), the `report` skill (a
  report, or rebuilding one from a file) or the `model` skill (building a configuration model,
  `docs/superpowers/specs/2026-11-13-model-assistant-design.md`) with `load_skill` when the ask needs
  it, and answers anything else with none. The `model` skill's tools (`model-tools.ts`) are
  admin-only and never MCP's: it plans, waits for the admin's OK (`ask_user`), and `model_edit`
  answers a patch checked by `models.check` that the panel lays over the builder's record
  (`modelBridge.ts`), unsaved until the admin's Save; masterdata is a `masterdata_propose` card whose
  Create runs the editor's own save (`storeMasterdata`); versions are read through config-engine's
  `modelChanges` and restored through the builder's `restore`. A skill arrives as a tool result, so the prefix never changes; the catalog is in
  `load_skill`'s description (`tool-description`), `SKILLS_FINGERPRINT` is in `prefixHash`, and
  `load_skill` is never cleared by context editing. A page note says which skill a configuration's or a
  report's chat needs. Messages go to `POST /api/assistant` (`route.ts`, AG-UI over SSE, staff process
  only), **a drop included**: its files are uploaded first and ride the turn as `refs` (fenced to the
  thread, or its configuration; one outside is refused), so the chat decides what they are for — no
  classifier runs before it. On a configuration's chat a drop is still `assistant.extract`. The
  configure skill starts from `read_request` (`intake.ts`, Haiku: model, customer, name over the
  models' descriptions — nothing is created), whose card's Create is `assistant.start` (no model call:
  `createProject(…, "assistant")`, the thread linked, the drop copied to `configuration_file`), then
  `assistant.extract` (`extract.ts`); a run ends on `read_request` as on `ask_user`. Extract writes its
  result into the thread as a tool-call/result pair, so the chat reads one history.
- **The prompt prefix stays the same from turn to turn** (`route.ts`): one sorted tool set on every
  page (`CHAT_TOOLS`, `pages.ts`, then the middleware's `load_skill`), then `SYSTEM` and the thread's model block — the two system
  markers — and the per-turn page note (`page.section`, the language) as a `pageContext` text part
  opening the stored user turn (`contextText`; the panel, the search and `lastDrop` never show it,
  `withoutContext`). `CHAT_OPTIONS` adds top-level `cache_control` — required: the adapter adds no
  marker of its own once a request has one, so without it the history was never cached — and context
  editing (old tool results cleared past 80k input tokens, never what was read off files, asked, or a skill).
- **Extraction fills empty fields only.** `modelBlock` (the cache breakpoint: stable per model version,
  it lists options whether a rule rules them out or not) and `extractionSchema` (generated per model:
  objects and `anyOf` only — Claude's structured output takes `additionalProperties: false`, no `oneOf`,
  no bounds) feed one call; `planApply` (pure) turns the answer into one patch plus questions — a
  filled field that differs, an option the list lacks or a rule rules out, a number out of range,
  anything unsure. The view is read again after the model answers, so what the user typed meanwhile
  stands. A locked configuration, a switched-off workspace and an over-cap drop are refused before
  any model call (unbilled).
- **Provenance is on the configuration**: `configuration.sources` (key → `{ value, source }`), written
  only by `configs.calculate`'s optional `sources` in the same UPDATE as the patch; a write of a key
  without a source drops it (a human edit, the portal's included). The page marks a field ✦ while its
  entry still equals `value`, 💬 while a question is open (`marks.ts`). The chat's `configs_calculate`
  tool requires a source per written value (`missingSources`): no value from nowhere.
- **Tools are the procedures** (`tools.ts`), run with `call(procedure, input, { context: { headers } })`
  under the chat request's own headers — the builders are the permission; the page registry
  (`pages.ts`, route id → the turn's page note) is a hint, and **the thread outranks it**: a
  configuration's thread gets that configuration's note and model block on any page (the panel left
  on the home page after the chat created one), and the one tool set has the configuration tools, so
  a run that calls `configs_create` goes straight on — its answer carries the model block and what is
  missing. Business partners the chat reads are customers only (`CUSTOMERS_ONLY`, `intake.ts`, the
  customer value help's rule), whatever filter the model sends. Lists are capped at 20 rows (`LIST_CAP`,
  Joule's list card). A configuration's quotation is never the chat's to post: `propose_quotation` is
  `quoteDraft`, posting stays the quote page's.
- **SAP tools** (`orpc/routers/b1.ts`, `docs/superpowers/specs/2026-11-02-b1-tools-design.md`):
  `b1_find`/`b1_schema`/`b1_read`/`b1_write`/`b1_copy` are the `b1` router's procedures as they are,
  written once for the chat and for MCP later — so their caps (`top`, 20 rows unless asked, up to 500
  narrow ones; a list answered as `columns` + value `rows`, no per-row etag), strict field names (a wrong
  one refused with the closest real ones, before `compileList`) and proposals live in the handlers, and
  `tools.ts` adds nothing to them. `b1_read`'s `aggregate` (`groupBy` + `measures`, `AggSpecZ`) is
  computed by SAP: `compileAggregate` (`entity-list.ts`) writes `$apply=filter(…)/groupby(…)` — the
  filter inside `$apply`, as OData runs `$filter` after it — so a total is never the model's own sum.
  Which entity sets a read or write may touch is the user's own SAP access (**Per-user SAP access**, below), the same on the pages, in the chat and over MCP. Writes are the curated entities with
  every schema field (`entity-write.ts`' `schema` rule). **A write is a proposal** — `{ proposal }`,
  nothing posted, the run ends on it (`untilAsked`) and `B1WriteCard` shows it before → after with
  Post/Discard — unless auto mode is on (`assistant/auto.ts`): the workspace's
  `assistant_settings.b1AutoWrite` *and* the user's `ui_user_state` `assistant:autoWrite` (the chat
  box's toggle), and even then not for a copy to Invoices nor in a chat holding client content
  (`chatHasClientContent`, `auto.ts`): its files, a configuration that is a client's request, or a
  read of what a client wrote — a request list, or a client request's configuration, timeline or
  quotation (`readsClientContent`, checked by the chat's `onGuardToolCall` before the step's tools
  run; the run's assistant messages then carry `clientContent`, so later turns stay tainted). The
  chat's calls carry `assistantThreadId` in the call's context, which no request can fill. Post is
  `b1.post` (the spec's `b1.apply`: oRPC's client reserves `apply`/`call`/`bind` as proxy keys), in
  no tool set — the model cannot approve its own proposal — and it re-runs the checks with the
  proposal's ETag, so a record changed since is `CONFLICT`. `entities_rows` stays the configuration's
  customer lookup.
- **Per-user SAP access** (`docs/superpowers/specs/2026-11-26-sap-permissions-design.md`): every SAP call goes
  through the agent's one service login, so SAP's own permissions never apply and **Confire is the only
  fence** between a staff member and the company's data. The rule is pure, in `@confire/db/sap-access`
  (server enforces, app hides): per entity set a level `none`/`read`/`write` (Write implies Read and can be
  set on any set; `WRITABLE` — Quotations, Orders, BusinessPartners, Items, DeliveryNotes, Invoices — is only
  the Member default's write list; the owner is Write on everything and never editable). Access is
  **who may**, not **what Confire posts**: `curated()` (`entity-write.ts`: Quotations, Orders,
  BusinessPartners, Items) plus the copy flows (`findFlow`) still decides which sets Confire writes at all, so Write
  elsewhere is a stored level that posts nothing. A user's access is their role's **live preset** (`admin` and
  `member`, in `sap_access_role`; no row = `DEFAULT_PRESETS`, so a new workspace and a new SAP entity set need
  no backfill: members read everything but the twelve HR/security sets and write the six) with per-user
  exceptions on top (`sap_access_user`) — a preset change reaches everyone on it at once. `sap-access.ts` is
  the only reader and writer of both tables and `accessOf` fails closed. Procedures reach it through
  `userProcedure`'s lazy `sapAccess()` context: `requireSap(level)` (`.adaptInput` names the entity) or
  `assertSap` for several, refused as `FORBIDDEN` naming every set at once. Every SAP **write** is checked once,
  in `prepareWrite` (`entity-write.ts`, a copy being Read on the source and Write on the target); the customer
  value help (`isCustomerHelp`: customers' code, name, city) passes without Read on BusinessPartners; a
  report's or tile's stored result over a set the viewer cannot read is hidden, and the home's open counts
  show only readable sets. Background reads (masterdata sync, price lists, doc-chain, `advanceSapSteps`, UDF
  install) never go through `userProcedure` and are exempt. The `access` router (`adminProcedure`) edits it,
  but the Admin preset, an admin's exceptions and a role change are owner-only and nobody edits their own row;
  `me.sap` carries the user's access to the app, whose nav, search, home and `/b1/*` routes (`roleAreas.ts`)
  follow it, and Settings → Users is the matrix.
- **Threads** (`threads.ts`) are server-owned and append-only (Sonnet 5.5 refuses edited history): the
  route takes only the last user message's text from the client. One run per thread under a lease
  (`takeLease`/`withThread`, `THREAD_BUSY`); one thread per (user, configuration) plus general ones.
  A user's chats are listed (`listThreads`: pinned, then the latest; search over title, configuration
  name and the chat's text), renamed, pinned and deleted (`deleteThread`, under the lease) — their own
  only. New chat is the user's blank thread if there is one (`blankThread`); a configuration's chat
  starts over by Delete. Each message carries when it was stored (`metadata.at`, `stamped`): on the
  message, never a part, so it never reaches the model or `prefixHash`.
  Stored file parts keep a reference (`metadata.file`), never bytes; `hydrate` refills them. File refs
  are fenced by tenant and by their own project or thread. PDF, PNG and JPEG, by their bytes, and
  spreadsheets (`sheet.ts`, SheetJS from its CDN — npm's is stale): xlsx, xls, ods by bytes, CSV by
  name and text, read as a text part (Claude's documents are PDFs; the adapter has no `container_upload`
  for the code sandbox) — each sheet's first 200 rows as CSV, its formulas, and an xlsx's pivot tables
  by definition (rows, columns, values, filters, source; read off the zip, SheetJS's free build skips
  them). Stored empty like a file's bytes, made again on `hydrate` (cached per file id).
  Thinking is on and summarized (`reasoning: { level: CHAT_EFFORT, summary: true }`); the thread keeps
  it for the panel. A block is signed against its run's prompts and tools, and replayed into another
  prefix it is a 400 "bound to a different conversation": each stored assistant message carries its
  run's `prefixHash` (system prompts, tools on the wire, model, effort, options, adapter version), and
  `replayable` sends an earlier turn's thinking back only when that hash is this run's. A refused
  replay marks the turn `resetThinking`, after which nothing older is replayed.
  A run is stored as it goes (`completeUpTo`): after each step whose tools all answered, and again
  however it ends, so an error, a disconnect or the budget never loses a tool that ran (a SAP record
  auto mode posted would otherwise be posted again on a retry). The lease (`takeLease`) has a holder
  (`lease_id`): each model call renews it, and only the holder releases it.
- **Metered and capped**: `usage.ts` writes one `ai_usage` row per model call (`meter` middleware, cost
  from `PRICES`; tagged with the chat's loaded `skill` and the `tools` whose results it read, or the tool that made it) and `assertAssistant` refuses when the workspace's switch (`assistant_settings`) is off
  (`ASSISTANT_OFF`, an admin's fix), the server has no `ANTHROPIC_API_KEY` (`ASSISTANT_UNAVAILABLE`, the
  operator's fix — the panel and Settings say which), or this month's cost reached
  `ASSISTANT_MONTHLY_LIMIT_USD` (default 25). `rateLimit` is 20 calls a
  minute per user. Env read with `||`, not `??`: compose passes an unset variable as `""`. Inside a
  chat run the limit is read again before each further model call (`budget`, `onShouldContinue`):
  over it, the loop stops after the tools it ran. Admins read the meter on the AI usage page (`/usage`, the side nav's AI group;
  `assistant.usageReport`: this month by day, step — reply, tool results, intake, extraction — skill, tool and user, the last six months against the limit). A declined answer (`stop_reason: "refusal"`) is a
  `confire.refusal` CUSTOM event the panel shows (`REFUSAL_EVENT`).
- **MCP** (`mcp.ts`, spec §4.10): the user's own Claude/ChatGPT on `https://mcp.<DOMAIN>` (`mcpUrl`, dev
  `http://mcp.localhost`), one address for every workspace. It is its own host: `index.ts` sends it to
  `mcp.ts` before the staff app (MCP at `/`, nothing else). Dev's port 80 is `bun run dev`'s `dev:mcp`
  forwarder (needs `net.ipv4.ip_unprivileged_port_start=80` once); `patches/` lets `@better-auth/mcp`
  take plain http on `*.localhost`, not only `localhost`. **Better Auth is the authorization server and decides the tenant**: `jwt()` + `@better-auth/mcp`'s
  `mcp()` (`auth.ts`, open DCR, consent page `/oauth/consent`); `postLogin.consentReferenceId` is the user's
  one staff organization and `customAccessTokenClaims` writes it as the `tenant` claim. `requireMcpAuth`
  verifies the JWT (JWKS over loopback); `mcp.ts` then joins the membership live, checks the *External AI*
  switch (`assistant_settings.mcp`, `MCP_OFF`) and builds the tools' headers itself (`x-tenant` from the
  token, never the request) plus `InitialContext.mcpUserId`, which `userProcedure`'s `requireUser` reads
  instead of a cookie (`sessionProcedure` stays cookie-only). The server is `@tanstack/ai-mcp/server`'s
  `createMCPServer` over **the chat's own tools** (`mcpTools`, `MCP_TOOL_NAMES`: the chat's set less the
  thread's), so caps, sources and customers-only hold over MCP too; each reads its call off `ctx.context`
  (`CtxOf`). **No SAP write over MCP without the user's accept**: auto mode never applies to an MCP call
  (`autoWrite`), and `b1_write`/`b1_copy`/`post_quotation` (destructive) ask through MCP elicitation
  (`requestInput`) with a server-built before → after, then post with `b1.post` / `createQuote`. The
  `rateLimit` window is shared with the chat. A client that cannot elicit posts nothing (ponytail).
- **Reports** (`apps/server/src/reports/`, `apps/app/src/reports/`,
  `docs/superpowers/specs/2026-11-03-assistant-reports-design.md`): a report is made by its chat — any
  general chat's first successful `report_set` (= `reports.set`, refused without a chat thread in the
  call's context and in a configuration's chat) creates the `assistant_report` and links the thread
  (`assistant_thread.report_id`, `adoptReport`); a report's chat never becomes a configuration's. The model
  writes a `ReportDef` (datasets, lookups, derives, widgets — `@confire/db` `report.ts`); the server
  computes every figure: `validate.ts` refuses with every problem at once, `plan.ts` turns measures into
  `$apply` reads (a date grouped by day, bucketed in `aggregate.ts` by its text), `run.ts` follows every
  `nextLink` (40 pages a read, then `partial`), falls back to reading rows when B1 refuses `$apply`
  (`toParts` makes them the same partials) — always for a lines dataset, as B1's `$apply` over the
  lines crossjoin names no line field (verified, spec §3.3) — attaches lookups 50 keys a read and reads tables' rows
  (2,000). The chat gets `summarize`, never rows; the `report` skill is its guide, and asks one
  brief first (`ask_user`'s `more`: up to four questions in one card). `filters` is the report's filter
  bar — the list's `FilterHeader` in a card, every header field of the report's data in Adapt
  Filters (`ReportResult.filters`); `reports.run` takes its values and
  `barConds` (`plan.ts`) turns them into each dataset's conditions (a measure's own one stands).
  `/reports/$id` is `ReportPage`, the report alone, and its chat is the panel: *Edit* opens it and a
  chip puts "change this" in its box (`openChat`), the panel's `report_set` re-reads the page, and a
  general chat's first `report_set` navigates there mid-answer, the same ChatView streaming on. It runs
  live on open, and *Save to home* makes it a tile: `reports.tiles` shows the last run's first KPI (its `report` entry in the SAP
  cache, so hidden after a company switch); nothing re-runs it but its page (open, Refresh). A report over Confire's Configurations taints
  the chat (auto mode). Not an MCP tool.
- **The panel** (`AssistantPanel.tsx`, `docs/superpowers/specs/2026-11-06-joule-assistant-design.md`) is
  Joule's card, shell state (`AssistantProvider` around `AppShell`), and the ShellBar's toggle is the
  only way into a chat. Once opened it stays mounted, and its `ChatView` keeps its
  place in every state, so an answer streams on through close, maximize, restore, drag and a page
  change. It shows one chat (`threadInput`): one picked in its ☰ drawer (`ChatDrawer.tsx`: New chat,
  Pinned and Chats, each row's ••• to pin, rename, delete), else the page's own (a configuration's, a
  report's via `reports.get`), else the latest general one. A report's chat picked goes to its page; a
  configuration's stays put, with *Open configuration* among the next actions under the answer. Its box is `cardBox`
  (`geometry.ts`): 416 px under the ShellBar at the right, wherever it was dragged by its header
  (clamped into the window, over the ShellBar too), or maximized to the whole window with the drawer as
  a sidebar and Joule's 0.5 s transition (none with reduced motion); any navigation by the chat brings
  it back to the card. Each `ChatView` writes its
  finished messages into every cached copy of its thread, as a chat reads its copy once. **Only a
  decision is a card in the chat** (`steps.ts` `DECISION`: `read_request`, `ask_user`,
  `propose_quotation`); everything else the agent does is a **step** — its thinking and each other tool
  call one line in a fold (`Steps.tsx`), open while it works, `N steps` after, a run's turns merged into
  one. **The tool's name picks the card** (`cards/registry.tsx`), never the model — in the chat for a
  decision, behind its step's line otherwise — and a card renders the tool's output, so its figures are
  the server's; a card's actions navigate, scroll the page to a field, or call a procedure directly
  (the question chips, Pick), never the model, save the choice card's pick, which is sent as the user's
  next message. **`ask_user`** is how the model asks between known options: its run ends on the result
  (`untilAsked`, `route.ts`) and the pick is the user's words, the source of what it writes. **One
  question on screen at a time:** an open ask hides the question card, which asks a configuration's
  open fields one at a time (`nextQuestion`: Skip sends one last; "Not sure?" shows what similar past
  quotes used for a field the model's history maps) and waits while the chat works. Its writes skip
  the model; once only skipped questions are left, the answers go to the chat as the user's message
  ("My answers, already saved: …"), so the model knows whose they are and goes on. The panel's
  configuration is the route's, else the thread's. The prompt (`SYSTEM`, `pages.ts`) makes the model
  lead in order until the candidates show: the panel's parameters and customer first (it waits), then
  what the card does not ask (a table's rows, a broken rule), one per answer and never ending on
  nothing while something is missing; then the user picks in the candidates card and "Review and
  post" opens the quote page. The model selects or prepares the quotation only when asked. Colours are Joule's palette in Horizon
  and Horizon Dark (Horizon Auto by the OS) and the theme's own parameters elsewhere (`palette.ts`, the
  `--cf-a-*` properties set inline on the panel), and there is no stylesheet: every style is inline on
  the UI5 components (parameters set on them, which reach their shadow DOM). `scripts/assistant-eval.ts` is the hand-run eval (it spends
  money and says so first) for the extraction; `scripts/assistant-chat-eval.ts` scores the chat's
  loop on scripted scenarios per effort level (`assistant/chat-eval.ts`, the same warning).

## `packages/config-engine` — the calculation core

Pure, dependency-free (zod only). **The server is the one source of every figure**
(`docs/superpowers/specs/2026-10-24-server-config-view-design.md`): both process pages send what the
user changed and draw the view they get back. The engine runs in the browser only in the model
builder's preview of an unsaved model, which nothing stores or quotes. `formState` turns a
propagation into the plain-JSON form both pages draw (and the preview builds the same way);
`money.ts`' `pairMoney` prices one (candidate, batch) pair — outputs, items split, a typed price wins
— for both the page's cost breakdown (`costBreakdown`) and the quotation's lines.

A `ModelDef` (one jsonb document) → `propagate` (iterate defaults/computed/visibility to a fixed
point, eliminate impossible options) → `enumerate` (DFS over open parameters, capped at 200
candidates) → `computeOutputs` (BOM, routing, cost, price: material + operations + the visible
parameters' `priceExpr` — "other" — are the unit cost, and the price is that cost ÷ (1 − margin);
the margin is a share of the price, `pricing.margin` unless the configuration's own
`configuration.margin` is set, laid over the model by `liveEngine`/`liveProject`). `dsl.ts` is a small hand-written
expression language; `check.ts` validates a whole model and is the gate on save, so a model that
saves cannot produce a parse/unknown-ref error at runtime.

**Tenant visuals** (`docs/superpowers/specs/2026-11-09-tenant-visuals-design.md`) are code a Confire
developer writes for one tenant: a picture beside a field group with a calculation of its own, for
what the formula language cannot do (it has no loops, on purpose). Two halves share a kind id: the
calculation in `config-engine/src/visuals/` (`VISUALS`, a folder per tenant — hera's `sheetLayout`
nests pieces on a sheet) and the drawing in `@confire/ui/configurator/visuals/` (`VISUAL_VIEWS`,
lazily loaded; a test keeps the lists equal). A model places one in a group like a table
(`ModelDef.visuals`: kind + a formula per input); `propagate` runs it in its fixed-point loop
(`computeVisual`, memoized, a throw or an undecided input = no outputs) and writes its outputs as
`<key>_<output>` for every formula; the view rides `FormState.visuals`, and the group draws its fields
in one half and the picture in the other. A kind lists the tenant slugs it serves (`tenants`):
`models.save` passes `context.tenantSlug` to `checkModel`, the builder only offers the tenant's
kinds. Staff only: `toPortalForm` and the portal's model drop them; chat and MCP results drop the
drawing data (`withoutVisuals`).

`ResolvedLookups` is the seam: the engine never sees where options came from — manual lists and
tenant `config_masterdata` rows (kind `table` = values maintained in Confire, kind `query` = rows
cached from a B1/Beas read) are all resolved to the same shape by `apps/server/src/lookups.ts`
before the engine runs. **A model holds no table definitions**: it names masterdata, and
`referencedTables` decides which of them a resolve actually loads.

`ResolvedLookups.prices` is the same seam for **BOM material cost**. A BOM line carries no price:
it names an item, and `pricing.priceList` (a B1 `PriceListNo`, mandatory, `checkModel` refuses a
model without one) says which price. The list is cached whole by `price-list.ts`: one stored SQL
query per list (`SELECT ItemCode, Price FROM ITM1 WHERE PriceList = <n> ORDER BY ItemCode`, created
on first use like the open counts', so SAP must allow ITM1 in `b1s_sqltable.conf`), paged into a
`price_list` entry of the SAP cache — filled when a model with a BOM is saved and its list is
missing or stale, refreshed in the background after 24 h, forced by a configuration's Refresh
(`configs.sync`). A refused read is the entry's `error`, which the process page names (no fallback).
`bomItemCodes` decides which codes to look up:
the string literals in each `itemCode` expression (the builder's value help writes one), plus the
resolved domain of a bare identifier, because a parameter holding the code is the other shipped
shape. It is also what keeps the price read small. An item with no row in
the price list costs 0 and its BOM line is flagged `unpriced`; the process page names each one as a
warning, so one missing price never stops a calculation (or offline work).

**Nothing is snapshotted.** One configuration is one row: `configuration` carries its own
`entries` + `candidates` + `selection`, and a recalculate overwrites them in place. Model and
lookups are resolved on every read (`liveEngine` in `config-project.ts` — the engine's server half,
out of the router so the portal process can import it without the internal auth), so a quoted
configuration is re-priced against what the cache says now rather than what it said then —
`quotedValue`/`quotedCost` are the only frozen numbers, captured when the quotation is posted. (A portal
submit freezes the client's inputs and indicative prices — on its append-only event row, not the
project.) A stored calculation is **stale** once the model, its price list or a masterdata row it
reads (`syncTables`: its rows changed in a refill, or edited) is newer than `calculatedAt`, and every read that answers a view
refreshes a stale one first while its side may write the project (`liveProject`) — a locked project
shows its stored calculation as it is.

**Inputs and candidates move in one statement.** `candidates` is emptied in the same `UPDATE` that
writes `entries`/`batches`/`tables`, so a reader sees either the old inputs with their candidates or
the new inputs with none — never a mismatched pair. That is why there is no `calculated` status:
`calculatedAt !== null` is the whole freshness signal. Who may write a project's inputs is
`assertWritable` (`lifecycle.ts`): `canEdit`, a custom editable step before the pipeline's first fixed
one whose turn is the writer's. An edit is a **patch** (`config-patch.ts`:
`set`/`unset`/`batches`/whole `tables`), validated against the model with one refusal naming every
problem, then **merged in SQL** (`entries || set - unset`), so two writers of different fields never
overwrite each other. The calculation's own write touches only candidates/selection/`calculatedAt`,
and only if `updated_at` is still what it read — a patch landing meanwhile wins. It never enumerates
while the view's `missing` (name, customer, batches, required parameters, the items grid) is
non-empty or a rule is broken, and a calculation that cannot complete is state (`calculation:
failed`), never a thrown error, and is not stored.

**One edit is one call.** `configs.calculate` writes the patch (name and customer too) and answers
the view (`config-view.ts`: form state, `missing`, candidates' prices, per-quantity costs, coded
`issues` — plain JSON, no raw engine output); `get`/`update` (the model switch, nothing else) add the
model and the option tables it names (`tables`: value-help seeds, table-cell options — one read, no
separate lookups call), `select` answers the same. The page commits on change, never per keystroke, with no timer:
`usePatchQueue` (`@confire/ui/configurator/patch.ts`) keeps one call in flight, merges commits
meanwhile, puts picks behind edits, and the page draws the pending patch over the last answer
(`useConfigProcess.ts`). A 4xx drops the pending patch and refetches; a failure to reach the server
keeps it for Retry. The portal's `projects.calculate` takes the same patch.

## `packages/b1` — the SAP connector

Ported from the vendored `b1-mcp-server/` (MIT, SAP's sample). The MCP *protocol* is deliberately
not in the data path — its write layer is elicitation-gated, has no ETag handling anywhere, and
never parses `NavigationProperty`. The *services underneath* it are what got ported.

- `query.ts` is the **only** module that builds a Service Layer URL. Everything else passes data.
- `B1Transport` is the seam: `DirectTransport` is its one implementation, named methods over a
  `B1Requester` — in production the tenant's agent (`remote.ts` `agentRequester`, one `agentPost`
  per call, which adds the bearer, the Access headers, the company and the timeout). **Call sites
  never see a URL.**
- There is deliberately **no `readAll`**. `readPages(t, set, q, { maxPages })` takes a *required*
  cap so an unbounded fetch can never hide behind an innocent-looking line.
- `readNext` is the one method passing a B1-supplied link on; the agent resolves every path under
  the service's base and refuses one outside it.
- `sqlQuery(code)` runs a stored `SQLQueries` entry. The home's open-document counts are one (`open-counts.ts`):
  created on first use under a code hashed from its text, with one `$count` per set when SAP refuses it, and
  kept as the workspace's `open_counts` entry of the SAP cache for 10 min. The tiles read it once per sign-in.
- `action(set, key, name)` is a bound document action (`Quotations(5)/Close`); the agent allowlists
  the names again on its side. `updateEntity(…, { replaceCollections })` sends
  `B1S-ReplaceCollectionsOnPatch` so a PATCHed `DocumentLines` replaces the stored lines.
- `metadata.ts` parses EDMX with `fast-xml-parser` into plain JSON (SAP's parser builds `Map`s,
  which neither cache in jsonb nor cross the wire) and adds `ReferentialConstraint` parsing —
  that is what yields `CardCode → BusinessPartners` and makes the entity UI possible.

Deliberate fixes on port, all load-bearing: `buildKeyValue` (escapes quotes, handles composite
keys); `B1Error{status, code}` instead of `Error(string)`. The session's own fixes moved into the Go
agent's `session.go` with it: every `Set-Cookie` kept whole by a cookie jar (splitting on `,` shreds
`Expires=Wed, 09 Jun …` and loses `ROUTEID`, which a load-balanced Service Layer requires), one
in-flight login (N cold requests otherwise burn N B1 licence slots, tested), a re-login once on 401,
and self-signed certificates accepted on all three SAP services.

Beas is not a second package: it is the same session on the agent with a different `basePath`/`auth`
and the route `/beas/request`. Confire always builds its transport; an agent without Beas answers
503, as `/print` does without printing. The entity pages read Beas' `BEAS_ENTITIES` (`entity-profiles.ts`,
Reclamation) through the same `entities.*` (`sourceOf`), read-only, with Beas' dialect in
`compileList` (`like`, `$top`+`$skip`+`$orderby`, no `$count`, no date filters); the shell shows them
only while `me.beas`.

## Live queries are data, not paths

`config_masterdata.query` is `{ entitySet, filter?, orderby? }` plus the display-only `labels`/
`hidden` and the `syncMinutes` staleness setting. `$select` is **derived from `columns`** and never
stored, so the two cannot disagree. Value-help paging uses a `$skip` offset — a cursor that can
express nothing but paging.

`apps/server/src/b1.ts` is where a tenant becomes transports: `tenantConnector` → `runnerFor`
(the `QueryRunner` seam, which only the **sync** and the editor's live preview still hold) and
`toOrpcError` (B1 status/code → `ORPCError`, a lookup rather than a regex over a message;
`COMPANY_CHANGED` and the agent's `AGENT_REFUSED` have cases of their own).
`runnerFor` returns one page per call and nothing else — the sync walks a table by following
`nextSkip`, so no multi-page branch can hide an unbounded read.

`doc-chain.ts` walks SAP's half in **one stored SQL query** and nothing else (`CHAIN_SQL`: the asked
quotations as parameters, 50 a call — `Q.DocEntry IN (:q1 … :q50)`, keyed or not — and every
order/delivery/invoice line descending from them; joins only, no `BETWEEN`, refused live). There is no
`$crossjoin` fallback: a SAP that refuses the query fails the walk. Not OData: B1's `$filter` has no
lambda operators, and the file records the three verified 400s that prove it. Its walk
is **per line** (`lineChain`, the timeline's chain and `advanceSapSteps` alike): a quotation line names
its configuration (`U_CF_Config`; an untagged one, posted before the tag, is the naming project's —
`lineOwners`), and every later line is credited through its `BaseType`/`BaseEntry`/`BaseLine`, so a
copy made in the B1 client is followed too.

## The SAP cache — the runtime never touches SAP

Everything Confire keeps from SAP is one table, `sap_cache` (`docs/superpowers/specs/2026-11-09-sap-cache-design.md`),
and `apps/server/src/sap-cache.ts` is its only reader and writer. A row is (tenant, `kind`, `key`,
`seq`): **seq 0 is the entry** — its `company`, `fetched_at` and `error` say whether it may be used,
and a one-value kind keeps its value in `data` — and a many-row kind (`masterdata`, `price_list`)
keeps its SAP rows at seq 1…n. The kinds: `schema`, `entity_list`, `beas_schemas`, `currency`,
`open_counts`, `print_layout`, `masterdata`, `price_list`, `report`; how long each lasts is one map,
`LIFETIME_MS` (a masterdata's own `syncMinutes`). **The company rule**: an entry is written under the
company the SAP call carried (`B1Transport.companyDb`), a read treats one of another company than
`sap_connection.company_db` as absent, and `adoptCompany` deletes the tenant's rows in one
statement — the read rule is what keeps a refill of the old company, landing after the delete,
unseen. Every timestamp is the JS clock's. A one-value kind is read through `cached` (in-flight
dedup per process; a failed load stores nothing); a many-row kind is refilled by `fill`.

A `query` masterdata's **values** are its `masterdata` entry (key = its id), refilled wholesale by
`masterdata-sync.ts`. `resolveLookups` reads Postgres and nothing else, which is the point: with
the agent switched off the configurator still renders every section, parameter, BOM and routing
line with its cached options and prices, and a stale cache is a page message instead of a failed
request.

- **A refill streams.** `fill` walks the pages and inserts each, so a table with no declared row
  limit still costs O(page) memory. `packages/b1`'s `readPages` buffers everything and is
  deliberately not used here. Delete + refill share one transaction (under an advisory lock per
  entry, so the staff and portal processes never collide): a walk that dies partway leaves the
  last good set in place, and its failure lands on the entry's `error`.
- **`seq` is the read's order** — that is what replays the query's own `orderby` when the value
  help pages it back out.
- **Rows are stored raw**, not `Val`-projected: projection happens at read time.
- **`fetched_at` is not `changedAt`.** A many-row entry's seq-0 `data` is `{ rows, hash, changedAt }`:
  `changedAt` moves only when a refill's rows hash differently. `fetched_at` drives the lifetime;
  `changedAt` decides whether a stored calculation is stale, so a refill that reads the same rows
  (the daily price list, a frequent masterdata sync) leaves every calculation and its pick alone.
- **Freshness is a TTL checked on read**, not a schedule — there is no job runner in this repo, and
  `ensureFresh`/`ensurePriceList` fire off the request path and never throw, so a cold cache serves
  empty and fills in behind rather than hanging a page load.
- `syncTables(model)` = `referencedTables` ∪ `history.table` ∪ `pricing.operationTable` — what has
  to be kept fresh, as opposed to what a client may page. The delete guard uses it.
- `cachedLookups` splits in two on purpose: the canonical resolve is memoized per (tenant, model),
  one entry each, versioned by the model's `updatedAt`, its price list's `changedAt` and every
  `syncTables` row's `changedAt`/`updatedAt` — the timestamps `isStale` reads, so neither process
  (staff, portal) can recalculate against rows older than the ones that made it stale; there is no
  in-process version counter. `bindEntryValues` — which loads the rows a *stored* configuration
  names past the canonical page — stays uncached, because entries are unbounded user input and a
  key that grew with them would leak.
- **A query table is a domain only when it is whole.** The resolve reads up to 200 rows (the
  candidate cap); a bigger table keeps its first 200 marked `partial`, and a parameter over it is
  picked through the value help (a `dropdown` too), never enumerated and never "short of values" —
  a pick is still ruled on. `DEFAULT_PAGE` is paging only.

## Writing to SAP

- **ETag always.** Updates carry `If-Match`; a 412 surfaces as `CONFLICT`. There is no force path.
- **Curated-only.** `entity-profiles.ts` names four entities (Quotations, Orders,
  BusinessPartners, Items); `entity-write.ts` is the one create/update/copy, called by the pages
  (`entities.*`) and the assistant's tools (`b1.*`) with a **field rule** the server sets: `profile`
  (the pages': exactly the profile's fields, `pickEditable`) or `schema` (the tools': every field of the
  cached schema, collections included, an unknown name refused). Both require a curated entity, so
  the pages' field list is what they *offer*, not the security boundary. Everything else B1 exposes is
  read-only — DeliveryNotes and Invoices included, which stay copy targets (a copy keeps its
  `CopyHeaderZ` allowlist under either rule). `entities.metadata` hands the profile rule to the
  browser as per-field `Editable`/`Required` (`toConstraints`), so the form and the allowlist cannot
  drift.
- **Idempotent quote write-back.** `configDocumentCommandId()` (SHA-256 over
  `tenant|canonicalJson(each configuration's selected assignments and rows)`, keys sorted because Postgres reorders
  jsonb) is written to `U_CF_Key` and checked before create. It hashes the selected
  *assignments*, not their indices — an index only means something against the candidate list that
  produced it, and a recalculate replaces that list. `configuration.b1DocEntry` covers a double
  click; the UDF covers the case where B1 created the document and the response never arrived.
  A missing UDF **refuses to run** rather than risk a double-post — see `docs/sap-b1-durable-writes.md`.
  Nobody installs the UDFs by hand: `agentStatus` (the onboarding and Settings poll) runs
  `ensureUdfs` (`agent-pairing.ts`) once per company per process, off its own path — `CONFIRE_UDFS`:
  `U_CF_Key` on OQUT and OCRD, `U_CF_ItemCode` and `U_CF_Config` on QUT1. One row per kind is the install: B1 adds a
  marketing document's UDF to every document of its kind (verified live: OQUT's reached ORDR…, QUT1's
  every lines table). Creating one drops the tenant's stored schemas, which never expire on their own.
  **Several picks are one offer**: `buildQuoteLines` orders them (candidate, batch) and sends every pair
after the first as `LineType: dlt_Alternative`, which B1 leaves out of DocTotal — and so does
`quotedValue`.
  **Several configurations are one quotation**: `quoteDraft`/`createQuote` take `configIds` — one
  customer's internal drafts without a quotation (the Configurations list's *Copy to → Quotation*,
  `docs/superpowers/specs/2026-11-16-configs-to-quotation-design.md`). Every line carries its
  configuration's id in `U_CF_Config` (`CONFIG_UDF`), each configuration's picks are an offer of their
  own (its first pair regular), and each points back with `b1DocEntry` and its own `quotedValue`. A
  half-finished merged post is finished by the same call, once the quotation's key proves it is this
  post (`assertPartial`). A lone candidate with no picks is quoted at every batch (`effectiveSelection`).
  `createQuote` (`config-quote.ts`) is create-**or-modify**: a reopened configuration re-quotes its open
  quotation in place — only its own lines: the others are sent back by `LineNum` alone (PATCH + If-Match + replaced lines + a rewritten key; a 412 whose re-read shows
  our key is the lost-response success), and posts a new one once B1 has closed it — then the hash
  covers the replaced `DocEntry` and the pre-check excludes it. Staff close a quotation with
  `entities.close`. The §16 behaviours of a live B1 are marked `unverified (spec §16)` in code.
- **Document copy** (`doc-copy.ts`): target lines carry `BaseType`/`BaseEntry`/`BaseLine` — that is
  what makes B1 close the source lines instead of creating an unlinked document. The line field
  list is an allowlist; `BaseLine` is the source `LineNum`, not the array index.
  **A configured part becomes an item on Quotations→Orders**: a quotation line still on a generic
  item with a code in `U_CF_ItemCode` (`ITEM_UDF` — fixed: a model mapping its item code elsewhere
  gets no item made) is made real before the order, because B1 will not put another item on a line
  linked to its base. `planCopy` (`entity-write.ts`, for the draft, the page, the chat, its Post and
  MCP alike) reads which codes are items by now; posting then creates each missing one as a
  duplicate of its generic item (`duplicateItem`: all but code, name — the line's description — and
  what is B1's own), PATCHes the quotation's lines onto them (`swapLine`: merged by LineNum, the
  line's own figures sent back so nothing re-prices), and only then copies. Each step checks before
  it writes, so a retry goes on where a failure stopped. The draft page says which items it makes; a
  proposal lists them and the quotation lines (`proposalOf`).

## List Report / Object Page

Copied from the Beas client (`LIST-REPORT-OBJECT-PAGE.md`, `VALUE-HELP-AND-KEY-NAVIGATION.md`):
two shells in `packages/ui/src/` (`@confire/ui`, imported by path: `@confire/ui/list-report/ListReport.tsx`)
driven by **declared** per-entity configs. Metadata never
generates a page.

- **The data source is injected.** The shells never import an app's oRPC client: they read and write
  through `UiSource` (`source.tsx`) — the internal router's own client and query utils, provided once in
  `apps/app/src/main.tsx`. The query keys therefore stay the app's, so the app's own cache writes
  (`QuoteCreatePage` seeding `entities.one`) still land. `global.css` (UI5 quirks the shells need) lives
  there too. `bun run test:ui` runs its tests. The portal provides its own (`apps/portal/src/main.tsx`):
  value help over `projects.queryPage`, personal views only.
- **Shared beyond the shells:** `configurator/` (`configuratorSections` — the model's sections as
  `ObjectPageSection`s for the caller's one scrolling `ObjectPage` — and `ConfigTable`: both draw a server
  form state — the preview's is built locally — and report each change; `patch.ts`, the patch merge and
  the one-in-flight queue both SPAs send through), `money.ts`,
  `timeline/` (`ProjectTimeline`; `stepView.ts`, a configuration's step as every list and page of both
  apps draws it — the admin's label, else `UI_STEP_<KEY>` in the `@confire/ui` bundle — drawn by
  `StepTag.tsx`), `journey/JourneyBar.tsx` (the pipeline's steps as the progress bar) and `confirm.ts`'s
  `promptNote`.
- **Features are declared.** `apps/app/src/features/b1/` (documents, business partners, items; `B1_FEATURES`
  is the registry — the `/b1/$entity` routes accept nothing else, and the side nav and search list
  it). A feature is plain object literals: list columns, filter fields, system views, header, section
  tree. Local lists (configs, models, masterdata) declare theirs in the route file. The model builder
  is declared the same way (`apps/app/src/features/model/`: the model, a parameter, a table, as
  functions of `t`), and so is the masterdata editor.
- **Two ways to save, no third.** Every record page but the configurator is the shared `ObjectPage`
  with an explicit Save that sends what changed; the configurator autosaves (`usePatchQueue`). The
  record's lifecycle is `useObjectRecord` (`object-page/useObjectRecord.ts`, its rules as a pure
  reducer in `recordState.ts`): buffer, baseline, dirty, the leave guard, the save pipeline (probes →
  rules → `onSave`). `ObjectPage` makes one from its props, or takes a `record` made outside — the
  model builder's scope (`draftScope.tsx`) keeps the model's alive across the builder, parameter and
  table routes, so opening a parameter drops no edit. Options, each meaning something for any record:
  `alwaysEdit` (no Edit; a save rebases and editing goes on; Cancel leaves through `onLeave`),
  `validate` (the record's own rules — they *replace* the declared ones, `required` then only draws
  the asterisk; fields by key, cells as `<row>:<column>` under the table key, `other` for what has no
  field), `sameRecord` (the guard's "still here"), no `constraints` (every declared field is the
  record's), `update(fn)` (one edit over several fields), `save(next)`, and `onSave` may resolve with
  the record as stored. The model is a record of flat keys (`features/model/record.ts`:
  `pricing.priceList` = checkModel's issue path); its Save is one `models.save` of `diffModel`'s patch
  plus the portal columns when they changed. Each model write (create, save, duplicate, a masterdata rename) is a numbered full
  snapshot in `config_model_version`, written by `model-versions.ts` in the write's transaction; the
  builder's Versions page diffs two (`config-engine`'s `modelChanges`, which the assistant uses too) and restores one by loading it into the record,
  so a restore is an ordinary Save (`restoredFrom`).
- **Declarations, not templates, where a field will do.** A `Subsection` holds fields, groups or a
  grid like a `Section`; `DetailFeature.mode: "tabs"`
  puts one section at a time behind a tab bar, the open one in `?section=` (`sectionParam.ts`).
  `FormField.help` is the ⓘ. **Control kinds**: a field's or column's `controlType` names an entry of
  the page's `controls` map (the builder's `expr`, `masterdataQuery`, `batches`… in
  `model-builder/controls.tsx`) — one entry serves every field and grid cell of its kind; a control
  may `patch` several values (a pick that fills its neighbour). A grid's `newRow` and `onChange` are
  its line seed and its side effects. Every editable grid is `EditGrid`.
- **Problems are messages, never a red strip.** Every Object Page — the shared one, the configurator
  in both SPAs, the portal's company page — has one messages button first in its title
  (`@confire/ui/PageMessages.tsx`), each section's anchor or tab counting its Negative ones. The shared
  page builds the list from the record (field, cell, `other`, an unmatched save failure) plus the
  caller's `messages`. It opens itself only when an action comes back refused — a Save stopped or
  rejected (`record.refused`), an autosave refused or a calculation failed (`useRefusals`) — and only
  for a Negative message. An informational `notice` strip stays: information, not a problem.
- **Labels sit beside their fields** everywhere, by *not* setting `labelSpan` (UI5's default puts them
  on top below 600 px of the form's own width), with one column layout, `FORM_LAYOUT`
  (`@confire/ui/formLayout.ts`). No code sets `labelSpan`; a grid in a form spans its item's whole
  grid (`TABLE_ITEM`). An option's price closes its control's row in `ConfiguratorForm`.
- **Metadata only merges** (`metadata.ts`, Beas `ii`/`rg`): label, type, options and
  MaxLength fill what a declared field left out; `Required` becomes `required` unless the field
  declared a function; editability is `isEditMode && Editable && !readonly` (on create, `Required`
  counts too). The one thing metadata adds: `U_` fields as hidden columns and an auto
  "User-defined fields" section. Enum options carry B1's member *name* (`bost_Open`) — that is what
  the Service Layer sends and filters on.
- **One combined view per list** (`views.ts`): layout + filters in one `ViewState`, Beas'
  own field names. System views are code (`system:<key>`, Standard first unless a feature declares
  `default`); personal/shared ones are `ui_view` rows, the active one per user a `ui_user_state`
  key. A new workspace is **seeded** with shared All / Open / Mine rows on the SAP lists,
  Configurations and Requests (`SEEDED_VIEWS`, `ui-views.ts`, from `afterCreateOrganization`;
  migration 0016 backfilled older ones), and a shared default stands in for Standard (`withSaved`).
  `mine` is a per-caller pseudo-field: a configuration's creator, a request's assignee, and on B1
  lists the user's own sales employee (user menu, `ui_user_state` `b1:salesPerson`), which
  `entities.rows` turns into `SalesPersonCode` (`withMine`). The portal shows no shared views
  (spec §9), so its lists declare the same three in code. Dirty is a canonical-JSON compare — jsonb reorders keys. On first load the URL's filters
  win (`?CardCode=C1,C2`, `?DocDate=a~b`); Go and view switches rewrite it.
- **`ListQuery` is the wire query.** `toQuery` turns a state into it (range → ge/lt-next-day, list
  → `in`, string → `contains`/`eq` for `exact`); `entity-list.ts` compiles it to OData,
  `list-sql.ts` to SQL. `ListReport` does no client-side processing (`manualSortBy`), so both match.
- **Value helps are CFLs** (`cfl/`): `cfl-configs.ts` factories, one `fetchPage` over an
  entity source (`entities.rows`) or a masterdata source (`configs.queryPage`, with an exact
  `match` for probes). The key is `keyField ?? columns[0]`. A failed existence probe counts as
  "exists". Type-ahead is `startswith`, the dialog `contains`.
- **Templates** are props keyed by id (`cellTemplates`, `filterTemplates`, `sectionTemplates`, …);
  section/group templates get the default `content` so they can wrap rather than replace. A template
  is for what a declaration cannot say (the structure tree, the preview, a dynamic grid).
- Deviations from Beas, on purpose: `Editable`/`writable` come from the server; `resolveColumns`
  fills grid columns from metadata; `fixedFilters: FilterCond[]` replaces raw `defaultFilter`
  OData; the value-help dialog persists one layout per user (`cfl:<source>`), not named views;
  document lines are `Grid` in both modes, editable cells as stable per-column templates
  (`EditGrid`; a new Cell component remounts the input under the cursor) with Add line / Delete
  instead of an auto-added draft row; B1 lines are editable on a *new* document only (a record with
  no metadata owns its lines).

One rule worth knowing before editing `compileList`: a **filter** — or a **search field** — naming
a missing field is an error (dropping it would show *more* rows than asked for), a **select** or
**orderby** naming one is silently dropped (a saved view outliving a UDF should still open).

## Conventions

- **`// ponytail:` comments mark deliberate simplifications** and name the ceiling plus the upgrade
  path (`// ponytail: jsonb blob; real tables only if a reader has to filter inside it`). Respect
  them — they are decisions, not oversights. Add one when you take a shortcut with a known limit.
- Comments explain *why*, especially when the obvious approach was tried and failed. Several
  carry verified error strings from a live B1 — do not "clean those up".
- Big configuration objects are one jsonb document loaded and saved whole (`config_model.definition`,
  `ui_view.state`), not modelled tables. A model is stored whole but *sent* as a diff: `models.save`
  takes `diffModel`'s patch (keyed items per key, the other parts whole) and lays it over the stored
  row under a lock, `checkModel` running on the merge; `models.create` is the first save.
- Imports use explicit `.ts` extensions; `verbatimModuleSyntax` is on, so `import type` matters.
- **UI texts are UI5's i18n** (`@confire/ui/i18n.ts`): each SPA's `src/i18n/messagebundle_<locale>.properties`
  behind its `useI18n()` (`getText("KEY", …)`). English is the base every language is laid over, so a
  partial translation reads in English rather than as keys. The language is UI5's: the browser's, or
  `?sap-ui-language=es`. So far only a few shell texts go through it.
- Workspace packages must be listed as **direct** dependencies — Bun's isolated install does not
  resolve transitives here. Adding an import from a new workspace package means editing that
  `package.json` and re-running `bun install`.
- **A schema change ships as a migration.** Dev syncs with `db:push`; then `bun run db:generate` writes
  `packages/db/drizzle/NNNN_*.sql` (committed) and `deploy/update.sh` applies it with `drizzle-kit
  migrate`, which never prompts — `push` asks about renames and data loss, and an unattended deploy
  cannot answer. CI refuses an image whose schema has no migration. `0000_init` is the baseline: a
  database built by `push` (dev's) has no migration journal, so it keeps using `push`. New schema
  files must be re-exported from `packages/db/src/schema/index.ts`.

## Design docs

`docs/superpowers/specs/` and `docs/superpowers/plans/` hold the design record per feature, dated.
`docs/*.md` are the operator/user guides (model builder, durable writes) — update them when you
change the surface they describe.

---

Note: `~/.codex/config.toml` and `~/.gemini/settings.json` exist on this machine. Reply `/import`
to scan and list what is importable (MCP servers, slash commands, subagents, skills, instructions),
then `/import --yes=<digest>` to apply the user-level items.
