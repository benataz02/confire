# Licensing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-workspace licenses (SAP + AI base, Configurator, Portal) by size band, operator grants before any
workspace exists, demo mode, a fence on every door, locked add-on pages with demo requests, and the admin
panel to run it.

**Architecture:** One `license` row per workspace and one `license_grant` row per invitation to create one,
in `@confire/db`. Reads go through `licenseOf` / `effectiveLicense` in `@confire/db/license` (pure + one
read), so every door checks the same effective license without importing a feature. Writes live in
`apps/server/src/license/license.ts`, except a workspace's birth row, which `applyGrant` in
`@confire/db/license` writes from the org-creation hook. Staff procedures gate through builders in `orpc/base.ts` (the `crmProcedure`
pattern); doors outside oRPC call `assertLicense` from `platform/license-fence.ts`.

**Tech Stack:** Bun, oRPC v2 (load the `orpc` skill before touching builders), Better Auth 1.7.15
(organization hooks), Drizzle/Postgres, React + UI5 Web Components for React 2.29, TanStack Router/Query.

**Spec:** `docs/superpowers/specs/2026-12-03-licensing-design.md` (read it first; section numbers below are its).

## Global Constraints

- Bands: `s` up to 5 staff, `m` up to 15, `l` unlimited; staff = members outside `EXTERNAL_ROLES` (`portal_owner`, `portal_buyer`, `portal_viewer`).
- AI ceilings (USD/month): `s` 25, `m` 75, `l` 200; allowance = ceiling / 3; `ai_ceiling_usd` overrides per workspace. Placeholders in one constant (`BANDS`).
- Effective license: demo → active + configurator + portal; otherwise an add-on counts only with `active_since` set. A missing row = not active, band `s`, no add-ons.
- Refusals: `ORPCError("FORBIDDEN", { message: t("LICENSE_<NEED>"), data: { license: need } })`, need ∈ `active | configurator | portal | requests`. No new error codes (no `errorStatus` change).
- Only operators change licenses or grants (`operatorProcedure`). A CRM deal never does.
- Switching anything off deletes nothing.
- Import rules (`scripts/architecture.test.ts`): no new folder pair, no change to the platform edge list. So the org hooks in `platform/auth.ts` reach grants only through `@confire/db/license` (`hasOpenGrant`, `applyGrant`), never `license/`; `orpc/base.ts` never imports `license/`.
- Imports use explicit `.ts`; `import type` for types; env read with `||`; server texts in `platform/i18n/{en,es,eu}.ts`, app texts in `.properties` (en, es, eu).
- Schema change ships as committed migration `packages/db/drizzle/0037_license.sql`; re-export from `packages/db/src/schema/index.ts`.
- Tests: `bun test` from the root; mail read from `devOutbox`; await `notificationsSettled()` after notifying.
- **Uncommitted edits by the founder** sit in `apps/app/src/shell/AppShell.tsx`, `apps/server/src/assistant/extract.ts`, `skills.ts`, `chat-eval.ts`, `assistant-extract.test.ts`, nav `.properties`, `packages/ui/src/global.css`. Never commit them: stage only your hunks (`git add -p`), never `git add -A`, never revert them.
- Gates per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for every project touched; `bun run dead` exits 0.

## Review Focus

1. A license changes while a user has the app open (`me` is cached forever): the next gated call shows a message naming the add-on, not a crash. → Task 2 asserts the message text.
2. Demo turned off on a backfilled workspace that was never licensed: it becomes inactive, and the operator was told before confirming. → Task 6 test; Task 8 confirm copy.
3. A grant typed as `Ana@Firma.ES`, the user signed up as `ana@firma.es`: the grant matches. → Task 6 test.
4. A customer with seats at two suppliers, one without Portal: only the licensed portal counts as a place. → Task 4 test.
5. Two clicks on *Ask for a demo* at once: one stamp, one mail per operator, one CRM task. → Task 9 test.

---

### Task 0: Baseline

- [ ] **Step 1:** `docker compose up -d db` is the founder's (see memory: Docker socket denied); if Postgres is down, ask them.
- [ ] **Step 2:** Run `bun run db:test && bun test 2>&1 | tail -40` and save the failing test names to `/tmp/licensing-baseline.txt`. Known: several server tests already fail on `main`. Every later "suite passes" means "no failure beyond this list".

### Task 1: Data — schema, rules, migration, harness

**Files:**
- Create: `packages/db/src/schema/license.ts`, `packages/db/src/license.ts`, `packages/db/src/license.test.ts`
- Modify: `packages/db/src/schema/index.ts`, `packages/db/package.json` (export `"./license": "./src/license.ts"`), `apps/server/test/harness.ts`
- Create (generated, then edited): `packages/db/drizzle/0037_license.sql` and its snapshot/journal

**Interfaces — Produces:**
```ts
// @confire/db (schema)
export const license: PgTable; // tenant_id PK→organization.id cascade, active_since, demo_since, band text not null default 's',
  // configurator_since, portal_since, ai_ceiling_usd numeric, configurator_demo_at, portal_demo_at, updated_at not null default now(), updated_by
export const licenseGrant: PgTable; // id uuid PK default random, email text not null, band, demo bool, configurator bool, portal bool,
  // created_at, created_by not null, used_at, tenant_id; unique index on email where used_at is null
// @confire/db/license
export type Addon = "configurator" | "portal";
export type Band = "s" | "m" | "l";
export type LicenseNeed = Addon | "requests" | "active";
export const BANDS: Record<Band, { maxStaff: number; ceilingUsd: number }>;
export type LicenseRow = typeof license.$inferSelect;
export type Effective = { active: boolean; demo: boolean; configurator: boolean; portal: boolean; band: Band };
export function effectiveLicense(row: LicenseRow | null | undefined): Effective;
export function allows(e: Effective, need: LicenseNeed): boolean; // requests = configurator && portal
export function bandFor(staff: number): Band;
export function overBand(band: Band, staff: number): boolean;
export function ceilingUsd(row: Pick<LicenseRow, "band" | "aiCeilingUsd"> | null | undefined): number;
export const allowanceUsd: (ceiling: number) => number;
export async function licenseOf(tenantId: string): Promise<{ row: LicenseRow | null; effective: Effective }>;
// apps/server/test/harness.ts
export async function makeTenant(lic?: Partial<typeof license.$inferInsert> | null): Promise<{ tenantId: string; slug: string }>;
  // default: active + both add-ons since now, band "l"; null = no license row
export async function setTestLicense(tenantId: string, values: Partial<typeof license.$inferInsert>): Promise<void>; // upsert
export async function makeGrant(email: string, values?: Partial<typeof licenseGrant.$inferInsert>): Promise<string>; // id; default demo
```

- [ ] **Step 1: Write the failing pure tests** in `packages/db/src/license.test.ts`:
```ts
test("a missing row is inactive, band s, no add-ons", () =>
  expect(effectiveLicense(null)).toEqual({ active: false, demo: false, configurator: false, portal: false, band: "s" }));
test("an add-on without active opens nothing", () =>
  expect(effectiveLicense(row({ configuratorSince: now })).configurator).toBe(false));
test("demo opens everything whatever the columns", () =>
  expect(effectiveLicense(row({ demoSince: now }))).toMatchObject({ active: true, demo: true, configurator: true, portal: true }));
test("requests need both add-ons", () => {
  expect(allows(effectiveLicense(row({ activeSince: now, configuratorSince: now })), "requests")).toBe(false);
  expect(allows(effectiveLicense(row({ activeSince: now, configuratorSince: now, portalSince: now })), "requests")).toBe(true);
});
test("bands", () => { expect([bandFor(5), bandFor(6), bandFor(15), bandFor(16)]).toEqual(["s", "m", "m", "l"]); expect(overBand("s", 6)).toBe(true); expect(overBand("l", 999)).toBe(false); });
test("ceiling: override, else the band's", () => {
  expect(ceilingUsd({ band: "m", aiCeilingUsd: null })).toBe(75);
  expect(ceilingUsd({ band: "m", aiCeilingUsd: "120" })).toBe(120);
  expect(ceilingUsd(null)).toBe(25);
  expect(allowanceUsd(75)).toBe(25);
});
```
(`row(p)` = a full `LicenseRow` with every timestamp null, band `s`, spread with `p`.)
- [ ] **Step 2:** `bun test packages/db/src/license.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Write the schema file and `license.ts` with the signatures above; `licenseOf` is one PK select.
- [ ] **Step 4:** `bun test packages/db/src/license.test.ts` → PASS.
- [ ] **Step 5:** `bun run db:generate --name license`, then append to `0037_license.sql` (after a `--> statement-breakpoint`) the backfill — every existing workspace in demo, banded by staff:
```sql
INSERT INTO "license" ("tenant_id", "band", "demo_since", "updated_at")
SELECT o."id", CASE WHEN c.n <= 5 THEN 's' WHEN c.n <= 15 THEN 'm' ELSE 'l' END, now(), now()
FROM "organization" o
CROSS JOIN LATERAL (SELECT count(*) AS n FROM "member" m
  WHERE m."organization_id" = o."id" AND m."role" NOT IN ('portal_owner','portal_buyer','portal_viewer')) c
ON CONFLICT DO NOTHING;
```
- [ ] **Step 6:** Harness: `makeTenant` inserts the default row; add `setTestLicense`, `makeGrant`. Run `bun run db:test`.
- [ ] **Step 7:** `bunx tsc -p packages/db/tsconfig.json --noEmit` → clean.
- [ ] **Step 8: Commit** (with the spec and this plan):
```bash
git add packages/db docs/superpowers/specs/2026-12-03-licensing-design.md docs/superpowers/plans/2026-12-03-licensing.md apps/server/test/harness.ts
git commit -m "feat(license): license and grant tables, effective-license rules, demo backfill"
```
- [ ] **Step 9:** Dev database: `db:push` creates the tables empty and every dev workspace would be inactive. **Ask the founder** before running the Step 5 `INSERT` against dev (they work in dev concurrently; it only adds rows).

### Task 2: The staff fence — builders, routers, `me`

**Files:**
- Create: `apps/server/src/platform/license-fence.ts`, `apps/server/src/license/license-fence.test.ts`
- Modify: `apps/server/src/orpc/base.ts`, `apps/server/src/orpc/router.ts` (`me`), `apps/server/src/models/router.ts`, `masterdata/router.ts`, `configurator/router.ts`, `configurator/requests-router.ts`, `portal/staff-router.ts`, `billing/router.ts`, `platform/i18n/{en,es,eu}.ts`, `CLAUDE.md` (builders line)

**Interfaces:**
- Consumes: Task 1 `effectiveLicense`, `allows`, `licenseOf`, `license` table.
- Produces:
```ts
// platform/license-fence.ts (imports only @confire/db and platform/i18n)
export function licenseError(need: LicenseNeed): ORPCError<"FORBIDDEN", { license: LicenseNeed }>;
export async function assertLicense(tenantId: string, need: LicenseNeed): Promise<Effective>; // throws licenseError
// orpc/base.ts
membershipOf(...) // now also returns licenseRow: LicenseRow | null (left join on license)
export const pendingProcedure;        // today's userProcedure body + context.license: Effective; no active check
export const pendingAdminProcedure;   // pendingProcedure + requireAdmin
export const userProcedure;           // pendingProcedure + requireActive (refuses with licenseError("active"))
export const adminProcedure;          // unchanged shape: userProcedure + requireAdmin
export const requireLicense: (need: Addon | "requests") => middleware over context.license;
export const configuratorProcedure, configuratorAdminProcedure, portalStaffProcedure, portalStaffAdminProcedure, requestsProcedure;
// me (orpc/router.ts) adds:
license: Effective & { configuratorDemoAt: string | null; portalDemoAt: string | null }
```
- Server texts (en; es/eu translated): `LICENSE_ACTIVE` "This workspace is not active. Contact Confire.", `LICENSE_CONFIGURATOR` "This workspace does not have the Configurator. An admin can ask for a demo in Confire.", `LICENSE_PORTAL` "This workspace does not have the Portal. An admin can ask for a demo in Confire.", `LICENSE_REQUESTS` "Clients' requests need the Configurator and the Portal."

- [ ] **Step 1: Write the failing tests** in `license/license-fence.test.ts` (style: `crm/crm.test.ts`):
```ts
test("without Configurator: its routers refuse, naming it; SAP-side and home pass", async () => {
  const { tenantId, slug } = await makeTenant({ configuratorSince: null });
  const a = await makeUser("admin", tenantId);
  await expect(call(router.configs.rows, Q, as(a, slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "configurator" }, message: en.LICENSE_CONFIGURATOR });
  await expect(call(router.models.rows, Q, as(a, slug))).rejects.toMatchObject({ data: { license: "configurator" } });
  await expect(call(router.masterdata.rows, Q, as(a, slug))).rejects.toMatchObject({ data: { license: "configurator" } });
  expect(await call(router.home.overview, undefined, as(a, slug))).toBeDefined();
});
test("requests need both add-ons", …);            // configurator only → requests.rows refuses { license: "requests" }
test("portal staff routers need Portal", …);       // portalInvitations.rows refuses { license: "portal" }
test("an inactive workspace: NOT_ACTIVE everywhere but billing; me says so", …);
  // makeTenant({ activeSince: null }): configs.rows → data.license "active"; billing.profile resolves; me.license.active === false
test("demo opens every router whatever the columns", …); // makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, demoSince: new Date() })
```
- [ ] **Step 2:** `bun test apps/server/src/license/license-fence.test.ts` → FAIL.
- [ ] **Step 3:** Implement `license-fence.ts` and the builders. `membershipOf` left-joins `license` so the license costs no extra query. Swap builders: `configs`/`models`/`timeline` procedures → `configuratorProcedure`, their admin ones → `configuratorAdminProcedure`; `masterdata` → `configuratorAdminProcedure`; `requestsRouter` → `requestsProcedure`; `portalInvitations`/`portalCompanies`/`portalSettings` → portal builders; `billing.profile`/`saveProfile`/`invoices` → `pendingAdminProcedure`.
- [ ] **Step 4:** `bun test apps/server/src/license/license-fence.test.ts` → PASS.
- [ ] **Step 5:** `bun test apps/server` → no failure beyond the baseline. Tests that create a workspace through `auth.api.createOrganization` (`sap/sap-connect.test.ts`, `portal/portal-internal.test.ts`) get a license with `setTestLicense`.
- [ ] **Step 6:** `bunx tsc -p apps/server/tsconfig.json --noEmit`, `bun test scripts/architecture.test.ts` → clean.
- [ ] **Step 7: Commit** `feat(license): staff procedures gated by the effective license`.

### Task 3: Doors outside the procedures

**Files:**
- Modify: `apps/server/src/assistant/router.ts` (`startFromThread`), `assistant/intake.ts` (`readRequest`), `assistant/extract.ts` (`extractInto`, founder's WIP: `git add -p`), `assistant/route.ts`, `files/files.ts`, `reports/run.ts` (the `confire` source at ~313), `sap/router.ts` (`onboardingPairingCode`, `onboardingAgentStatus`)
- Test: `apps/server/src/license/license-doors.test.ts`

**Interfaces:** Consumes `assertLicense(tenantId, need)` (Task 2).

- [ ] **Step 1: Write the failing tests:**
  - `startFromThread`, `readRequest`, `extractInto` reject `{ data: { license: "configurator" } }` in a workspace without it, before any model call (no `ai_usage` row written).
  - `POST /files/:tenant/:configId` and `GET /files/:tenant/:id` answer 403 without Configurator (`filesRoutes` app, `app.request`).
  - A report whose dataset reads `source: "confire"` refuses without Configurator; an SAP-only report runs.
  - `/api/assistant` on a thread with `configId` answers 403 with the `LICENSE_CONFIGURATOR` text; on an inactive workspace, any thread answers 403 `LICENSE_ACTIVE`.
  - `sap.onboardingPairingCode` refuses `{ license: "active" }` for an inactive workspace.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** One `await assertLicense(...)` at the top of each function/route above (`/api/assistant`: active for every thread, configurator for a configuration thread, before the lease is taken).
- [ ] **Step 4:** Run → PASS; `bun test apps/server` → baseline only; tsc server clean.
- [ ] **Step 5: Commit** `feat(license): fence the assistant, file and report doors`.

### Task 4: The portal process

**Files:**
- Modify: `apps/server/src/portal/orpc/base.ts`, `portal/orpc/router.ts` (`me`), `portal/orpc/onboarding.ts` (`invitee`), `portal/orpc/projects.ts`, `portal/orpc/timeline.ts`, `portal/members.ts` (`portalSeats`), `notifications/notify.ts`, `apps/portal/src/routes/$slug.tsx`, portal i18n parts
- Create: `apps/portal/src/routes/$slug_.unavailable.tsx`, `apps/server/src/portal/portal-license.test.ts`

**Interfaces — Produces:**
```ts
// portal/orpc/base.ts
portalSessionProcedure // also refuses licenseError("portal") when the supplier lacks Portal
export const requirePortalConfigurator; // middleware: licenseError("configurator") when the supplier lacks it
// portal me adds: available: boolean   (effective portal of the supplier)
```

- [ ] **Step 1: Write the failing tests:**
  - A seat at a supplier without Portal: `docs`/`company`/`home` refuse `{ license: "portal" }`; `me` resolves with `available: false`; `onboarding.invitee` refuses.
  - Portal on, Configurator off: `projects.*`, `models.*`, portal `timeline.*` refuse `{ license: "configurator" }`; `docs.*` pass.
  - `portalSeats(userId)` with seats at two suppliers, one without Portal → only the licensed one (Review Focus 4).
  - A configuration event at a supplier without Portal creates no client notification and no client mail (`await notificationsSettled()`; `devOutbox` unchanged for the client address); staff still notified.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `requirePortalConfigurator` is appended to every procedure in `projectsRouter`, `modelsRouter` and the portal `timelineRouter`. In `notify.ts`, client recipients are dropped when `(await licenseOf(tenantId)).effective.portal` is false. Portal SPA: `$slug.tsx` redirects to `/$slug/unavailable` when `!me.available` (before the onboarding redirect); the page says "This portal is not available." (`PORTAL_UNAVAILABLE`, en/es/eu) with sign out.
- [ ] **Step 4:** Run → PASS; `bun test apps/server` baseline only; tsc server + `apps/portal`; `bun --cwd apps/portal build`.
- [ ] **Step 5: Commit** `feat(license): the portal needs the Portal license`.

### Task 5: MCP and the chat's skills

**Files:**
- Modify: `apps/server/src/assistant/mcp.ts`, `assistant/tools.ts` (export the subsets), `assistant/skills.ts` (founder's WIP: `git add -p`), `assistant/route.ts`, `patches/@tanstack%2Fai-mcp@1.0.0.patch`, `assistant/mcp.test.ts`, `assistant/assistant-tools.test.ts` if it pins the skill list

**Interfaces — Produces:**
```ts
// tools.ts
export const CONFIGURATOR_TOOLS: ReadonlySet<McpToolName>; // configs_*, timeline_list, post_quotation, model_*, masterdata_*, model_guide
export function mcpToolNames(role: "admin" | "staff", lic: Effective): McpToolName[]; // requests_rows needs allows(lic, "requests")
// skills.ts
export function skillsFor(configurator: boolean): { middleware: ChatMiddleware; fingerprint: string }; // drops "configure" and "model" when false
```
- MCP instructions line when Configurator is off: "This workspace does not have the Configurator: configuring products and quoting from a configuration are not available. An admin can ask for a demo in Confire."

- [ ] **Step 1: Write the failing tests** (`mcp.test.ts`):
```ts
expect(mcpToolNames("staff", full)).toEqual(MCP_TOOL_NAMES.filter((n) => !ADMIN_ONLY.has(n)));
expect(mcpToolNames("admin", baseOnly)).toEqual(["home_overview", "entities_rows", "b1_find", "b1_schema", "beas_schema", "b1_read", "beas_read", "b1_write", "b1_copy"]);
expect(mcpToolNames("admin", configuratorOnly)).not.toContain("requests_rows");
```
  plus: an inactive workspace's token is refused before the handshake (`refuse(403, "NOT_ACTIVE", t("LICENSE_ACTIVE"))`); `initialize` for a base-only workspace returns the instructions line; `skillsFor(false)` lists only `report`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** `servers` becomes a memoized `serverFor(role, lic)` keyed `role:configurator:portal` (a license change lands the client on another server, which tells it the session is gone, as a role change does). Patch: `bun patch @tanstack/ai-mcp`, in `dist/esm/server/create-server.js` pass `instructions: input.options.instructions` into the `McpServer` options (line ~219), `bun patch --commit`. `route.ts` takes `skillsFor(effective.configurator)` and puts its `fingerprint` in `prefixHash` instead of `SKILLS_FINGERPRINT`.
- [ ] **Step 4:** Run → PASS; assistant suite baseline only; tsc server.
- [ ] **Step 5: Commit** `feat(license): MCP tool sets and chat skills follow the license`.

### Task 6: The writer, grants and creation

**Files:**
- Create: `apps/server/src/license/license.ts`, `license/license-mail.tsx`, `license/license.test.ts`, `license/license-grants.test.ts`
- Modify: `packages/db/src/license.ts` (`hasOpenGrant`, `applyGrant`), `apps/server/src/platform/auth.ts` (org hooks), `sap/router.ts` (`lobby`), `notifications/notifications.ts` (type), `apps/app/src/routes/onboarding.tsx`, `apps/app/src/routes/login.tsx`, app i18n (notifications part + onboarding texts), `scripts/seed-dev.ts`, `scripts/seed-demo.ts`, `CLAUDE.md` (single writers: `license`, `license_grant` → `license/license.ts`; the birth row and a grant's use → `applyGrant`, `@confire/db/license`)

**Interfaces — Produces:**
```ts
// license/license.ts — the writer of `license` and `license_grant` (but for applyGrant below)
export type LicensePatch = { band?: Band; active?: boolean; demo?: boolean; configurator?: boolean; portal?: boolean;
  aiCeilingUsd?: number | null; clearDemoRequest?: Addon };
export async function setLicense(tenantId: string, patch: LicensePatch, by: string): Promise<LicenseRow>;
  // upsert; on → since = now() if null; off → null; an add-on switched on clears its demo_at;
  // notifies admins/owners (license.on) when active or an add-on goes off→on; demo never notifies
export async function createGrant(input: { email: string; band: Band; demo: boolean; configurator: boolean; portal: boolean }, by: string): Promise<{ id: string }>;
  // lower-cases, refuses CONFLICT when an open grant exists, mails the grantee "You can set up Confire now" + authUrl/login
export async function revokeGrant(id: string): Promise<void>; // deletes an open grant only
export async function openGrants(): Promise<(typeof licenseGrant.$inferSelect)[]>;
// @confire/db/license — what the org hooks in platform/auth.ts call
export async function hasOpenGrant(email: string): Promise<boolean>;
export async function applyGrant(tenantId: string, email: string): Promise<void>;
  // update … set used_at, tenant_id where lower(email) = $1 and used_at is null returning; inserts the license row from it
// notifications.ts: { id: "license.on", audience: "staff", group: "workspace" }, params { license: "active" | Addon }
// lobby: workspace null → canCreate: boolean
```
- Server text `NO_GRANT`: "Confire is by invitation: ask for a demo at confire.ai."

- [ ] **Step 1: Write the failing tests** (`license-grants.test.ts`, `license.test.ts`):
  - `auth.api.createOrganization` without a grant → rejects (`NO_GRANT`); no organization row.
  - `makeGrant("Ana@Firma.ES", { demo: false, configurator: true, band: "m" })`, user `ana@firma.es` creates → license row active + configurator, band `m`; grant `used_at` set, `tenant_id` the new org (Review Focus 3).
  - A used grant, and a revoked one, let nobody create.
  - `lobby.canCreate`: false without a grant, true with one.
  - `setLicense`: configurator on stamps `configurator_since`, clears `configurator_demo_at`, delivers `license.on` to admins and owners only; off nulls it and touches no configuration row; `{ demo: false }` on a backfilled demo row leaves `effectiveLicense(...).active === false` (Review Focus 2); demo on sends nothing.
  - `createGrant` mails the grantee (`devOutbox`), refuses a second open grant for the same address.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `beforeCreateOrganization` keeps `assertSlug` and adds `if (!(await hasOpenGrant(user.email))) throw new APIError("FORBIDDEN", { message: t("NO_GRANT") })`; `afterCreateOrganization` calls `applyGrant(organization.id, user.email)` first. Onboarding UI: `resume: "company"` with `!canCreate` renders an invitation-only card (`ONBOARDING_INVITE_ONLY_TITLE` "Confire is by invitation", `ONBOARDING_INVITE_ONLY_BODY` "Ask for a demo and we will set up your workspace.", a link to the site's demo form, Sign out). Seeds call `makeGrant`-equivalent inserts (`licenseGrant`, `demo: true`) for their users before `createOrganization`.
- [ ] **Step 4:** Run → PASS; `bun test apps/server` baseline only; `bun test scripts/architecture.test.ts`; tsc server + app; `bun --cwd apps/app build`.
- [ ] **Step 5: Commit** `feat(license): grants before creation, the license writer, license.on`.

### Task 7: AI ceiling per band

**Files:** Modify `apps/server/src/assistant/usage.ts`, `admin/monitor.ts`, `assistant/assistant-usage.test.ts`, `admin/admin-monitor.test.ts`, `DEPLOY.md` (drop `ASSISTANT_MONTHLY_LIMIT_USD`; `ADMIN_EMAILS` also receives demo requests)

**Interfaces — Produces:** `export async function limitOf(tenantId: string): Promise<number>` (= `ceilingUsd(row)`) replacing `MONTHLY_LIMIT_USD`; `usageReport(...).limit` is the workspace's; `listWorkspaces()` returns rows with `ceiling`, `allowance`, `band`, `staff`, `overBand`, `demo`, `active`, `configurator`, `portal` and no global `limit`.

- [ ] **Step 1: Failing tests:** spend at a band `s` workspace's 25 USD refuses `ASSISTANT_LIMIT`; the same spend at band `m` passes; an override of 10 refuses at 10; `listWorkspaces` row carries `ceiling: 75, allowance: 25` for band `m` and `overBand: true` for 6 staff at `s`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (`overLimit` and `budget` read `limitOf`). **Step 4:** Run → PASS; tsc server.
- [ ] **Step 5: Commit** `feat(license): the AI ceiling follows the band`.

### Task 8: Admin panel

**Files:**
- Modify: `apps/server/src/admin/orpc/router.ts`, `admin/monitor.ts` (`workspaceDetail` license block), `apps/admin/src/routes/workspaces.$id.tsx`, `apps/admin/src/routes/index.tsx`
- Test: `apps/server/src/admin/admin-license.test.ts`

**Interfaces — Produces:**
```ts
adminRouter.licenses.set: operatorProcedure.input(z.object({ id: z.string(), band: z.enum(["s","m","l"]).optional(), active: z.boolean().optional(),
  demo: z.boolean().optional(), configurator: z.boolean().optional(), portal: z.boolean().optional(),
  aiCeilingUsd: z.number().positive().max(100_000).nullable().optional(), clearDemoRequest: z.enum(["configurator","portal"]).optional() }))
  // → setLicense(id, patch, context.user.id)
adminRouter.grants.list / create (z.object({ email: z.email(), band, demo, configurator, portal })) / revoke (IdZ)
workspaceDetail(...).license: { row: LicenseRow | null; effective: Effective; staff: number; overBand: boolean;
  ai: { cost: number; allowance: number; ceiling: number }; updatedBy: { name: string } | null }
```

- [ ] **Step 1: Failing tests:** a non-operator (and an impersonating session) is refused on `licenses.set` and `grants.*`; `licenses.set` round-trips into `workspaces.get`; `grants.create` then `grants.list` shows it open; `revoke` removes it.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement the procedures.
- [ ] **Step 4:** SPA, workspace page: a **License** `ObjectPageSection` after *Workspace*, built like `SapOptional` (Switch + Label + muted Text): Demo switch (turning it off opens a confirm whose text states the fallback, e.g. "Demo off: this workspace has no license and becomes inactive."), Active switch, Band `Select`, Configurator and Portal switches with since dates, staff vs band (`ObjectStatus state="Critical"` when over), AI spend vs allowance and ceiling with a ceiling `StepInput` (empty = band's), open demo requests with date and Clear, "Last changed by … on …". Workspaces list: Band, Add-ons, Demo, Inactive and over-band markers, AI against the row's ceiling; an *Allow a new workspace* dialog (email, band, Demo or licenses) and an open-grants table with Revoke.
- [ ] **Step 5:** Run tests → PASS; tsc server + `apps/admin`; `bun --cwd apps/admin build`.
- [ ] **Step 6: Commit** `feat(admin): licenses and grants in the admin panel`.

### Task 9: Demo requests

**Files:**
- Create: `apps/server/src/license/router.ts`, `license/license-demo.test.ts`
- Modify: `license/license.ts` (`requestDemo`), `license/license-mail.tsx` (`UpsellRequestMail`), `crm/crm.ts` (`recordDemoRequest` origin), `orpc/router.ts` (`license: licenseRouter`)

**Interfaces — Produces:**
```ts
export const licenseRouter = { requestDemo: adminProcedure.input(z.object({ addon: z.enum(["configurator", "portal"]) })) };
  // → { demoAt: string }; refused FORBIDDEN (DEMO_REQUEST_IMPERSONATING) when the session row of context.sessionId has impersonatedBy
export async function requestDemo(tenantId: string, addon: Addon, by: { userId: string; name: string; email: string }): Promise<{ demoAt: Date; first: boolean }>;
  // update license set <addon>_demo_at = now() where tenant_id = $1 and <addon>_demo_at is null returning — only the first caller mails and records
recordDemoRequest(tenantId, input, now, origin?: { addon: Addon })
  // origin: howWeKnow "Demo request (in app)", ref "in-app:<addon>", permission basis "customer", evidence "in-app demo request <iso>", signal "Demo request: Configurator|Portal"
```
- Mail: one per `adminEmails()` address; subject `[upsell] Configurator: <workspace> (<person>)` (`Portal` likewise); `replyTo` the requester; body workspace, slug, band, staff count, licenses, requester, `${adminUrl}/workspaces/<id>`.

- [ ] **Step 1: Failing tests:** a request mails each `ADMIN_EMAILS` address with that subject and reply-to; CRM rows in `SALES_WORKSPACE` (person basis `customer`, a call task due now); a second request returns the same `demoAt` and sends nothing; two concurrent requests → one mail per operator and one task (Review Focus 5); a member is refused; an impersonating operator is refused; `me.license.configuratorDemoAt` is set.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (mail with `sendMailInBackground`; CRM write wrapped like `recordLead`, never deciding the answer). **Step 4:** Run → PASS; `bun test apps/server` baseline only; tsc server.
- [ ] **Step 5: Commit** `feat(license): ask for a demo of a missing add-on`.

### Task 10: Staff app

**Files:**
- Create: `apps/app/src/routes/$slug/addons.$addon.tsx`, `apps/app/src/features/license/AddonPage.tsx`, `apps/app/src/features/license/license.{en,es,eu}.properties`, `apps/app/public/addons/{configurator,portal}.webp` (from the site's product shots)
- Modify: `apps/app/src/shell/AppShell.tsx` (founder's WIP: `git add -p`), `apps/app/src/routes/$slug.tsx` (inactive guard), `apps/app/src/routes/$slug/index.tsx` (home count prefetch map ~48–53), app notifications i18n part (`NOTIF_LICENSE_ON`)

**Interfaces:** Consumes `me.license` (Task 2), `orpc.license.requestDemo` (Task 9).

- [ ] **Step 1:** Load the `@tanstack/react-router` Intent skill and check the UI5 `ShellBar` / `Tag` APIs with the ui5-wcr MCP before editing.
- [ ] **Step 2:** Shell: Configurations, Models, Masterdata hidden without Configurator; Requests without `requests`; Invitations without Portal; the search sources follow. Admins/owners get one locked entry per missing add-on (icon `locked`; Configurator under Sales → `/addons/configurator`, Portal under Portal → `/addons/portal`); none in demo. Demo tag: `content={license.demo ? <Tag design="Set2" hideStateIcon>{t("SHELL_DEMO")}</Tag> : undefined}` on `ShellBar`.
- [ ] **Step 3:** `$slug.tsx` guard: `!me.license.active` → a full-page "This workspace is not active. Contact Confire." (`LICENSE_INACTIVE`) with Settings → Billing reachable for admins and Sign out. Home skips prefetching gated paths.
- [ ] **Step 4:** Add-on page: title, three lines of what it does, the screenshot, **Ask for a demo** (calls `requestDemo`, then shows "Demo requested on <date>" from `me.license.<addon>DemoAt`); a member or a licensed workspace reaching the URL is sent home.
- [ ] **Step 5:** `bunx tsc -p apps/app/tsconfig.json --noEmit`, `bun --cwd apps/app build` → clean. Probe with the headless browser (memory: headless-browser-probe) on a base-only workspace: locked entries for an admin, none for a member, the add-on page, the request stamp; and on a demo workspace: the Demo tag, no locked entries. Stop any server you start.
- [ ] **Step 6: Commit** `feat(app): locked add-ons, demo tag, inactive page`.

### Task 11: Whole-branch gates

- [ ] `bun run db:test && bun test` → no failure beyond `/tmp/licensing-baseline.txt`.
- [ ] tsc for `packages/db`, `packages/ui`, `apps/server`, `apps/app`, `apps/portal`, `apps/admin` → clean.
- [ ] `bun run dead` → exit 0 (`MONTHLY_LIMIT_USD` and `SKILLS_FINGERPRINT` gone if unused).
- [ ] `git status` shows only the founder's own uncommitted files.
