# Licensing: SAP + AI, Configurator and Portal

Date: 2026-12-03 · Status: draft for the founder's approval

## 1. Intent

Confire is sold today as one thing. Some prospects only want the AI on their SAP (the in-app assistant and
MCP: their own Claude or ChatGPT reaching their SAP through Confire) and not the configurator or the
portal. The founder wants to **sell MCP as the easy way in** and expand from there to the configurator
and the portal. The portal will soon stand without the configurator: a catalog of products clients
order without configuring.

So Confire gets **licenses** a Confire operator switches per workspace, priced by the workspace's
**size band**, and a way for a customer who lacks an add-on to see it and ask for a demo, a request
followed until the add-on is on.

## 2. Goals, non-goals, anti-goals

**Goals**
- Four licenses: **SAP + AI** (the base, every paying workspace), **Configurator**, **Portal** and **CRM** (add-ons).
- **Nobody creates a workspace or starts onboarding without a license or demo** (the founder, 2026-12-03). An
  operator first **grants** an email address (band, licenses or demo); only that user can create a
  workspace, and it is born with what the grant says. Everyone else sees "Confire is by invitation: ask for
  a demo". No SAP, no AI, no MCP for free.
- An operator can put a workspace in **demo mode**: every feature on, whatever its license (but the add-ons the
  operator leaves out of the demo), and a Demo tag in the staff app's shell bar. Existing workspaces start in demo mode (the founder, 2026-12-03).
- A workspace without an add-on cannot use it from any door: staff app, portal, in-app assistant, MCP.
- Each workspace has a **band** by staff users; Confire counts and flags a workspace past its band, and
  never blocks anyone for it.
- In-app AI spend has a per-band allowance (a signal) and a hard ceiling (margin protection), replacing
  the one global limit.
- An admin of a workspace without an add-on sees a locked menu entry, a page about it and **Ask for a
  demo**; the request reaches every operator by mail and Confire's CRM, and the customer is told when
  the add-on is on.
- The admin panel shows and edits every workspace's license.

**Non-goals** (not now)
- Prices and amounts on invoices: still typed by hand (admin-panel spec §2). No plan → invoice lines.
- A public price page on the marketing site, or site copy changes.
- A free trial or pilot state: a workspace is licensed from day one (the founder, 2026-12-03).
- Overage billing for AI.
- Per-seat enforcement (blocking invitations past the band).
- A license history table: the row keeps when each add-on started and who changed it last.
- Building the product catalog for the portal (its own spec); this design only must not stand in its way.

**Anti-goals** (a failure even if it works)
- Switching an add-on off deletes or changes data. Off hides and refuses; on again shows everything as it was.
- An add-on reachable through a door the UI forgot (MCP, a direct oRPC call, the portal process).
- Anyone but an operator (`ADMIN_EMAILS`, Google Workspace session, admin panel) changing a license.
  A CRM deal marked Won switches nothing.
- A customer blocked from working because they passed their band.
- The assistant's prompt prefix changing between turns of a thread (`route.ts`, `prefixHash`).

## 3. The packaging (decided in conversation)

| License | What it opens |
|---|---|
| **SAP + AI** (base) | The SAP link (agent, cache), the B1/Beas pages and sales documents, document mail, printing, reports, home, the in-app assistant, MCP. |
| **Configurator** | Models, masterdata, configurations, quoting from a configuration, email/PDF intake into a configuration. |
| **Portal** | The customer portal: sign-in, documents, company page, notifications; portal invitations and settings in the staff app. Later the product catalog. |
| **CRM** | Companies, people, the calling desk, deals and pipelines, AI prospecting (CRM spec 2026-11-23). |
| Configurator **and** Portal | Clients' requests (configurations from the portal) and the portal's configurable catalog. |

> **2026-12-07** (quotations spec `2026-12-06-quotations-design.md` §5.9): the quotation is the one record
> for sales work, and the table now reads: base opens the staff Quotations (list, drafts, item and new-item
> lines, posting, step, timeline), which moved from Configurator; **Configurator** opens models, masterdata
> and configured blocks on a quotation (intake into one included); **Portal** adds the portal's quotations
> (list, drafts, item and new-item lines, answers); Configurator **and** Portal is configured products on
> portal quotations. `requireLicense("requests")` is gone.

- **Bands** (my call; numbers are placeholders the founder can change in one constant): **S** up to 5
  staff users, **M** up to 15, **L** unlimited. Staff = members outside `EXTERNAL_ROLES`, as the admin
  panel already counts them. Portal customers never count.
- Each license has a price per band (amounts are the founder's, outside this design).
- **AI allowance and ceiling per band** (my call; USD, placeholders): ceiling S 25, M 75, L 200; allowance =
  a third of the ceiling. Passing the allowance is shown to the operator, nothing else. The ceiling is the
  existing hard stop (`usage.ts` `overLimit`), now per workspace; an operator can override it per
  workspace. MCP has neither: the user's own AI pays its tokens.

## 4. Approaches

**How the hook starts** — paid license from day one (picked) / free 30-day pilot / free MCP forever. The
founder: no free MCP. So no trial state exists in the product.

**What the price counts** — per staff user / flat per license / size bands (picked). Bands keep adding a
colleague free, which is what MCP needs to spread inside a company, and still grow with the customer.

**What a customer sees of an add-on they lack** — nothing / a locked entry and page for admins (picked) /
hints at the moment of need. The locked page turns the hook into leads without nagging the people doing
the work.

**Where licenses live**
- A. In `organization.metadata` like `sapOptional` (`sap/sap-optional.ts`): no migration, but an
  untyped blob the list page and the MCP route parse, and no "who changed it".
- **B. A `license` table, one row per workspace, one writer module (picked).** Typed, joinable by the MCP
  route and `me` as they join `assistant_settings` (whose switches are columns for that reason),
  attributable. Costs a migration.

## 5. Design

### 5.1 Data

`packages/db/src/schema/license.ts` (re-exported from the schema index), one row per workspace:

| Column | Meaning |
|---|---|
| `tenant_id` | PK, FK `organization.id`, cascade |
| `active_since` | timestamptz; null = not active (deactivated by an operator) |
| `demo_since` | timestamptz; null = off. On = active, with every add-on not in `demo_without`, whatever the other columns say |
| `demo_without` | `text[]`, default `{}`: the add-ons a demo leaves out (`2026-12-11-demo-addons-design.md`) |
| `band` | `s` \| `m` \| `l` |
| `configurator_since` | timestamptz; null = off |
| `portal_since`, `crm_since` | timestamptz; null = off |
| `ai_ceiling_usd` | numeric; null = the band's ceiling |
| `configurator_demo_at`, `portal_demo_at`, `crm_demo_at` | timestamptz; an open demo request; null = none |
| `sales` | Confire's own workspace, where leads land; at most one row (partial unique index) |
| `updated_at`, `updated_by` | the last operator change |

An add-on needs an active workspace: `configurator_since` without `active_since` opens nothing. Every check
reads the **effective** license, one pure function: an add-on is on when licensed (inside an active license)
or in the demo; demo makes the workspace active.
A missing row reads as not active, band S, no add-ons (fail closed). A workspace gets its row when it is
created, from its grant (§5.5).

`license_grant`, one row per grant (same schema file):

| Column | Meaning |
|---|---|
| `id` | uuid PK |
| `email` | lower-cased; one open grant per address (unique where `used_at` is null) |
| `band`, `demo`, `configurator`, `portal`, `crm` | what the workspace is born with (`demo` or a license; a license is always active) |
| `demo_without` | a demo grant's add-ons left out, copied to the workspace's row; default `{}` |
| `created_at`, `created_by` | the operator |
| `used_at`, `tenant_id` | the workspace it created; null = open |
**Reads** go through one function in `@confire/db` (`licenseOf`, beside `sap-access` and `lifecycle`), so
`orpc/base.ts`, `notify.ts`, `mcp.ts` and the portal builders read it without importing `license/`: no new
folder pair in `scripts/architecture.test.ts` (that list may only shrink). **Writes** have one module,
`apps/server/src/license/license.ts` (added to CLAUDE.md's single-writers table), except a workspace's birth
row and its grant's use, which `applyGrant` in `@confire/db/license` writes from the org-creation hook, so
`platform/auth.ts` imports no feature for it. *(My call, from the review.)*

### 5.2 The fence: one check per door

- **Creation.** `beforeCreateOrganization` (`platform/auth.ts`) refuses (`APIError("FORBIDDEN")`,
  `NO_GRANT`) unless the creating user's email has an open grant; it is the one place a workspace is born
  (Better Auth's `create` endpoint and `auth.api.createOrganization` both pass it). Onboarding's company
  step is not shown without a grant: `sap.lobby` answers `canCreate` when the user has no workspace.
- **Active (the base).** A workspace an operator deactivated can sign in and see Settings → Billing (its
  details and invoices); nothing else. Every other staff procedure refuses (`FORBIDDEN`, `NOT_ACTIVE`):
  the check sits in `userProcedure`, with a narrower builder for billing. Pairing (onboarding's too), the
  MCP route (403 `NOT_ACTIVE` before the handshake), `/api/assistant` and the file routes refuse too.
  `me` answers `license.active`; the shell shows a "this workspace is not active, contact Confire" page.

- **Staff oRPC.** `orpc/base.ts` gets `requireLicense("configurator" | "portal" | "crm")`,
  and builders using it. Refusal: `FORBIDDEN` with a `LICENSE_REQUIRED` message naming the add-on (i18n).
  - Configurator: `models`, `masterdata`, `configs`, `timeline`, the assistant's `start`/`extract`
    (intake into a configuration), quoting from a configuration.
  - Portal: `portalInvitations`, `portalCompanies`, `portalSettings`.
  - Both: `requests`.
  - `home.overview` stays base; its configurator figures are hidden or zero without the license.
- **Portal process.** Every tenant-scoped builder in `portal/orpc/base.ts` refuses a workspace without
  Portal, and so does `onboarding.invitee` (`portalBase`, `onboarding.ts` ~96). `me` does not refuse: it
  answers `available: false`, because the SPA sends anyone without a company to onboarding
  (`apps/portal/src/routes/$slug.tsx` ~13); the SPA then shows a plain "this portal is not available" page. `projects` and the portal's
  `models` (configurable catalog) also need Configurator. Portal mail and client notifications are **never
  created** for a workspace without Portal, including those the background document tracking produces
  (`notify.ts` checks the licence). *My call:* switching on again would otherwise flood bells and mailboxes
  with stale events; the configurations and documents they point to are untouched.
- **MCP** (`mcp.ts`). Today one server per tool set, picked by role (`servers.admin` / `servers.staff`);
  the set becomes role × license. Configurator tools: `configs_*`, `timeline_list`, `post_quotation`,
  `model_*`, `masterdata_*`; `requests_rows` needs both. The MCP server instructions (`@tanstack/ai-mcp` 1.0.0's
  `createMCPServer` has no `instructions` option: extend the existing `patches/@tanstack%2Fai-mcp@1.0.0.patch`
  to pass it to `McpServer`) for a workspace without Configurator say, in one line, that configuring needs the Configurator and an admin can ask for
  a demo in Confire. A license change ends open MCP sessions the way a role change does.
- **Doors outside the procedures** *(my call, from the review)*. One shared `assertLicense(tenantId, addon)`
  is called where configurator data is reached without a procedure:
  - the chat tools that call helpers directly: `configs_create` (`startFromThread`), `read_request`,
    `extract_values` (`assistant/tools.ts` ~199–215);
  - `/api/assistant` for a thread tied to a configuration (`route.ts` ~244): it refuses, since the
    configuration's page is locked too; general threads carry on;
  - the configuration file routes on both processes (`files/files.ts` ~141, ~165);
  - reports with `source: "confire"` (`reports/confire.ts`) need Configurator; reports over SAP stay base.
- **In-app assistant.** The procedures and the calls above are the fence (the tools are the procedures). The `configure` and
  `model` skills are not offered without Configurator. The tool and skill set is fixed per license, so
  the prefix is stable within a thread; a tool a thread's history named stays defined (`broughtBy`) and
  refuses.
- **Staff app.** `me` returns `license: { band, configurator, portal, configuratorDemoAt, portalDemoAt }`.
  The shell hides Configurations and Models / Masterdata without Configurator, Requests without both,
  Invitations without Portal, and the search sources follow.
- **Background reads are exempt** (as in SAP access): `doc-chain` keeps following documents of existing
  configurations, so switching on again shows a true lifecycle.

### 5.3 Demo mode

- Set by an operator only (admin panel, License section: a Demo switch with its date, and while on, a checkbox per
  add-on: "In the demo"). It turns on every door in §5.2 but the add-ons it leaves out (`demo_without`); those
  show their locked page, as for any workspace without them. A paid add-on stays on whatever the demo leaves out. Band, staff count and the AI
  ceiling still apply: demo is not free AI. *(My call.)*
- The staff app's shell bar shows a UI5 `Tag` "Demo" (i18n `SHELL_DEMO`; `design="Set2"`,
  `hideStateIcon`) in the ShellBar's `content` slot, for every member. The portal shows no tag: its
  users are the workspace's customers. *(My call.)*
- Turning demo off falls back to the stored license. The admin panel's confirm says what that leaves
  (for a workspace never licensed: "not active: SAP, the assistant and MCP stop").
- No `license.on` notification for demo, and no end date. `ponytail:` demo has no expiry; a date when
  demos start to linger.

### 5.4 Locked pages and demo requests

- An **admin or owner** of a workspace without an add-on sees one locked entry for it in the side
  navigation (Configurator and CRM under Sales, Portal under Portal). Members see nothing.
- It opens `/$slug/addons/configurator` or `/$slug/addons/portal`: what the add-on does in a few lines,
  a screenshot, **Ask for a demo**. After a request: "Demo requested on <date>" instead of the button.
- `license.requestDemo({ addon })` (admin procedure, staff process; refused while an operator is signed in
  as the admin, `session.impersonatedBy`, so operators never make leads for themselves):
  1. Stamps `<addon>_demo_at` (a second click while open does nothing more).
  2. Mails every address in `ADMIN_EMAILS` (`adminEmails()`, `platform/auth.ts`): subject
     `[upsell] Configurator: <workspace> (<person>)`, reply-to the requester; body: workspace, slug,
     band, staff count, licenses, requester, a link to the workspace in the admin panel. Template beside
     the feature. Fire-and-forget like other mail: the stamped row is the record.
  3. Records the lead in the CRM of Confire's sales workspace (the one license row an operator marked
     `sales`, while it has the CRM: `salesTenant`) through `recordDemoRequest` (`crm/crm.ts`):
     company by email domain, person, call task due now, inbound signal "Demo request: Configurator".
     It gains a source/evidence argument so the person reads "Demo request (in app)", not the site form,
     and the email permission is basis `customer` (an existing customer), evidence "in-app demo request
     <date>", never `consent`: a click asking for a demo is not marketing consent. *(My call.)*
     Never decides the answer (like the site form's CRM write).
- From there the founder runs the existing pipeline (demo booked → held → offer → won).

### 5.5 Switching on, and the customer told

**Grants and creation.** An operator grants an email in the admin panel (workspaces list, *Allow a new
workspace*: email, band, demo with its add-ons, or licenses). The grantee gets a mail "You can set up Confire now" with the
sign-in link. They sign up (a verified address, as today), onboarding shows the company step, and
`afterCreateOrganization` writes the workspace's license row from the grant and marks it used. Open grants
are listed with a Revoke action. A user without a grant who reaches onboarding sees "Confire is by
invitation" with a link to the site's demo form, and sign out. *(My call: a grant per email, not per domain.)*

**Deactivation.** An operator can switch Active off (e.g. unpaid): access stops, no data is touched; on
again, its admins get a `license.on` notification "Your workspace is active again".

An operator switches an add-on on in the admin panel: `<addon>_since` = now, `<addon>_demo_at` cleared,
`updated_by` = the operator. A new notification type `license.on` (audience staff, to admins and owners,
through `notifications.ts`) says "Configurator is now on". Off: `<addon>_since` null, nothing else touched.
An add-on ticked into a demo clears its open demo request too (it came on). An operator can also clear an open
demo request (a lost deal), so the customer can ask again.

### 5.6 Admin panel

- **Workspace page**, new **License** section: Demo switch with its date (and the add-ons in the demo), Active switch with its date, band (select), Configurator and Portal switches with their
  since dates, staff users against the band (flagged when over), this month's in-app AI spend against
  allowance and ceiling, the ceiling override, open demo requests with date and a Clear action, last
  changed by and when.
- **Workspaces list**: *Allow a new workspace* (a grant) and the open grants with Revoke; inactive
  workspaces marked, a Demo marker, band, add-ons, an over-band marker, AI spend against the workspace's own
  ceiling (today the global limit).

### 5.7 Existing and new workspaces

- The migration gives every existing workspace a row in **demo mode** (`demo_since` = migration time),
  no stored license, band from its current staff count. Confire's own workspace is among them; an operator then marks it as the sales workspace. Selling one of
  them = set its license, then turn demo off.
- `db:push` (dev) creates the table empty: the same backfill statement is run once against dev, or every
  dev workspace is inactive.
- `seed:dev` and `seed:demo` grant their users (demo) before they create their workspaces.
- A new workspace gets its row from its grant at creation; there is no workspace without a grant.
- The test harness creates workspaces active with every add-on (not demo) unless a test says otherwise.
- `ASSISTANT_MONTHLY_LIMIT_USD` retires; the per-band ceilings replace it (DEPLOY.md updated).

## 6. Constraints

- Operators only change licenses: `operatorProcedure` (`admin/orpc/base.ts`).
- A schema change ships as a committed migration (`db:generate`).
- No feature imports another's router; `license/` may call `crm/crm.ts` and `notifications/`. No new
  folder pair or cross-folder file cycle in `scripts/architecture.test.ts`.
- The assistant prefix must stay stable across turns; threads are append-only.
- `MCP_TOOL_NAMES` and its tests hold the MCP surface exactly; the per-license subsets are tested too.
- Read env with `||`. Texts through the apps' i18n (en, es, eu).
- Tests never send: mail is read from `devOutbox`, CRM rows from the test database.

## 7. Decided after the review

- **No workspace without a grant** (the founder, 2026-12-03): sign-up stays open, but creating a
  workspace and onboarding need an operator's grant (license or demo). Without it, the agent's self-serve
  setup, once rolled out, would give MCP away. This replaces the "waiting for activation" state drafted
  first: a workspace is born licensed or in demo, and is inactive only when an operator deactivates it.

## 8. Left to the builder

- Exact file layout inside `apps/server/src/license/`, the procedure names, the locked pages' copy and
  screenshots (the site's product shots are a source; packages never import an app).
- How the shell and search express "locked" (an icon on the entry is enough).
- Whether `home.overview` hides or zeroes configurator figures.
- The mail template's wording and language (the site form's `demo-mail.tsx` is the model).

## 9. Tests

- Pure: band of a staff count, over-band, ceiling of a row (override vs band), add-on without active opens
  nothing, demo opens every add-on it does not leave out whatever the columns, a paid add-on stays on.
- Demo: a never-licensed workspace in demo passes every gate; `me.license.demo` is true; turning demo off
  makes it inactive; no locked entries for the add-ons in the demo.
- Creation: refused without an open grant; with one, the workspace is born with its license (or demo) and
  the grant is used; a used or revoked grant creates nothing; `lobby.canCreate` follows the grant.
- A deactivated workspace: billing passes; every other staff procedure, pairing, MCP and `/api/assistant`
  refuse with `NOT_ACTIVE`; reactivation notifies its admins.
- `requireLicense` refuses each gated router without its add-on, passes with it; `requests` needs both.
- Each door outside the procedures (§5.2) refuses without Configurator.
- Portal process refuses a workspace without Portal; `projects` refuses without Configurator.
- MCP tool set per role × license; a license change ends the session.
- `requestDemo`: mail to each `ADMIN_EMAILS` address, CRM rows in the sales workspace, second click idempotent,
  members refused.
- Switching on: since stamped, demo cleared, `license.on` notification to admins; off touches no data.
- Migration backfill: existing workspaces fully licensed.
