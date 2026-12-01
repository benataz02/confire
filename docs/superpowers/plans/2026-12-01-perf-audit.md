# Performance & Memory Audit (Sonnet swarm) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find and land performance and memory improvements across Confire, each one proven by a number that moved against a committed baseline.

**Architecture:** Measure first, then search, then prove. Phase 0 builds one repeatable measurement suite (`bun run perf`) and records a baseline with its noise floor. Phase 1 sends nine Sonnet lane agents, each in its own git worktree, to audit one area and prototype fixes, citing the metric each fix moves. Phase 2 is triage with the user. Phase 3 has the same agents finish the approved fixes. Phase 4 runs serialized A/B timing on a quiet machine, merges the winners into a `perf` branch and writes the before/after report.

**Tech Stack:** Bun 1.4 (servers, scripts, `bun:jsc` heapStats), Postgres 17 (`confire_test`), playwright-core with the cached Chromium (CDP metrics), Vite builds, Go 1.26 `testing.B` (agent).

**Spec:** none. The user's request (2026-12-01): "a swarm of agents (sonnet) to audit the app in search of performance improvements and less memory usage. I want measurable results."

## Global Constraints

- **The user's dev stack runs during all of this** (`bun run dev`: :3000 :3001 :3002 :5173 :5180 :5190 :4321 :4000 :80). Never bind those ports, never start a Vite dev server (a second Vite took the stack down before), stop every process you start **by PID**. Never `pkill -f` or `pgrep -f`: they match the Bash call itself and kill the shell.
- Harness ports: `3200 + 10·lane` for staff and `+1` for portal (Phase 0 and Phase 4 use 3200/3201).
- **DB: `confire_test` only** (the root `bunfig.toml` preload sets it, so run `bun` from the repo root or a worktree root). Write only rows of tenants whose slug starts with `perf-`. Never upsert or wipe singletons (`billing_issuer`, `invoice_chain`). Never connect to the dev DB `confire`.
- **Nothing lands on `main`**: a commit on `main` deploys the demo VM. Work happens on `perf` (harness and integration) and `perf/L<n>` (lanes). Merging `perf` into `main` is the user's call.
- The worktrees branch from `HEAD`, **without the user's uncommitted work** in the main checkout. Baseline and candidates are always measured from worktrees, never from the main checkout.
- **No new dependencies.** playwright-core: `~/.npm/_npx/705bc6b22212b352/node_modules/playwright-core/index.mjs`. Chromium: `~/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome`. Go: through `mise` (not on PATH), 1.26 only.
- **Security fences stay as they are** unless the user approves a finding by name: `orpc/base.ts` (membership join), `tenant.ts`, `sap-access.ts`, `portal/projection.ts`, `portal/doc-fields.ts`, `portal/orpc/docs.ts`, `serve.ts`'s Origin check, Better Auth session semantics (no `cookieCache` without approval), `apps/agent/allow.go`.
- CLAUDE.md invariants hold: the server is the one source of every figure; nothing is snapshotted except `quotedValue`/`quotedCost`; inputs and candidates move in one statement; ETag on every write; no `readAll`; a `sap_cache` entry from another company counts as absent; the single-writer table stays true.
- `// ponytail:` comments are deliberate ceilings. A finding that contradicts one must quote it and show the ceiling has been reached.
- Load the `orpc` skill before touching oRPC code, `tanstack-query` before touching client query config.
- Gates for every change: `bunx tsc -p <project>/tsconfig.json --noEmit` for each touched project, and `bun test <the touched area's test files>` from the worktree root. Failures listed in `.perf/known-failures.txt` (Phase 0) don't count.

## Review Focus

Optimizations break things in predictable ways. Each fix that falls into one of these classes carries the named test (Phase 3, step 2):

1. **A cache keyed too loosely**: a memo without `tenantId` *and* `companyDb` serves one tenant's or one SAP company's data to another. The test: two tenants (two companies) read through the cache and each gets its own value.
2. **A cache that outlives a permission**: memoized session, membership or SAP access keeps working after revocation. The test: remove the member or the SAP right, and the next call is refused.
3. **A merged or batched query that loses a filter**: staff queries must still exclude `EXTERNAL_ROLES`, and portal reads must stay fenced by CardCode. The test: the existing `portal-docs`, `projection`, `sap-access` and `portal-internal` suites pass, plus one assertion on the merged query's output for an external member.
4. **Code splitting that breaks first paint, i18n or UI5 registration**: a lazy chunk loads after the component needs its texts or custom element. The test: the browser lane loads every measured page with zero console errors and finds one known translated label per page.
5. **Less polling that leaves data stale past what users accept**: notifications and open counts stop updating. The test: the finding states the new maximum staleness in seconds, and a browser check shows the count updating within it after a server-side change.

---

## Metrics (the contract every phase uses)

Every metric has a stable id and a kind. **`det`** metrics are deterministic (counts and bytes): any change is real, and they can be measured while other agents load the machine. **`timing`** and **`mem`** metrics are noisy: they count only in Phase 4's serialized A/B runs, and only past the noise rule.

| id pattern | kind | how |
|---|---|---|
| `srv.<proc>.p50_ms`, `.p95_ms`, `.rps` | timing | load driver: 50 warmup, then 500 requests at concurrency 8 (100 for procs over 200 ms) |
| `srv.<proc>.queries` | det | SQL statements per request (wrapper counts through AsyncLocalStorage, header `x-perf-queries`) |
| `srv.<proc>.bytes` | det | response body bytes |
| `srv.staff.boot_ms`, `srv.portal.boot_ms` | timing | spawn until the first 200 response |
| `mem.<staff\|portal>.rss_idle_mb` | mem | RSS 5 s after boot, after `Bun.gc(true)` |
| `mem.<staff\|portal>.rss_peak_mb` | mem | `VmHWM` after every scenario has run |
| `mem.<staff\|portal>.heap_mb` | mem | `heapStats().heapSize` after load, after `Bun.gc(true)` |
| `mem.<staff\|portal>.leak_mb_per_round` | mem | slope of `heap_mb` over 5 rounds of the full scenario mix (should be ~0) |
| `mem.cache_refill.peak_mb`, `.ms` | mem/timing | separate process: price-list `sap_cache` refill of 20,000 mock items |
| `engine.<fixture>.<fn>.us` | timing | µs per op, median of 15 batches of at least 50 ms each, for `check`, `propagate`, `enumerate`, `computeOutputs` |
| `bundle.<app>.entry_js_gz_kb` | det | gzip size of the JS `index.html` loads (entry + modulepreload) |
| `bundle.<app>.total_js_gz_kb`, `.total_css_gz_kb`, `.fonts_kb` | det | everything in `dist` (app, portal, admin, site) |
| `web.<page>.js_heap_mb`, `.dom_nodes` | mem/det | CDP `HeapProfiler.collectGarbage`, then `Performance.getMetrics` |
| `web.<page>.script_ms`, `.task_ms`, `.lcp_ms` | timing | CDP `ScriptDuration`/`TaskDuration` deltas over the load; buffered LCP observer |
| `web.<page>.rpc_calls`, `.transfer_kb` | det | `/rpc/` requests and bytes during load |
| `web.<page>.idle_rpc_per_min` | det | `/rpc/` requests during 30 s idle, ×2 |
| `web.leak.heap_growth_mb` | mem | heap after GC, cycle 10 minus cycle 1, of in-app navigation home → configs → config → home |
| `agent.<bench>.ns_op` / `.B_op`, `.allocs_op` | timing / det | `go test -run '^$' -bench . -benchmem -count 5` |

Pages: staff `home` (`/<slug>/`), `configs` (`/<slug>/configurations`), `config` (one configuration), `model` (one model in the builder); portal `portal.home` (`/<slug>/`), `portal.project` (one project).

**Noise rule.** A timing or mem metric improved if, over 3 interleaved A/B runs, the candidate's median beats the baseline's median by more than `max(5%, 2 × spread)`, where spread = (max − min) / median of the baseline's 3 runs. A metric whose baseline spread is over 15% is marked `unreliable` and can never be the reason to accept a change.

---

## Phase 0: The measurement suite and baseline (one Sonnet agent, reviewed by the controller)

Runs in worktree `.worktrees/perf` on branch `perf`, created from `HEAD`. Add `.worktrees/` to `.git/info/exclude` (local only, no commit).

### Task 0.1: Seed and instrumented server wrapper

**Files:**
- Create: `scripts/perf/seed.ts`, `scripts/perf/serve.ts`, `scripts/perf/models.ts`
- Modify: `.gitignore` (add `.perf/`), root `package.json` (`"perf": "bun scripts/perf/run.ts"`)

**Interfaces:**
- Produces: `seedPerf(): Promise<{ tenantId, slug: "perf-load", staffCookie, portalCookie, configIds: string[], modelIds: string[], projectId }>`, idempotent (a second run reuses the rows and prints the same ids).
- Produces: `scripts/perf/serve.ts <staff|portal> <port>`: imports the default export of `apps/server/src/index.ts` (or `portal/index.ts`), and `Bun.serve({ ...entry, port, fetch })` with `cwd = apps/server` so `spaDist` resolves. `import.meta.main` stays false, so the admin listener never binds. It adds only, in this wrapper:
  - query counting: patch `pool.Client.prototype.query` (the class `@confire/db`'s `pool` uses), count into an `AsyncLocalStorage` store opened per request, and return the count as `x-perf-queries` (re-wrap the Response so its headers are mutable);
  - `GET /__perf/mem` → `Bun.gc(true)`, then `{ rss, heap: heapStats().heapSize, hwm }` (`hwm` from `/proc/self/status` `VmHWM`).
- Produces: `largeModel(): ModelDef` in `models.ts`, a synthetic model whose `enumerate` reaches the 200 cap. It must pass `check.ts`.

Seed volumes, using `apps/server/test/harness.ts` (`makeUser`, `makePortalSeat`, `seedCache`, `TEST_MODEL`) and `mock-agent.ts` (`startMockAgent`, `connectTenant`):
- tenant `perf-load`: 1 admin and 5 staff users, 1 portal company (`C1`) with 3 portal users;
- 3 models: `TEST_MODEL`, the config-engine test `fixture.ts` model, `largeModel()`;
- 2,000 configurations spread across lifecycle steps, 20% of them client requests (`portalCardCode = "C1"`), 3 events each, 500 notifications;
- `sap_cache`: a 20,000-item price list and 2,000 business partners. The mock agent serves the matching Items, BusinessPartners and Quotations.

Server processes run as production does: `NODE_ENV=production`, `--preload ./apps/server/src/instrument.ts` (Sentry is off without `DOMAIN`, so its 10% tracing cost is not measured), no `--hot`. Pin them with `taskset -c 8-11`; pin the driver and the browser with `taskset -c 12-15`.

- [ ] **Step 1:** `bun scripts/perf/seed.ts` twice. Expected: identical ids both times; `select count(*) from configuration where tenant_id = '<id>'` = 2000.
- [ ] **Step 2:** start the mock agent and `serve.ts staff 3200`, then `curl -s -X POST localhost:3200/rpc/me` with the staff cookie and `x-tenant: perf-load`. Expected: 200 with an `x-perf-queries: <n>` header, n > 0. `curl localhost:3200/__perf/mem` returns the three numbers. Stop both by PID.
- [ ] **Step 3:** Commit on `perf`: `perf: seed and instrumented server for the measurement suite`.

### Task 0.2: Server scenarios, memory and refill

**Files:**
- Create: `scripts/perf/run.ts`, `scripts/perf/load.ts`, `scripts/perf/refill.ts`, `scripts/perf/scenarios.json`

**Interfaces:**
- Consumes: `seedPerf`, `serve.ts`.
- Produces: `bun scripts/perf/run.ts [--label <s>] [--only <id-prefix>] [--no-timing] [--port <n>] [--skip server,mem,engine,bundle,web,agent] [--dist-app <path>] [--dist-portal <path>]`. It writes `.perf/results/<label>-<iso>.json`, shaped `{ label, commit, when, machine: { cpus, load1 }, metrics: Record<id, { value, unit, kind: "det"|"timing"|"mem", runs: number[] }> }`, and prints a table. `--no-timing` runs one pass and reports only `det` metrics (Phase 1 uses it).
- `scenarios.json` holds `{ app: "staff"|"portal", proc: string, input: unknown }[]`: `me`, `home.overview`, `home.openCounts`, then the RPC set each page calls on load, as recorded by Task 0.3's `--record`. Scenarios are read-only, except `configs.patch`, which creates and edits its own configuration on every run.

- [ ] **Step 1:** `bun run perf --skip engine,bundle,web,agent --label smoke`. Expected: every scenario has `p50_ms`, `p95_ms`, `rps`, `queries`, `bytes`; the `mem.*` ids are present; `mem.cache_refill.peak_mb` > 0; no non-2xx responses (the driver fails the run on any).
- [ ] **Step 2:** the same with `--no-timing`. Expected: `det` metrics only, equal to step 1's `queries` and `bytes`.
- [ ] **Step 3:** Commit: `perf: server load, memory and cache refill scenarios`.

### Task 0.3: Bundles, browser, engine, agent

**Files:**
- Create: `scripts/perf/bundle.ts`, `scripts/perf/browser.mjs` (Node, for playwright-core), `scripts/perf/engine.ts`, `apps/agent/perf_bench_test.go`

**Interfaces:**
- `bundle.ts <app> <distDir>` → `bundle.*` metrics. Before measuring it builds into a temp `--outDir` with `bunx vite build` (app, portal, admin) and `bun run build:site` (site). That is a build, not a dev server.
- `browser.mjs [--record]`: a fresh context per page with the seeded cookie added for `localhost`. `page.route` serves `http://localhost:5173/**` from `:3200` and `http://localhost:5180/**` from `:3201` (`route.fulfill({ response: await route.fetch({ url: <rewritten> }) })`), so the page's Origin matches the dev `authUrl`/`portalUrl` that `serve.ts` checks, **and the user's Vite never sees a request**. Per page: goto, network idle + 2 s, then the `web.*` metrics. The leak cycle navigates in-app (`history.pushState` + `popstate`, no reloads). `--record` writes each page's RPC procs and inputs into `scenarios.json`. Every page must load with zero console errors (Review Focus 4).
- `engine.ts` → `engine.<fixture>.<fn>.us` for the three models.
- `perf_bench_test.go`: `BenchmarkAllowed` (the allowlist check in `allow.go`) and `BenchmarkB1Request` (the `/b1/request` handler round trip against an `httptest` Service Layer stub). Run with mise's Go 1.26.

- [ ] **Step 1:** `node scripts/perf/browser.mjs --record`, then `git diff scripts/perf/scenarios.json`. Expected: page RPC sets for all six pages.
- [ ] **Step 2:** `bun run perf --label smoke-all`. Expected: every id in the Metrics table is present for every app, page, fixture and benchmark; no console errors.
- [ ] **Step 3:** Commit: `perf: bundle, browser, engine and agent measurements`.

### Task 0.4: Comparison, A/B and the baseline

**Files:**
- Create: `scripts/perf/compare.ts`, `scripts/perf/ab.ts`, `docs/perf/baseline-2026-12-01.json`; `.perf/known-failures.txt` (not committed)

**Interfaces:**
- `compare.ts <a.json> <b.json>` prints a table (metric, a, b, Δ%, verdict `better|worse|noise|unreliable`) with the noise rule, and exits 1 on any `worse`.
- `ab.ts <dirA> <dirB> [--runs 3] [--only <prefix>]` runs `run.ts` alternately A, B, A, B… with `cwd` = each dir, merges each side's runs (medians), then calls `compare`.
- The test: `scripts/perf/compare.test.ts` checks that a 4% gain with a 1% spread is `noise`, a 12% gain with a 2% spread is `better`, any count change in a `det` metric is `better` or `worse`, and a baseline spread over 15% is `unreliable`.

- [ ] **Step 1:** `bun test scripts/perf/compare.test.ts`. Expected: PASS.
- [ ] **Step 2:** `bun test 2>&1 | grep -E "^\(fail\)" > .perf/known-failures.txt` from the worktree root: the failures that exist before any change.
- [ ] **Step 3:** with the machine as quiet as possible (ask the user to pause heavy work), run `bun run perf --label baseline` 3 times and merge the runs into `docs/perf/baseline-2026-12-01.json` (`runs` holds all 3; `value` = median). Expected: the controller reviews the spreads, and every metric over 15% is marked `unreliable` in the file.
- [ ] **Step 4:** Commit: `perf: compare/ab tooling and the 2026-12-01 baseline`.

**Controller gate:** the controller (not Sonnet) reads the baseline: the numbers are plausible (RSS in the hundreds of MB, not KB; query counts > 0), and no scenario served an error page. Only then does Phase 1 start.

---

## Phase 1: The audit swarm (9 Sonnet agents in parallel)

Each lane: `git worktree add .worktrees/L<n> -b perf/L<n> perf`, `bun install` inside it, then one `Agent` call (`model: "sonnet"`, `run_in_background: true`) with the lane brief below. Lanes audit, run `bun run perf --no-timing --port <3200+10n>` for `det` numbers, and may **prototype** a fix in their own worktree to measure its `det` delta. They do not commit and do not touch other worktrees. Only L6, L7 and L8 start Chromium.

| Lane | Area (files to read first) | Metrics it owns | Starting questions |
|---|---|---|---|
| **L1 Request path** | `serve.ts`, `orpc/base.ts`, `tenant.ts`, `auth.ts`, `i18n/`, `sap-access.ts`, `orpc/router.ts` (`me`) | `srv.me.*`, the fixed `queries` cost every proc pays | How many statements before a handler runs (session, membership, access, `sapOptionalOf`, `tenantBeas`, `tenantCurrency`)? Are they repeated across the RPCs of one page load? |
| **L2 SQL & indexes** | `home.ts`, `open-counts.ts`, `list-sql.ts`, `entity-list.ts`, `orpc/routers/configs.ts`, `doc-chain.ts`, `lifecycle-sql.ts`, `notifications.ts`, `packages/db/src/schema/` | `srv.*.queries`, `srv.*.p95_ms` | `EXPLAIN (ANALYZE, BUFFERS)` each page's SQL on `perf-load`: seq scans on tenant tables, missing composite indexes, N+1 loops. An index ships as a migration (`db:generate`). |
| **L3 Live pricing & engine** | `config-view.ts`, `lookups.ts`, `price-list.ts`, `config-patch.ts`, `similarity.ts`, `packages/config-engine/src` | `engine.*`, `srv.<config page set>.*` | What does one configuration view cost, re-priced live? Repeated `propagate`/`enumerate` per request? Hot allocations in the engine? |
| **L4 SAP cache & B1 path** | `sap-cache.ts`, `b1.ts`, `packages/b1/src`, `masterdata-sync.ts`, `entity-read.ts`, `entity-meta.ts` | `mem.cache_refill.*`, `srv.*.bytes` for metadata and entity reads | Does the refill stream, or hold the whole set at once? Parsed-JSON copies? Metadata sent bigger than the client uses? |
| **L5 Server memory & boot** | every module-level `Map`/`Set`/array/timer in `apps/server/src` (14 module-level Maps/Sets today), `assistant/` (threads, route), `notify.ts`, `reports/`, `mcp.ts`, import graph of `index.ts` | `mem.staff.*`, `mem.portal.*`, `srv.*.boot_ms` | Unbounded caches, per-tenant state never evicted, listeners that pile up, whole threads loaded per turn, heavy modules imported eagerly at boot (email rendering, PDF, AI SDK, OpenAPI generator). |
| **L6 Bundles** | `apps/app/vite.config.ts`, `apps/app/src/routes`, `packages/ui/src` (incl. `preloadFonts.ts`), UI5 imports (icon collections, assets, locales), `apps/admin`, `apps/site` | `bundle.*`, `web.*.transfer_kb` | What does the entry pull in that the first page doesn't need? Whole icon sets? Every locale? Fonts preloaded but unused? Duplicate packages in the output? |
| **L7 Staff SPA runtime** | TanStack Query client defaults, the 6 `refetchInterval`/`setInterval` sites, `usePatchQueue`, `AssistantPanel`, list pages, `components/configurator` | `web.home/configs/config/model.*`, `web.leak.*` | Polling while idle? Refetch on focus everywhere? Re-renders on each keystroke? Lists that aren't virtualized? Memory that survives navigation? |
| **L8 Portal** | `apps/server/src/portal/`, `apps/portal/src` | `srv.portal.*`, `mem.portal.*`, `bundle.portal.*`, `web.portal.*` | The same questions as L1, L2, L6 and L7, on the customer side. |
| **L9 Agent** | `apps/agent` (`allow.go`, the session holder, the request forwarder, print) | `agent.*` | Allocations per forwarded request, bodies buffered whole instead of streamed, session pool memory on the Windows box. |

**Lane brief (the prompt; the controller fills `<…>`):**

> You are lane `<Ln name>` of a performance and memory audit of Confire. Work only in `<abs path to .worktrees/Ln>`. Read `CLAUDE.md` and `docs/superpowers/plans/2026-12-01-perf-audit.md` (Global Constraints, Metrics, Review Focus) first; they bind you. Your area: `<files>`. Your metrics: `<ids>`; their baseline is in `docs/perf/baseline-2026-12-01.json`. Measure with `bun run perf --no-timing --port <3200+10n> --only <prefix>`: only `det` numbers are trustworthy now, because other lanes load the machine. You may prototype a fix in this worktree to measure its `det` delta; do not commit. For timing-only ideas, give the reasoning and a micro-benchmark. Stop every process you start by PID.
> Write the findings to `.perf/findings/<Ln>.json` as an array of `{ id: "<Ln>-NN", title, where: "file:line", metric, baseline, after, evidence: "measured"|"reasoned", how, fix, files: string[], size: "S"|"M"|"L", risk, review_focus: number[], touches_fence: boolean, ponytail_conflict: string|null }`, and save each prototype as `.perf/findings/<Ln>-NN.patch` (`git diff`). A finding without a metric id is not a finding. Report the 5 best, ranked by metric gain divided by size, with a one-line verdict on each.

- [ ] **Step 1:** create the 9 worktrees, install in each, dispatch the 9 lanes in one message.
- [ ] **Step 2:** as each lane finishes, check that `.perf/findings/<Ln>.json` parses and that every `measured` `det` claim reproduces: `bun run perf --no-timing --only <metric>` in that worktree with its patch applied.

## Phase 2: Triage (controller and user)

- [ ] **Step 1:** merge all findings into one ranked table: gain on a user-facing metric (page RPC p95, page `script_ms`, `entry_js_gz_kb`, RSS) divided by size. Drop: gains inside noise, duplicates across lanes (keep the better-measured one), `touches_fence` (listed apart for the user), a `ponytail_conflict` that does not show the ceiling reached.
- [ ] **Step 2:** show the user the shortlist (id, metric, baseline → after, size, risk) with an `AskUserQuestion` multi-select. Only approved ids go on to Phase 3.

## Phase 3: Finish the approved fixes (the same lane agents)

Continue each lane with `SendMessage` (it keeps its context). Fixes in a lane stack on `perf/L<n>`, **one commit per finding**.

- [ ] **Step 1:** apply the prototype and re-measure its `det` metric (`--no-timing`): the number matches the finding.
- [ ] **Step 2:** add the Review Focus test for every class in the finding's `review_focus`, plus a test of the new behaviour where the fix adds logic (a cache, a batch, a lazy boundary).
- [ ] **Step 3:** gates: `tsc` for every touched project, `bun test` on the touched area. Expected: no failure outside `.perf/known-failures.txt`. A schema change has its committed migration (`bun run db:generate`); then `bun run db:test`.
- [ ] **Step 4:** commit on `perf/L<n>`: `perf(<area>): <what> (<metric>: <before> → <after>)`.

## Phase 4: Prove, integrate, report (controller, serialized, quiet machine)

- [ ] **Step 1:** for each lane branch: `bun scripts/perf/ab.ts .worktrees/perf .worktrees/L<n> --runs 3`. Keep a commit only if its target metric is `better` and nothing is `worse`. If a lane branch has several commits, bisect them by A/B on their own.
- [ ] **Step 2:** merge the kept commits into `perf` one lane at a time; after each merge, run the full `bun test` from the `perf` worktree root (nothing new past known-failures) and `tsc` for all nine projects.
- [ ] **Step 3:** final: `bun run perf --label final` 3 times, then `compare.ts docs/perf/baseline-2026-12-01.json <final merged>`.
- [ ] **Step 4:** write `docs/perf/2026-12-<dd>-report.md`: the before/after table for every metric with Δ% and verdict; each merged change with its own A/B numbers; the rejected findings and why; the `unreliable` metrics. Commit on `perf`.
- [ ] **Step 5:** tell the user `perf` is ready. Merging into `main` deploys the demo VM; the user's uncommitted work in `tenant.ts`, `mcp.ts` and the auth pages may conflict.

## Cost and shape

1 Sonnet agent for Phase 0, then 9 for Phases 1 and 3 (the same 9, continued), plus about 9 full `bun install`s and three Chromium lanes on a 16-core, 30 GB machine. The controller does triage, Phase 4 and every gate between phases.
