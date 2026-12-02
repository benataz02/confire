# Repo tidy + feature-first modular monolith — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (or subagent-driven-development). Steps use `- [ ]`.

**Goal:** Delete dead code/deps/clutter, then reorganise every workspace by feature so a folder = a module, with
one-way dependencies checked by a test. No behaviour change.

**Architecture:** Moves keep basenames (except routers: `orpc/routers/x.ts` → `<feature>/router.ts`). One script
(`scripts/move.ts`) does `git mv` + rewrites every import from a mapping table, so each move is one mechanical commit.
Gates after every task: `bunx tsc -p <p>/tsconfig.json --noEmit` for all 9 projects, `bun test` from root, app/portal/admin builds.

**Tech stack:** Bun 1.4.4 workspaces, TS 7, oRPC v2, TanStack Router (file routes stay where they are: paths are URLs).

**Spec / evidence (audit 2026-12-01):** knip 6.49.0 (config in Task 1), jscpd 5.4.3 (0.28% duplication), madge 8.

## Global constraints
- Work on branch `tidy/modular-monolith` (main deploys on commit via `deploy/hooks`); the tree is clean as of 2026-12-02.
- Imports keep explicit `.ts`; no barrel `index.ts` files (Vite guidance; TkDodo).
- A schema change still ships as a migration (the deploy refuses one without it).

## Big-bang mode (allowed)
The repo is in dev mode: no production users, no external API consumers. The incremental path below (one
mechanical commit per task, gates green after each) is the default because it keeps failures bisectable, not
because anything outside the repo depends on it. When it costs more than it saves, go big-bang:
- **One sweep:** concatenate `scripts/moves/*.tsv` into one mapping and run Tasks 6–8 as a single move (and,
  if it is simpler, fold Tasks 3–5 into the same branch without separate commits). Intermediate states need
  not compile; only the branch tip must pass the gates. Still commit the pure move separately from hand fixes
  when you can: a reviewer reads a 600-file rename and a 40-line fix very differently.
- **Logic may change with the move** when the move exposes it: merge near-duplicate modules, rename symbols to
  match their new folder, split or join files, drop dead features. Note each one in the commit body.
- **Names and entry points may change:** `@confire/server` `exports` (`./router`, `./portal-router`,
  `./admin-router`), `apps/server/src/index.ts`, `instrument.ts`, `portal/index.ts` — then update
  `package.json` scripts, Dockerfile, compose, `deploy/` and DEPLOY.md in the same change.
- **Ground rule that stays:** merge to main only with every gate green (it deploys the confire.ai demo VM),
  and `bun test` passes the same count as before (minus tests of deleted code, listed in the commit).

## Review focus
1. String paths the script can't resolve: `import.meta.glob(...)` in each app's `i18n.ts` (including admin's cross-app glob `../../app/src/i18n/parts/assistant.en.properties`, which breaks when Task 7 moves the assistant part), `mock.module(...)` with template strings → grep after each move.
2. `bun test` mocks keyed by path (`mock.module("../src/x.ts")`) must point at the moved file or the mock silently stops applying.
3. Circular imports introduced by moves (runtime ones only; type-only are harmless) → Task 9 test.
4. Docs: CLAUDE.md names files by basename; router/mail-template moves change those names.
5. Memory notes under `~/.claude/projects/.../memory/` that cite paths (e.g. `notifications/api.ts`).

---

### Task 1: Tooling — move script + knip config
**Files:** Create `scripts/move.ts`, `scripts/move.test.ts`, `knip.json`; modify root `package.json` (script `"dead": "bunx knip@6.49.0"`).
- [ ] `knip.json`: copy of the audit config (entries: server `src/index.ts`, `src/portal/index.ts`, `src/instrument.ts`, `test/**/*.test.ts`; apps `src/main.tsx`, `src/routes/**/*.tsx`, `**/*.test.ts`; site `scripts/*.ts`; packages `src/index.ts` + tests; root `scripts/*.ts`; ignore `b1-mcp-server/**`, `.claude/**`, `.agents/**`, `**/routeTree.gen.ts`; `ignoreDependencies`: `@modelcontextprotocol/server` (exact pin of @tanstack/ai-mcp's SDK), `@tanstack/intent`, `@tanstack/router-core` (TanStack Intent skills); `ignoreBinaries`: go, objdump, powershell; `tanstack-router: false`).
- [ ] `scripts/move.ts <mapping.tsv>`: each line `old<TAB>new` (repo-relative; a trailing `/` moves a folder's files). Builds old→new for every file, then for every tracked `.ts/.tsx/.astro` file rewrites string literals that are (a) relative and end in `.ts|.tsx|.css|.properties`, or (b) `@confire/ui/<path>` (→ `packages/ui/src/<path>`): resolve against the importer's OLD path, map, re-relativise from the importer's NEW path. Then `git mv`. Then replaces exact repo-relative path strings (`apps/server/src/x.ts`) in all tracked text files (md, yml, Dockerfile, Caddyfile, comments). Prints unresolved globs.
- [ ] Test `move.test.ts`: temp dir `a/x.ts` importing `"./y.ts"`; mapping `a/y.ts → b/y.ts` → `x.ts` now imports `"../b/y.ts"`; and moving the importer itself re-relativises. Run `bun test scripts/move.test.ts` → PASS.
- [ ] Commit.

### Task 2: Delete clutter (root)
- [ ] `git rm -r b1-mcp-server/` — vendored SAP sample (94 files) already ported into `packages/b1` and `apps/server/src/doc-copy.ts` with MIT notices kept. It tracks `certs/server.key` (a private key): rotate it if it was ever used.
- [ ] `git rm apps/server/.probe.ts` (tracked throwaway probe), `scripts/migrate-views.ts` (one-off, 2026-10-02, tables long dropped), and — if Windows dev is over — `scripts/kill-dev.ps1` + the `kill` script.
- [ ] `rmdir .worktrees`. Leave `backup/` (ignored, customer data) but move it out of the repo dir.
- [ ] Executed plans: keep or `git rm docs/superpowers/plans/*` except this one (history keeps them). Decide once.
- [ ] Commit.

### Task 3: Dead code (verified by knip + grep)
- [ ] Delete file `apps/app/src/uuid.ts`.
- [ ] Delete symbols: `hashToken` (`apps/server/src/crypto.ts`), type `ExprRule` (`apps/app/src/features/model/record.ts`), type `SkillName` (`apps/server/src/assistant/skills.ts`), type `ConfigView` (`config-view.ts`), type `Me` (`apps/admin/src/orpc.ts`), type `HistoryMapping` (`packages/config-engine/src/model.ts`) — grep each first.
- [ ] Delete 17 orphan i18n keys from en/es/eu parts: `MODEL_PARAM_HEAD MODEL_EDIT_PARAM MODEL_OPTIONAL ADMIN_LAST_ERROR CONFIG_INSIGHTS CRM_PIPELINE_SEEDED CRM_RULE_OBJECTED CRM_RULE_EXCLUSION CRM_RULE_CHECKED CRM_RULE_HUMAN CRM_RULE_CONSENT CRM_RULE_NEED_CONSENT CRM_RULE_PERMISSION CRM_RULE_NEED_PERMISSION CRM_RULE_FR ASSISTANT_CARD_HISTORY ASSISTANT_CARD_STATUS`.
- [ ] Un-export ~85 symbols used only in their own file: `bun run dead --fix --fix-type exports,types`; review the diff (keyword removals only).
- [ ] Gates; commit.

### Task 4: Dependencies
- [ ] Remove: `@confire/config-engine` from apps/portal; `@orpc/client` from apps/server; `@confire/b1` from packages/db; `@confire/server`, `@orpc/client` from root devDependencies. Move apps/site's `@sap-theming/theming-base-content`, `@ui5/webcomponents-base`, `@ui5/webcomponents-icons` to devDependencies (prebuild only).
- [ ] Bun catalog (root `"catalog": {…}`, workspaces use `"catalog:"`) for every dep declared in ≥2 workspaces, at today's ranges: better-auth + @better-auth/oauth-provider + @better-auth/mcp `1.7.15`; @orpc/client|server|openapi|tanstack-query `2.0.0-beta.45`; react/react-dom `^19.2.7`; @types/react `^19.2.17`; @types/react-dom `^19.2.3`; @tanstack/react-query `^5.101.0`; @tanstack/react-router `^1.170.46`; @tanstack/router-plugin `^1.168.48`; all `@ui5/webcomponents*` `^2.29.0` (must match `patchedDependencies`); vite `^8.0.16`; @vitejs/plugin-react `^6.0.2`; zod `^4.6.7`; drizzle-orm `^0.45.2`; fast-xml-parser `^5.11.0`; typescript `^7.0.2`; @types/bun `^1.4.0`. The `bunx auth@1.7.15` script stays manual.
- [ ] `bun install`; `git diff bun.lock` shows no version changes. Fix CLAUDE.md: react-email is pinned at **6.11.2** (it says 6.11.3); replace the "bumped together" paragraph with "versions live in the root catalog".
- [ ] Gates; commit.

### Task 5: Small code fixes that untangle modules (before moving)
- [ ] `createProject` + `Customer` move from `orpc/routers/configs.ts` to `config-project.ts` (a domain module `deals.ts` imports them from a router today).
- [ ] `DEFAULT_PAGE`, `QueryPage`, `QueryRunner`, `RowQuery` move from `lookups.ts` to `b1.ts` (SAP layer must not import the configurator).
- [ ] `modelLabels(def)` moves from `config-project.ts` to `packages/config-engine/src/model.ts` (pure) — breaks the runtime cycle lifecycle → notify → config-project → lifecycle.
- [ ] Shared client bootstrap in `packages/ui/src/client.ts`: `createQueryClient()` (QueryCache `connectionErrorBox`, retry `!UNAUTHORIZED && n < 3`) and `rpcLink({ tenantHeaders: boolean })` (the UNAUTHORIZED → `hardRedirect(loginUrl())` interceptor). Used by app/portal/admin `main.tsx`/`orpc.ts` (rule copied 3× today).
- [ ] `useAssistantSettings()` in `AssistantSettings.tsx` (query + save mutation repeated in 3 cards); `conflictOf(e, values)` in `crm.ts` (same catch block in create/update company).
- [ ] Gates; commit each.

### Task 6: Server by feature (`apps/server`)
Mapping (prefix `apps/server/src/`; unlisted files stay):

| new folder | from |
|---|---|
| `platform/` | auth.ts, mail/auth-mail.tsx, serve.ts, tenant.ts, crypto.ts, canon.ts, copy-name.ts, list-sql.ts, i18n/ → platform/i18n/, mail/mailer.ts + mail/layout.tsx → platform/mail/ |
| `access/` | sap-access.ts, staff-invitations.tsx, routers/access.ts → router.ts, routers/invitations.ts → invitations-router.ts |
| `assistant/` (+) | routers/assistant.ts → router.ts, mcp.ts |
| `billing/` (+) | routers/billing.ts → router.ts, mail/invoice-mail.tsx |
| `configurator/` | config-patch, config-project, config-quote, config-timeline, config-view, lookups, price-list, similarity; routers/configs.ts → router.ts; routers/requests.ts → requests-router.ts |
| `crm/` | crm, deals, pipelines, prospect, research, demo-request; mail/demo-mail.tsx; routers/crm.ts → router.ts |
| `documents/` | document-mail.ts, print.ts, mail/document-mail.tsx → letter.tsx, routers/document-mail.ts → router.ts |
| `entities/` | entity-list, entity-meta, entity-profiles, entity-read, entity-write, doc-copy; routers/entities.ts → router.ts; routers/b1.ts → b1-router.ts |
| `files/` | files.ts |
| `home/` | routers/home.ts → router.ts, open-counts.ts |
| `lifecycle/` | lifecycle.ts, lifecycle-sql.ts, doc-chain.ts |
| `masterdata/` | masterdata-sync.ts, routers/masterdata.ts → router.ts |
| `models/` | model-versions.ts, routers/models.ts → router.ts |
| `notifications/` | notifications.ts, notify.ts, routers/notifications.ts → router.ts |
| `portal/` (+) | routers/portal.ts → staff-router.ts, mail/portal-mail.tsx |
| `reports/` (+) | routers/reports.ts → router.ts |
| `sap/` | b1.ts, sap-cache.ts, sap-optional.ts, agent-pairing.ts, cloudflare.ts, seed-agent.ts, routers/sap.ts → router.ts |
| `views/` | ui-views.ts, routers/views.ts → router.ts |

Stay: `index.ts`, `instrument.ts`, `orpc/base.ts` (builders, tenant boundary), `orpc/router.ts` (composition root), `admin/**`, `portal/orpc/**`, `portal/index.ts`.
Tests co-locate (`test/X.test.ts` → `src/<folder>/X.test.ts`); `test/harness.ts`, `mock-agent.ts`, `fixtures/` stay:
admin ← admin-billing, admin-listener, admin-monitor, operator · assistant ← assistant-*, mcp, sheet · platform ← auth-mail, i18n, origin-guard, openapi, list-sql · sap ← b1, beas-runner, company-switch, sap-cache, sap-connect, cloudflare · entities ← aggregate-compile, b1-tools, beas-list, doc-copy, entity-cursor, entity-meta · billing ← billing-profile, billing-tenant, invoices, ticketbai · configurator ← config-patch, config-process, configs-rows, configurator, config-view-notices, price-list, similarity, lookups, merged-quote · crm ← crm, crm-prospect, demo-request, migrate-pipelines · lifecycle ← doc-chain, migrate-lifecycle · documents ← document-mail, print · portal ← doc-fields, onboarding-form, portal*, projection, presence · home ← home, open-counts · masterdata ← masterdata, masterdata-sync · models ← models · reports ← reports, report-* · access ← sap-access, staff-invitations · views ← views.
- [ ] Write `scripts/moves/server.tsv`; `bun scripts/move.ts scripts/moves/server.tsv`; update `apps/server/package.json` exports targets and `knip.json` server test entry (`test/**/*.test.ts` → `src/**/*.test.ts`); gates; `bun test` count equals the pre-move count; commit.

### Task 7: Frontends by feature
`apps/app/src`: `shell/` ← components/AppShell.tsx, NotifyClient.tsx · `features/auth/` ← components/AuthLayout.tsx, SocialButtons.tsx · `features/b1/` (+) ← components/PairingCode.tsx, components/portal/BpPortal.tsx · `features/assistant/` ← assistant/** · `features/configurator/` ← components/configurator/**, components/board/** → board/ · `features/crm/` ← components/crm/** · `features/masterdata/` ← components/masterdata/** · `features/model-builder/` ← components/model-builder/** + features/model/* · `features/reports/` ← reports/** · `features/settings/` ← components/settings/**. i18n parts move beside their feature (assistant, config→configurator, crm, model→model-builder, report→reports, access/billing/email→settings); nav, shell, notifications, admin stay in `i18n/parts/`. `i18n.ts` glob becomes `./**/*.properties` (locale comes from the filename, `localeOf`).
`apps/portal/src`: `shell/` ← components/PortalShell.tsx, AuthChrome.tsx, lib/guards.ts · `features/documents/` ← features/documents*.ts, labels.ts · `features/onboarding/` ← features/onboarding.ts · `features/projects/` ← components/Journey.tsx.
`apps/admin/src`: `shell/` ← components/AdminShell.tsx, Gate.tsx · `features/billing/` ← billing.ts, components/FieldsForm.tsx, PdfPreview.tsx · `features/users/` ← components/UserActions.tsx.
- [ ] One tsv per app; run; fix the `import.meta.glob` strings by hand (app, portal, and both admin globs); `bun --cwd apps/{app,portal,admin} build`; gates; commit per app.

### Task 8: `packages/ui` root (~60 entries → ~16)
`shell/` ← ShellSearch, searchRecent(+test), PageBreadcrumbs, RouterLink, navigation, EntityLink, ImpersonationStrip, Boundaries · `feedback/` ← toast, confirm, PageMessages, mailToast, printErrors(+test), PrintActions · `format/` ← format, money(+test), phone, documentStatus, sortRows · `views/` ← views(+test), useListView, useDetailView, metadata(+test), validation(+test) · `home/` ← greeting, homeLayout, Tile, tile.css · `object-page/` ← formLayout · `timeline/` ← Composer. Root keeps global.css, css.d.ts, host, i18n, appearance, preloadFonts, source, types, files, UsageReport.
- [ ] tsv; run (rewrites `@confire/ui/...` specifiers in all apps); `bun run test:ui`; builds; commit.

### Task 9: Boundaries test (no new dependency)
**Files:** Create `scripts/architecture.test.ts` using `new Bun.Transpiler({ loader: "tsx" }).scanImports()` (runtime imports only).
- [ ] Asserts: (1) `packages/*` never import `apps/*` (type-only `@confire/server` router types are elided, so allowed); (2) nothing imports `apps/*/src/routes/`; (3) `apps/server/src/platform/**` imports no feature folder except `auth.ts` → `views/ui-views.ts`, `crm/pipelines.ts`, `sap/sap-optional.ts` (org-creation hook, listed explicitly); (4) no feature imports another feature's `router.ts`/`*-router.ts`; (5) no runtime import cycle between server feature folders.
- [ ] Run → PASS; break one rule locally → FAIL; commit.

### Task 10: Docs
- [ ] CLAUDE.md: new layout section (server folders, `shell/` + `features/` + `routes/` per frontend, ui groups); router/template names; remove links to deleted specs (`2026-10-07-portal-redesign`, `2026-10-19-path-tenancy-design`, `2026-10-21-agent-autosetup-design`, `docs/sap-b1-durable-writes.md` — restore from git `923464b^` if still wanted); `bun run dead` and the architecture test in Commands.
- [ ] DEPLOY.md and specs: paths already rewritten by the script; spot-check. Update memory notes that cite moved paths.
- [ ] Final gates, merge to main (deploys).
