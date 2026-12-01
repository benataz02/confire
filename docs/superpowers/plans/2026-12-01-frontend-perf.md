# Staff SPA (UI5) Performance & Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the staff app (`apps/app` + the `@confire/ui` shells) load less, hold less memory and re-render less, with every change proven by a number that moved against the committed 2026-12-01 baseline.

**Architecture:** The audit is done (five lanes, 2026-12-01; findings in the appendix). Task 0 commits the measurement harness that recorded the baseline and adds the metrics the later tasks need. Then come five phases, ordered by measured gain per effort: first load (bundle), the navigation leak, overlays mounted while closed, grid/table churn, and refetch-on-focus. Each task names its metric, its baseline and its target, and ends with a probe A/B.

**Tech Stack:** React 19.2, UI5 Web Components for React 2.29, TanStack Router (autoCodeSplitting) + Query 5, oRPC v2, Vite 8 (Rolldown), Bun; playwright-core + cached Chromium for the probe.

**Spec:** none. The user's request (2026-12-01): "audit the app in search of performance improvements and less memory usage of the frontend UI5 components (app). I want measurable results." This plan narrows lanes L6/L7 of `2026-12-01-perf-audit.md` to the staff SPA and replaces them; the server, portal and agent lanes of that plan are untouched.

## Global Constraints

- Work on branch `perf` in `.worktrees/perf` (never `main`: a commit on `main` deploys the demo VM). The user's uncommitted work in the main checkout is not here.
- The user's dev stack runs throughout (:3000 :3001 :3002 :5173 :5180 :5190 :4321 :4000 :80). Never bind those ports. Never start a Vite dev server (`vite build` into a `/tmp` outDir is fine). Stop what you start by PID; never `pkill -f`/`pgrep -f`.
- The probe server uses **`confire_test` only** (serve.ts refuses anything else) on :3200, tenant `t20fce1e1`. Never write rows outside that tenant.
- No new dependencies. Measure **production builds only**: dev React 19.2 adds a per-render props-diff track that inflates timings ~10×.
- `// ponytail:` comments are ceilings. A task that crosses one (Task 6: `main.tsx:4` AllIcons) quotes it and cites the number that reached it.
- Gates for every task: `bunx tsc -p apps/app/tsconfig.json --noEmit`, plus `packages/ui`, `packages/config-engine` or `packages/b1` when touched; `bun run test:ui` when `packages/ui` is touched; `bun test packages/config-engine` when it is touched. Run them from the worktree root.
- Load `tanstack-query` before Tasks 16–17 and `orpc` before touching oRPC client code.

## Metrics and the noise rule

Baseline: `docs/perf/frontend/web-baseline-2026-12-01.json` (3 runs, perf `7b1de3e`, prod build). Bundle baseline: `bundle.app.entry_js_gz_kb` = **943.2**.

| kind | ids | rule |
|---|---|---|
| det | `bundle.*`, `web.<page>.requests`, `.js_transfer_kb`, `.dom_nodes`, `.ui5_elements`, `.shadow_roots`, `.js_event_listeners`, `.rpc_calls`, Task 0's `.commits` / `.ui5_mounted` / `.refocus_rpc` | any change is real; one run suffices |
| mem | `web.<page>.js_heap_mb`, `web.leak.*` | baseline spread 0.00–0.06; better if it beats the median by more than max(5%, 2 × spread) over 3 runs |
| timing | `.script_ms`, `.task_ms`, `.lcp_ms`, `.<action>_ms` | same rule; spread over 15% = `unreliable`, never the reason to accept. Most `lcp_ms` and `long_task*` values are unreliable today |

Pages: `home`, `configs`, `config`, `model`, `b1list`, `settings`, `crm` (+ `board` from Task 0).

| baseline (median) | home | configs | config | model | b1list | settings | crm |
|---|---|---|---|---|---|---|---|
| requests | 189 | 195 | 198 | 194 | 195 | 187 | 183 |
| js_transfer_kb (uncompressed) | 4875 | 4918 | 5609 | 5026 | 4911 | 4927 | 4906 |
| js_heap_mb | 14.2 | 18.0 | 17.9 | 16.0 | 18.3 | 15.7 | 13.1 |
| dom_nodes (incl. shadow) | 1851 | 3419 | 2812 | 2614 | 3445 | 2184 | 1615 |
| ui5_elements | 232 | 413 | 379 | 373 | 366 | 283 | 192 |
| rpc_calls on load | 11 | 8 | 9 | 11 | 9 | 8 | 6 |

Leak (10 in-app cycles home → configs → config → model → b1list → home): `web.leak.heap_growth_mb` **4.13** (spread 0.01); DOM counter nodes 5856 → 7310; JS listeners 4284 → 5336; visible DOM unchanged (1888).

## Review Focus

1. **A lazy chunk lands after a component needs its texts, icon or custom element** (Tasks 1–6): keys flash, icons render blank, an element stays undefined. Test (Task 0's probe checks, run after every Phase 1 task): zero console errors, zero UI5 "not configured"/"falling back" warnings, no request to `cdn.jsdelivr.net` other than fonts, one known translated label per page in `en` and `es`, and every rendered `ui5-icon` has a non-empty `svg path`.
2. **An overlay mounted only while open loses focus return or `aria-expanded`** (Tasks 8–10): keyboard users land on `<body>` after Escape. Test: the probe opens each changed overlay by keyboard, presses Escape, and asserts `document.activeElement` is the opener again.
3. **A memo or ref with stale deps shows stale data** (Tasks 11–15): grid columns after a view change, a row selection after a page append, the dirty flag after a save. Test: in the probe, change the view's columns and assert the header texts; select a row, scroll to load the next page, assert the selection holds; in `useObjectRecord`, a saved record reports `dirty === false`.
4. **Fewer refetches hide another user's change past what is acceptable** (Tasks 16–17): each `staleTime` states its maximum staleness in seconds in a comment; the probe updates a row server-side, waits that long plus a refocus, and asserts the page shows the change.
5. **A cached `Intl` formatter keyed too loosely** (Task 12) prints one locale's or currency's format in another. Test: `money(1234.5, "EUR")` under `es` then `en` returns two different strings; `"EUR"` and `"USD"` give different strings; an invalid code still falls back without throwing.

---

## Task 0: Commit the harness, add the missing metrics

**Files:**
- Already in the worktree, uncommitted: `scripts/perf/web/serve.ts`, `scripts/perf/web/probe.mjs`, `scripts/perf/web/bundle.config.ts`, `scripts/perf/web/bundle.ts`, `docs/perf/frontend/` (baselines and `patches/`).
- Modify: `scripts/perf/web/probe.mjs`, `scripts/perf/web/serve.ts`, `.gitignore` (add `.perf/`)
- Create: `scripts/perf/web/compare.ts`, `scripts/perf/web/compare.test.ts`

**Interfaces:**
- Produces: `node scripts/perf/web/probe.mjs --dist <dir> --label <s> [--runs N] [--pages a,b] [--no-idle] [--no-leak] --out <json>`, writing `{ label, commit, dist, when, metrics: Record<id, { value, unit, runs, spread }>, notes }`.
- Produces: `bun scripts/perf/web/compare.ts <base.json> <cand.json> [--only <prefix>]`, which prints `metric | base | cand | Δ% | better|worse|noise|unreliable` and exits 1 on any `worse` det or mem metric.
- Produces: `bun scripts/perf/web/bundle.ts <dist> <stats.json> [--max-entry-kb N]`, which exits 1 when `entry_js_gz_kb` > N.

- [ ] **Step 1:** Move the probe's state out of `/tmp`: `serve.ts` writes and `probe.mjs` reads `.perf/seed.json` (repo-relative); results default to `.perf/results/<label>.json`.
- [ ] **Step 2:** Add to `probe.mjs`, keeping every existing metric id:
  - page `board`: the configurations list in board view;
  - `web.<page>.commits`: React commits during load and during each interaction. `addInitScript` defines `window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject() { return 1 }, onCommitFiberRoot() { window.__commits++ }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} }` before load.
  - `web.<page>.<action>_ui5_mounted`: UI5 elements added during an interaction (a MutationObserver over the document and every open shadow root, counting added `UI5-*` elements);
  - `web.model.expr_type_ms` + `_commits`: type 5 characters into a Rules-grid expression field;
  - `web.config.priceanalysis_commits`: commits after one input change on a configuration that has candidates;
  - `web.<page>.refocus_rpc`: override `document.visibilityState` to `hidden`, dispatch `visibilitychange`, restore `visible`, dispatch again, then count `/rpc/` requests for 3 s;
  - Review Focus checks 1–2 as `notes.<page>.problems`; the run exits 1 if any page has one.
- [ ] **Step 3:** Write `compare.test.ts`: a det change of 1 is `better`/`worse`; a mem gain of 4% with a 1% spread is `noise`; a 12% gain with a 2% spread is `better`; a baseline spread of 0.2 is `unreliable`. Run `bun test scripts/perf/web/compare.test.ts` and expect FAIL, implement `compare.ts`, then expect PASS.
- [ ] **Step 4:** Re-record the baseline with the new metrics. Start the server as `NODE_ENV=production taskset -c 8-11 bun --env-file=/home/benataz02/dev/confire/.env scripts/perf/web/serve.ts &` (NODE_ENV must be on the command line, not set inside the script), then `taskset -c 12-15 node scripts/perf/web/probe.mjs --dist /tmp/perf-web/dist-base --label base --out docs/perf/frontend/web-baseline-2026-12-01.json` (3 runs, about 25 min). Expected: every old id keeps its value within the noise rule, the new ids are present, and there are no problems. Stop the server by PID.
- [ ] **Step 5:** `bun scripts/perf/web/bundle.ts <dist-base> <stats> --max-entry-kb 950` exits 0; with `--max-entry-kb 900` it exits 1.
- [ ] **Step 6:** Commit: `perf(web): browser probe, bundle stats and the 2026-12-01 staff SPA baseline`.

**A/B recipe used by every later task (referred to as "probe A/B"):** build the candidate with `cd apps/app && STATS_OUT=/tmp/perf-web/stats-<t>.json bunx vite build --config ../../scripts/perf/web/bundle.config.ts --outDir /tmp/perf-web/dist-<t> --emptyOutDir`. Run the probe with `--dist /tmp/perf-web/dist-<t> --label <t> --pages <task pages>` (`--runs 1 --no-idle --no-leak` when the task's metrics are all det; 3 runs for mem/timing). Then `compare.ts` against the baseline. Paste the compare table into the commit body.

## Phase 1: First load (patches exist and were measured; apply, gate, commit)

Prototypes: `docs/perf/frontend/patches/`. Measured, all of them combined (`A1-all`, one probe run, zero console errors): `entry_js_gz_kb` 943 → **449**; home `js_transfer_kb` 4875 → **2972**, `requests` 189 → **167**, `js_heap_mb` 14.2 → **11.0**; every page's heap −1 to −2.5 MB; crm `task_ms` 516 → 367.

### Task 1: Route files stop leaking whole pages into the entry (A1-01)

**Files:** `apps/app/src/routes/$slug/crm/pipelines/$id.tsx:28` (the type `Loaded` shadows the function `Loaded`; TanStack's splitter counts the type as a use and keeps the page in the entry), `crm/desk.tsx`, `crm/review.tsx`, `crm/companies/$id.tsx`, `crm/deals/$id.tsx` (bare `import "…/NoTasks.js"` and `crm.css` side-effect imports), `apps/app/src/components/crm/shared.tsx`.

- [ ] **Step 1:** `git apply docs/perf/frontend/patches/A1-01.patch`.
- [ ] **Step 2:** Bundle gate: `entry_js_gz_kb` = 548.4 (±1). From here on, the A/B recipe passes `--max-entry-kb` = this task's result + 10, so a future route-file leak fails loudly.
- [ ] **Step 3:** Probe A/B on `crm`, `home`: no problems; crm pages render the illustration (NoTasks) and the crm styles (one probe screenshot of `/crm/desk` before and after, compared by eye).
- [ ] **Step 4:** Gates, then commit: `perf(app): keep crm pages out of the entry chunk (entry 943 → 548 KB gz)`.

### Task 2: The assistant loads on first open, not with every page (A1-03, A4-09)

**Files:** `apps/app/src/assistant/AssistantProvider.tsx:2,45`; `refusalText` moves out of `ChatView.tsx` into `apps/app/src/assistant/refusal.ts`, so `ReportPage` stops pulling ChatView in.

- [ ] **Step 1:** Apply `A1-03.patch`, then move `refusalText` and update its importers (`grep -rn refusalText apps/app/src`).
- [ ] **Step 2:** Probe A/B on `home`, `config`: `js_transfer_kb` drops by ≥ 300 KB uncompressed on each; opening the assistant (existing toggle `ui5-toggle-button[icon=da]`) shows the panel with no console error.
- [ ] **Step 3:** Gates, commit: `perf(app): load the assistant panel on first open`.

### Task 3: Error-page illustrations load on demand (A1-04)

**Files:** `packages/ui/src/Boundaries.tsx:5-7`.

- [ ] **Step 1:** Apply `A1-04.patch` (`registerIllustrationLoader` + dynamic import per illustration).
- [ ] **Step 2:** Bundle gate: the entry shrinks (measured alone against the baseline: 943.2 → 884.6). Probe: open `/<slug>/no-such-page` → `RouteNotFound` renders its picture (a `ui5-illustrated-message` with a non-empty `svg`).
- [ ] **Step 3:** Gates, `bun run test:ui`, commit.

### Task 4: zod and fast-xml-parser leave the first page (A1-02, A1-02b)

**Files:** `packages/b1/package.json`, `packages/b1/src/metadata.ts:67`, `packages/config-engine/package.json`, `packages/config-engine/src/{columns,model,canonical,model-patch}.ts`.

- [ ] **Step 1:** Apply `A1-02.patch` and `A1-02b.patch` (`"sideEffects": false`, the parser marked `/* @__PURE__ */`, zod-free helpers split out).
- [ ] **Step 2:** `bun test packages/config-engine` (243 pass) and the b1 tests; `tsc` for config-engine, b1, app, **and apps/server and apps/portal** (both import these packages).
- [ ] **Step 3:** Bundle gate: zod is absent from the entry's package list (`bundle.ts` output). Commit.

### Task 5: UI5 assets register before the components that need them; texts load in parallel (A1-05, A1-06, A5-01)

**Files:** `apps/app/vite.config.ts` (Rolldown `codeSplitting.groups` `ui5-assets`), `apps/app/src/i18n.ts:9`, `apps/app/src/main.tsx`, `packages/ui/src/i18n.ts:33-41`, test `packages/ui/src/i18n.test.ts`.

Today, every baseline run fetched CLDR `en.json` from `cdn.jsdelivr.net`, and UI5 warned "Message bundle assets are not configured". A Spanish user's first render waits on 26 `.properties` files fetched one after another (`merged()` awaits each file; `es` awaits all of `en` first).

- [ ] **Step 1:** Write the failing test in `i18n.test.ts`, `messageLoaders starts every file of a locale and of English before any resolves`: the loaders are deferreds that record their start; call `loaders.es()`; assert all 4 starts (2 `en`, 2 `es`) happened before you resolve any; the result still lays `es` over `en` in path order (a key in both files takes the later path's value).
- [ ] **Step 2:** `bun run test:ui` → FAIL. Implement it: `Promise.all` inside `merged`, `Object.assign` in path order, and `en` and the locale fetched together. → PASS.
- [ ] **Step 3:** Apply `A1-05.patch` and `A1-06.patch` (`main.tsx` awaits `Promise.all([textsLoaded(), applyStoredTheme()])`).
- [ ] **Step 4:** Probe A/B on all pages in `en`, and on `home` with `localStorage.language = "es"`: no jsDelivr request except fonts, zero UI5 fallback warnings, one known `es` label rendered. Commit.
- `apps/portal/src/i18n.ts:9` has the same top-level await. It is out of scope here; note it in the report.

### Task 6: The shell's icons ship with the shell; AllIcons stays as the fallback (A1-07)

**Files:** `apps/app/src/main.tsx:4` (its `// ponytail:` ceiling: "switch to per-icon imports if bundle size bites": it bites, since the whole v5 set, **106.7 KB gz**, is the largest request on every first load), create `apps/app/src/shellIcons.ts`.

- [ ] **Step 1:** Apply `A1-07.patch` (35 icons drawn by home). Rewrite the ponytail comment: AllIcons stays as the loader for any icon not imported, so a missing one is downloaded late but never left blank.
- [ ] **Step 2:** Probe A/B on `home`: the SAP-icons chunk is not requested; Review Focus 1's icon check passes on every page. Commit.

**Phase 1 gate (whole branch vs baseline):** `entry_js_gz_kb` ≤ 460; home `requests` ≤ 170, `js_transfer_kb` ≤ 3000, `js_heap_mb` ≤ 11.5; every page `js_heap_mb` lower than baseline (mem rule, 3 runs); no problems.

## Phase 2: The navigation leak

### Task 7: Find and fix what survives in-app navigation

Measured: each cycle leaks about 160 DOM nodes and 117 listeners (CDP DOMCounters), plus +4.13 MB heap over 9 cycles, while the visible DOM is unchanged. The audit lanes found no missing cleanup in our code (A4, A5), so the retainer is unknown. Use `superpowers:systematic-debugging`.

**Files:** to be found; candidates to rule in or out first: route loaders keeping whole payloads for `head` (A5-07: `routes/$slug/configurations/$id.tsx:12`, `$id_.configuration.tsx:10-14`, `models/$id.tsx:9`, `reports/$id.tsx:9`), UI5 static registries (ResizeHandler, i18n/theme listeners), and portal-ed popovers.

- [ ] **Step 1:** Add `--heap-snapshots` to the probe: snapshot after GC at cycles 2 and 10 (`HeapProfiler.takeHeapSnapshot`), and write both to `.perf/`. Diff them with a short script over the snapshot JSON: the count of `Detached *` nodes per constructor, and the top retainer path of the largest group.
- [ ] **Step 2:** Fix the retainer at its root (one commit per cause). Return `{ name }`/`{ title }` from the A5-07 loaders whatever the snapshot shows (cheap; the `$id_.configuration` redirect check stays).
- [ ] **Step 3:** Probe A/B (`--pages home --runs 3`, leak on). Target: `heap_growth_mb` ≤ 1.0; DOM counter growth (c10 − c1) ≤ 200; listener growth ≤ 150. Commit with the snapshot-diff summary in the body.

## Phase 3: Overlays mounted while closed

Pattern for every task here: render the overlay only while it is open, as `ViewMenu`/`MoveMenu` already do (`{open && <X open …/>}`), and keep `opener` + focus return (Review Focus 2).

### Task 8: App shell (A4-05)

**Files:** `apps/app/src/components/AppShell.tsx:234` (memo `accessibilityAttributes`; a new object each render re-runs ui5-shellbar's overflow layout), `:240` (`UserMenu`, 21 items, always mounted), `:287` (`NotificationsPopover`: after the first open its 50 rows stay mounted and re-render with Shell).

- [ ] **Step 1:** Make the three changes. Probe A/B on all pages: `ui5_elements` and `dom_nodes` drop on **every** page (expected about −20 to −80 UI5 elements on each; record the real figure); `home.open_notifications_*` still works; `commits` during navigation does not rise. Commit.

### Task 9: Record and configuration pages (A4-01, A3-12, A4-12)

**Files:** `packages/ui/src/PageMessages.tsx:130` (a closed ResponsivePopover + MessageView on every ObjectPage, reconciled on every keystroke; drop the `navigateBack` workaround once it mounts fresh), `packages/ui/src/PrintActions.tsx:76` (a closed Dialog per timeline document), `apps/app/src/components/configurator/ConfigProcessPage.tsx:467,481`.

- [ ] **Step 1:** Make the changes. Probe A/B on `config`, `model`, `b1list`: `ui5_elements` drops; `model.expr_type_commits` unchanged or lower. Commit.

### Task 10: Model builder and assistant (A4-02, A4-07, A4-10, A4-03, A4-04)

**Files:** `apps/app/src/components/model-builder/ExprGuide.tsx:38` + `ExprInput.tsx:187` (a closed Popover with 2 Lists and 18 items **inside every expression field**, about 1,200 UI5 elements on a Rules grid; suggestion items only while focused), `apps/app/src/assistant/Steps.tsx:92-96` (tool cards render only while their `<details>` is open), `ChatDrawer.tsx:111,149` (rows only while open), `ChatView.tsx:128` (`memo(AnswerText)`: every render re-parses every answer's markdown), `AssistantProvider.tsx:40` + `ConfigProcessPage.tsx:151` (`dirty` held in a ref behind `dirty(): boolean`, since its only reader is the send in `ChatView.tsx:234`).

- [ ] **Step 1:** ExprGuide/ExprInput. Probe A/B on `model`: `ui5_elements` 373 → expected < 250 on a Rules page (put the probe's `model` URL on the Rules tab if it is not there); `expr_type_commits` unchanged. Commit.
- [ ] **Step 2:** The assistant changes. Probe: open the assistant on `config` with a seeded 30-answer thread (insert `assistantThread` rows in the probe tenant), type 5 characters in the composer; `commits` per keystroke and `ui5_elements` drop. Commit.

## Phase 4: Grid and table churn

### Task 11: Grid keeps react-table's row model across parent renders (A3-01, A3-02)

**Files:** `packages/ui/src/list-report/Grid.tsx:322` (`keyOf` is a dependency of the `reactTableOptions` memo; every caller passes an inline arrow, so each parent render rebuilds every loaded row), `:233,241,276` (the `cellTemplates`/`state.columns` identities remount every visible cell). Callers: unchanged.

- [ ] **Step 1:** Read `keyOf` and `cellTemplates` through refs (`getRowId: (r) => keyOf.current(r)`, memo deps `[!!keyOf]`); key `visible` on `state.columns.join()` and the renderers on the template names, the way `ConfigTable` already does.
- [ ] **Step 2:** Probe A/B on `configs`, `b1list`: `scroll_bottom_ui5_mounted` and `search_apply_ui5_mounted` drop to about the count of new rows only; `commits` unchanged or lower; Review Focus 3's column-change and selection checks pass. Commit.

### Task 12: One cached formatter per locale and options (A3-03)

**Files:** `packages/ui/src/money.ts:21`, `packages/ui/src/format.ts:59`, `apps/app/src/components/configurator/runView.ts:10`; test `packages/ui/src/money.test.ts`.

- [ ] **Step 1:** Add Review Focus 5's assertions to `money.test.ts` plus `numberFormat(locale, opts) returns the same instance for equal arguments`. FAIL.
- [ ] **Step 2:** Implement `numberFormat(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat` in `money.ts` (a `Map` keyed `locale + JSON.stringify(opts)`), and use it at the three hot call sites. `money()` keeps its try/catch fallback. PASS (`bun run test:ui`).
- [ ] **Step 3:** Probe A/B on `board`: `script_ms` (timing rule). Commit.

### Task 13: Board cards cost less (A3-04)

**Files:** `apps/app/src/components/board/Board.tsx:139-160`, `apps/app/src/components/crm/DealBoard.tsx:108-124`. The board draws up to 500 unvirtualized cards × about 5.6 UI5 elements. The 500-card `// ponytail:` ceiling stays; this task does not page.

- [ ] **Step 1:** In each card, replace the three `Text` with `<span>` + a CSS class (the same truncation via `text-overflow`); add `content-visibility: auto` with a `contain-intrinsic-size` on the card; make the card a `memo` component that receives its own `pending` boolean.
- [ ] **Step 2:** Probe A/B on `board`: `ui5_elements` falls by about 3 per card (about −1,500 at 500 cards); `dom_nodes` and `js_heap_mb` drop; a move still shows its pending state. Commit.

### Task 14: Configurator page (A3-05/A4-08, A3-06, A3-08)

**Files:** `apps/app/src/components/configurator/PriceAnalysis.tsx:120,154,165,184,221,241` (memo `state` on `[sig, batches.length]`, `all`/`rows` on `[candidates, filters, state.sortBy]`, and `dataset`/`measures`/`chartConfig`; `memo` the component; a stable `proc.pick`), `packages/ui/src/configurator/ConfigTable.tsx:191` + `model-builder/TablePage.tsx` OptionsCell (only the selected `Option` until first focus; TablePage's lazy ComboBoxItems are the precedent, which cut 530 of 920 ms), `packages/ui/src/cfl/CflField.tsx:261` (`showSuggestions={focused}`).

- [ ] **Step 1:** PriceAnalysis. Probe A/B on `config`: `priceanalysis_commits` and `change_input_ms` drop. Commit.
- [ ] **Step 2:** ConfigTable options and CflField suggestions. Probe A/B on `config`: `ui5_elements` drops; picking an option by keyboard still works (probe: focus the Select, ArrowDown, Enter, then assert the value). Commit.

### Task 15: Value-help Adapt Filters and the dirty check (A3-07, A5-05/A4-06)

**Files:** `packages/ui/src/list-report/FilterHeader.tsx:364` (a `reorder` prop, false in `CflDialog.tsx:62`), `packages/ui/src/list-report/GridSettingsDialog.tsx:209` (render RulesTab only while its tab is selected), `packages/ui/src/object-page/useObjectRecord.ts:73` (`dirty` re-stringifies the whole record and its baseline on every render).

- [ ] **Step 1:** Test first, in `packages/ui/src/object-page/` next to the hook: `sameRecord(a, b)` is true for the same reference without calling the canonical stringify (spy), true for equal copies, and false when one nested key differs. Implement `sameRecord` (reference check per top-level key, then `sameState` only on keys whose reference differs), memo the baseline's canonical form on `[s.baseline]`, and memo `dirty`. Run `bun run test:ui`.
- [ ] **Step 2:** FilterHeader/GridSettings. Probe A/B on `b1list`: `view_settings_open_ui5_mounted` drops (expected: hundreds); `view_settings_open_ms` per the timing rule. Commit each step separately.

## Phase 5: Refetch on focus (each trades freshness; the user approves the staleness numbers before this phase)

### Task 16: Per-query staleness for SAP-backed and heavy reads (A5-02, A5-03, A5-04)

**Files:** `apps/app/src/main.tsx` (one `queryClient.setQueryDefaults` block, each line with its max staleness in a comment): `configs.progress` and `timeline.documents` 60 s (the same as `progressMany` and deals already use); `configs.get` and `models.get` `refetchOnWindowFocus: false` (a remount still refetches; writes are conditional on `updated_at`, so no update is lost); `views.getState` and `billing.profile` `Infinity` (every write already updates the cache); `assistant.status` 5 min; `AppShell.tsx` `lobbyQuery` `staleTime: Infinity` in the shell only. `useDetailView.ts:66-72` neighbors: `Infinity`.

- [ ] **Step 1:** Make the changes. Probe A/B, all pages: `refocus_rpc` falls (expected home 8 → 4 and config 8 → 3; record the real numbers); Review Focus 4's staleness check passes for `configs.progress`. Commit.

### Task 17: B1 list export stops bloating the live list (A5-06, A3-10)

**Files:** `packages/ui/src/useListView.ts:39-54` (`loadAll` fetches up to 50 pages into the live infinite query, and they stay there), `useDetailView.save` (invalidate `entities.rows`).

- [ ] **Step 1:** `loadAll` reads through `qc.fetchInfiniteQuery` under its own key, then removes it; B1 rows get `staleTime: 30_000`. Probe A/B on `b1list` with a new interaction, export: `js_heap_mb` after the export and `rows` in the grid equal the pre-export page count. Commit.

## Final report

- [ ] Run the probe 3 times on the branch head, then `compare.ts` against the baseline; write `docs/perf/frontend/2026-12-<dd>-report.md`: the before/after table, each commit's own A/B, what was rejected, and what is still `unreliable`. Commit. Merging `perf` into `main` (which deploys) is the user's call.

## Not in this plan (found, deliberately deferred)

| id | finding | why deferred |
|---|---|---|
| A3-09 | Grid link cells are `ui5-link` + `ui5-icon` (136 elements on a Quotations screen) → native `<a>` | M size, visual parity and focus-ring risk; revisit after Task 11 |
| A3-11 | Editors in every editable cell → editors on the focused row only | L size, high keyboard/a11y risk |
| A3-13 | `overscanCount` 7 → 3 | trades blank rows on fast scroll; try only if Task 11 leaves `scroll_*` slow |
| A4-11 | Model builder per-keystroke `lookupSkeleton` / `scopeSuggestions` | do after Task 10 if `model.expr_type_commits` is still high |
| A4-13 | Each FormField subscribes to `me` (100–250 subscriptions) | small heap; M size |
| A5-08 | Assistant thread loads its whole history | needs a server change (paging) |
| A5-09 | A cold B1 record waits on metadata first | needs a server change (`entities.one` takes the raw key) |
| — | 72 fonts and the CDN CLDR come from `cdn.jsdelivr.net` (6–12 third-party requests per page; Task 5 removes the CLDR one) | self-hosting the fonts is a privacy/GDPR decision for the user, not a perf one |
| — | Merge the 16 `.properties` part files per locale at build time (about 34 small requests for `es`) | M; Task 5 already parallelizes them |

## Appendix: audit lanes (2026-12-01)

A1 bundle (measured, patches), A2 runtime probe (measured baseline), A3 tables/lists, A4 shell/forms/dialogs, A5 data layer/memory (A3–A5 are reasoned from the code; their spot-checked claims held: `Grid.tsx:322`, `money.ts:21`, `AppShell.tsx:240`, `AssistantProvider.tsx:2`, `i18n.ts:35`). Checked and fine: no polling while the tab is hidden; hover preload does not refetch; `me` is the only identity query; every observer, interval and object URL is cleaned up; no module-level collection grows; value-help type-ahead is server-side, debounced and mounts lazily; FilterHeader edits a local draft; ObjectPage `IconTabBar` renders only the active section.
