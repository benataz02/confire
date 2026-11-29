# Hardcoded configuration lifecycle — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Configurations follow two lifecycles fixed in code (request, internal) driven by a status table and a transition table; the `pipeline` table, its editor and `configuration.pipeline_id` are gone.

**Architecture:** `packages/db/src/pipeline.ts` becomes `packages/db/src/lifecycle.ts` (pure, `@confire/db/lifecycle`): `LIFECYCLES`, `TRANSITIONS`, and the same rule functions now taking a `Lifecycle` (`{ kind, steps }`) instead of a `PipelineStep[]`. The server derives a configuration's lifecycle from `portalCardCode` and the workspace's Beas flag; no tenant read of pipelines anywhere. Migration 0033 drops the column and table and cleans stored views.

**Tech Stack:** Bun, TypeScript, drizzle-orm/drizzle-kit (Postgres 17), oRPC v2, React + UI5 Web Components.

**Spec:** `docs/superpowers/specs/2026-11-29-hardcoded-lifecycle-design.md` (and, for the moves it preserves, §5.4 of `2026-11-23-sales-lifecycle-crm-design.md`).

## Global Constraints

- **Never commit on `main`** — a commit on `main` deploys. Work on branch `hardcoded-lifecycle` (worktree via superpowers:using-git-worktrees); the user's uncommitted edits on `main` stay there.
- Every move allowed today stays allowed; nothing new is allowed (spec §2).
- Step keys unchanged: `draft submitted in_review quoted accepted ordered in_production delivered invoiced reclamation declined lost`.
- `step` column, `moved` events, notification type ids, portal words and URLs unchanged.
- `lifecycle.ts` (server) stays the only writer of `configuration.step` / `configuration_event`.
- Schema change ships as a committed migration (`bun run db:generate`); `bun run db:test` after it.
- Type-check per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for `packages/{db,ui}`, `apps/{server,app,portal}`. Tests: `bun test` from the repo root. Imports use explicit `.ts`, `import type` where type-only.
- Comments explain why; `// ponytail:` for a deliberate ceiling.

## Review Focus

1. **A configuration on a Beas step after Beas goes away** (`sap_connection.beas` false): it keeps showing and judging its own step (`lifecycleOf(..., { at })` keeps it) — pinned in Task 1.
2. **Production rows the hardcoded lifecycles don't hold** (an internal row on `in_review`, any `s_…` custom key): 0033 refuses, naming the ids, instead of leaving an orphan step — pinned in Task 2.
3. **A personal or shared view filtering on `stalled` or `pipeline`**: still loads after 0033 (the condition stripped; seeded Stalled views deleted) — pinned in Task 2.
4. **Old `moved` events whose `to`/`from` is a deleted custom key** (dev has `s_yk5vus` "Checking"): the timeline and mail render the raw key, never crash — pinned in Task 3 (`stepText`) and Task 4 (`ProjectTimeline` with `stepInfo` null).
5. **A client's undo after something happened since** (comment, edit): refused, as today — pinned in Task 1.

---

### Task 1: The pure lifecycle module

**Files:**
- Create: `packages/db/src/lifecycle.ts` (from `packages/db/src/pipeline.ts`, `git mv`)
- Create: `packages/db/src/lifecycle.test.ts` (from `pipeline.test.ts`, `git mv`)
- Modify: `packages/db/package.json` (`exports`: `"./pipeline"` → `"./lifecycle": "./src/lifecycle.ts"`), `packages/db/src/index.ts:3`

**Interfaces — Produces** (every later task uses exactly these):

```ts
export type StepKey = "draft" | "submitted" | "in_review" | "quoted" | "accepted" | "ordered" | "in_production"
  | "delivered" | "invoiced" | "reclamation" | "declined" | "lost";
export type FixedStepKey = "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
export type LifecycleKind = "request" | "internal";
export type Step = { key: StepKey; turn: Turn; outcome: Outcome; editable: boolean; fixed?: "sap" | "beas" };
export type StepInfo = Step & { index: number };
export type Lifecycle = { kind: LifecycleKind; steps: Step[] };       // `steps`: the active ones
export type MoveKind = "forward" | "back" | "undo";
export type ConfigState = { step: string; clientPrivate: boolean;
  entered: { by: "staff" | "client" | "sap"; from: string; since?: boolean } | null };   // `portal` gone: it is lifecycle.kind
export const LIFECYCLES: Record<LifecycleKind, readonly Step[]>;
export const TRANSITIONS: Record<LifecycleKind, readonly { from: StepKey; to: StepKey; by: Turn; kind: MoveKind }[]>;
export const kindOf: (portal: boolean) => LifecycleKind;
export const lifecycleOf: (portal: boolean, o: { beas: boolean; at?: string }) => Lifecycle;
export function stepInfo(lc: Lifecycle, key: string): StepInfo | null;
export const movesFor: (lc: Lifecycle, c: ConfigState, actor: Turn) => { to: StepKey; kind: MoveKind }[];
export const allowedMove: (lc: Lifecycle, c: ConfigState, actor: Turn, to: string) => boolean;
export function fixedTarget(lc: Lifecycle, step: string, key: FixedStepKey | { dropTo: FixedStepKey }): StepKey | null;
export function canEdit(lc: Lifecycle, step: string, actor: Turn): boolean;
export function stepState(lc: Lifecycle, step: string): StepState;
export function stepColor(key: string): StepColor;
export function journeyOf(lc: Lifecycle, c: ConfigState): { step: number; next: Next; labels: Step[] };
export function rankOf(next: Next): 0 | 1 | 2 | 3;
// kept as they are: FIXED_STEPS, StepState, StepColor, Next
```

Deleted from the module: `PipelineStep`, `PipelineKind`, `DefaultFor`, `SEEDED_PIPELINES`, `activeSteps`, `needsBeas`, `fixedInOrder`, `pipelineProblems`, `PipelineProblem`, `applyMove`, `canDrop`, `newStepKey`, `canStart`, `SEEDED_KEYS`, per-step `label`/`criteria`/`stallDays`.

- [ ] **Step 1: `git mv` both files, rewrite the test's header and fixtures**

```ts
const REQ = lifecycleOf(true, { beas: true });
const QUO = lifecycleOf(false, { beas: true });
const at = (step: string, o: Partial<ConfigState> = {}): ConfigState => ({ step, clientPrivate: false, entered: null, ...o });
```
Keep every `allowedMove` / `movesFor` / `canEdit` / `stepInfo` / `stepState` / `journeyOf` / `rankOf` / `fixedTarget` case, adjusted only for the new signatures (drop the `portal` argument; `canEdit(lc, step, actor)`). Delete the `pipelineProblems`, `canDrop/applyMove/newStepKey` describes and the "pipeline without fixed steps" / "client step counts as staff's without a portal company" cases (no such lifecycle any more). Add:

```ts
describe("the move tables are today's moves", () => {
  test("staff on a request: from any custom step or quoted, to every other custom step", () => {
    const custom = ["draft", "submitted", "in_review", "accepted", "declined"];
    for (const from of [...custom, "quoted"])
      expect(movesFor(REQ, at(from), "staff").map((m) => m.to)).toEqual(custom.filter((k) => k !== from));
    for (const from of ["ordered", "in_production", "delivered", "invoiced", "reclamation"])
      expect(movesFor(REQ, at(from), "staff")).toEqual([]);
  });
  test("staff on an internal configuration: draft ⇄ lost, and out of quoted", () => {
    expect(movesFor(QUO, at("draft"), "staff").map((m) => m.to)).toEqual(["lost"]);
    expect(movesFor(QUO, at("quoted"), "staff").map((m) => m.to)).toEqual(["draft", "lost"]);
    expect(movesFor(QUO, at("lost"), "staff").map((m) => m.to)).toEqual(["draft"]);
  });
  test("a client: submit, answer the quote, undo its submit — nothing else", () => {
    expect(TRANSITIONS.request.filter((t) => t.by === "client").map((t) => `${t.from}>${t.to}:${t.kind}`).sort())
      .toEqual(["draft>submitted:forward", "quoted>accepted:forward", "quoted>in_review:back", "submitted>draft:undo"]);
    expect(TRANSITIONS.internal.filter((t) => t.by === "client")).toEqual([]);
  });
  test("undo only right after the client's own submit", () => {
    const fresh = { by: "client" as const, from: "draft" };
    expect(allowedMove(REQ, at("submitted", { entered: fresh }), "client", "draft")).toBe(true);
    expect(allowedMove(REQ, at("submitted", { entered: { ...fresh, since: true } }), "client", "draft")).toBe(false);
    expect(allowedMove(REQ, at("submitted", { entered: { by: "staff", from: "in_review" } }), "client", "draft")).toBe(false);
  });
});
describe("lifecycleOf", () => {
  test("without Beas: no in_production or reclamation", () =>
    expect(lifecycleOf(true, { beas: false }).steps.map((s) => s.key)).not.toContain("in_production"));
  test("a configuration already on a Beas step keeps it", () => {
    const lc = lifecycleOf(true, { beas: false, at: "reclamation" });
    expect(lc.steps.map((s) => s.key)).toContain("reclamation");
    expect(stepState(lc, "reclamation")).toBe("Critical");
  });
  test("the step lists, in order", () => {
    expect(LIFECYCLES.request.map((s) => s.key)).toEqual(["draft", "submitted", "in_review", "quoted", "accepted",
      "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
    expect(LIFECYCLES.internal.map((s) => s.key)).toEqual(["draft", "quoted", "ordered", "in_production",
      "delivered", "invoiced", "reclamation", "lost"]);
  });
});
test("stepColor: today's colours", () => {
  expect(["quoted", "ordered", "in_production", "delivered", "invoiced", "reclamation"].map(stepColor)).toEqual([5, 6, 7, 4, 14, 2]);
  expect(["draft", "submitted", "in_review", "accepted", "declined"].map(stepColor)).toEqual([10, 15, 3, 8, 17]);
  expect(stepColor("lost")).toBe(15);   // Quotes' second custom step today
});
```

- [ ] **Step 2: Run, expect failures** — `bun test packages/db/src/lifecycle.test.ts` → FAIL (exports missing).

- [ ] **Step 3: Implement `lifecycle.ts`**
  - `LIFECYCLES`: the spec §5.1 table. Request: `draft` client; `submitted` staff, `editable: false`; `in_review`, `accepted` staff; `declined` staff/lost. Internal: `draft` staff; `lost` staff/lost. Fixed steps: `fixed: "sap"` or `"beas"`, outcome from `FIXED_STEPS`, `editable: false`, turn `staff` except request `quoted` = `client`.
  - `TRANSITIONS`: generated from `LIFECYCLES` in a few lines — staff: from each non-fixed step and `quoted`, to each other non-fixed step (`forward` when later in the list, else `back`); client (request only): the four rows the test lists.
  - `movesFor`: the transitions of `lc.kind` whose `from` is `c.step`, `by` is `actor`, and both ends are in `lc.steps`; an `undo` row only when `c.entered` is `{ by: "client", from: <row.to> }` with no `since`. Order: `lc.steps` order (the test asserts it).
  - `canEdit`: `stepInfo` non-fixed, `editable`, index before `quoted`'s, `turn === actor`.
  - `stepColor`: fixed map unchanged; custom keys get `CUSTOM_COLORS` by their index among **their lifecycle's** custom steps (request first, so `lost` → its index in internal = 1 → 15).
  - `fixedTarget`, `stepState`, `journeyOf`, `rankOf`: today's bodies over `lc.steps`. `stepState` uses `lc.steps[0]` for "first step → None" (on the full list, so it does not depend on Beas).

- [ ] **Step 4: Pass** — `bun test packages/db/src/lifecycle.test.ts` → PASS; `bunx tsc -p packages/db/tsconfig.json --noEmit` errors only in `schema/pipeline.ts` / `schema/configurator.ts` (Task 2).

- [ ] **Step 5: Commit** — `git commit -m "refactor(db): configurations follow a lifecycle fixed in code"`

---

### Task 2: Schema and migration 0033

**Files:**
- Delete: `packages/db/src/schema/pipeline.ts`; Modify: `packages/db/src/schema/index.ts:3`, `packages/db/src/schema/configurator.ts:6,132-134,188`
- Create: `packages/db/drizzle/0033_hardcoded_lifecycle.sql` (+ generated meta)
- Create: `apps/server/test/migrate-lifecycle.test.ts`; Modify: `apps/server/test/migrate-pipelines.test.ts:8` (drop the `SEEDED_PIPELINES` import; compare the seeded steps' keys to `LIFECYCLES.request/internal` keys instead)

**Interfaces — Produces:** `configuration` without `pipelineId`; index `configuration_tenant_step_idx` on `(tenant_id, step)`; no `pipeline` export from `@confire/db`.

- [ ] **Step 1: Write `migrate-lifecycle.test.ts`** on `migrate-pipelines.test.ts`' scaffold (scratch DB, `folder(upTo)`, drizzle's migrator): migrate to 32, insert one tenant with seeded pipelines, configurations, views, then migrate to 33.

```ts
test("0033: drops pipeline_id and pipeline, keeps every configuration's step", async () => {
  // rows: a request on in_review, an internal draft, an internal on invoiced
  expect(await sql`select step from configuration order by id`).toEqual([{ step: "in_review" }, { step: "draft" }, { step: "invoiced" }]);
  expect(await sql`select to_regclass('pipeline') r`).toEqual([{ r: null }]);
  expect((await sql`select column_name from information_schema.columns where table_name = 'configuration' and column_name = 'pipeline_id'`).length).toBe(0);
});
test("0033: strips stalled and pipeline filters; deletes the seeded Stalled views", async () => {
  // before: shared "Stalled" {stalled:["yes"]}; personal "Mine stalled" {stalled:["yes"], mine:["yes"]}; personal {pipeline:["<uuid>"], step:["draft"]}
  expect(await sql`select name from ui_view where name = 'Stalled'`).toEqual([]);
  expect((await sql`select state->'filterValues' f from ui_view where name = 'Mine stalled'`)[0].f).toEqual({ mine: ["yes"] });
  expect((await sql`select state->'filterValues' f from ui_view where name = 'By pipeline'`)[0].f).toEqual({ step: ["draft"] });
});
test("0033 refuses a configuration its lifecycle lacks, naming it", async () => {
  // a fresh scratch DB at 32 with an internal row on 'in_review' and a request on 's_custom'
  await expect(migrate(drizzle(sql), { migrationsFolder: folder(33) })).rejects.toThrow(/configurations off their lifecycle: .*<both ids>/);
});
```

- [ ] **Step 2: Run** — `bun test apps/server/test/migrate-lifecycle.test.ts` → FAIL (no 0033).

- [ ] **Step 3: Schema + generate.** Remove `pipelineId` and its `pipeline` import from `configurator.ts`; replace `configuration_tenant_pipeline_step_idx` with `index("configuration_tenant_step_idx").on(t.tenantId, t.step)`; delete `schema/pipeline.ts` and its re-export. Run `bun run db:generate --name hardcoded_lifecycle`.

- [ ] **Step 4: Hand-edit 0033 — prepend before the generated drops**, each statement ending `--> statement-breakpoint`:
  1. A `DO` block: `string_agg` of ids where `(portal_card_code is null and step not in (<internal keys>)) or (portal_card_code is not null and step not in (<request keys>))`; `RAISE EXCEPTION 'configurations off their lifecycle: %', bad` (0030's guard pattern, lines 65–73).
  2. `DELETE FROM ui_view WHERE table_id IN ('configs','requests') AND visibility = 'shared' AND name = 'Stalled' AND state->'filterValues' = '{"stalled":["yes"]}'::jsonb;`
  3. `UPDATE ui_view SET state = state #- '{filterValues,stalled}' #- '{filterValues,pipeline}' WHERE table_id IN ('configs','requests','portal:projects') AND (state->'filterValues' ? 'stalled' OR state->'filterValues' ? 'pipeline');`
  Saved reports need nothing: the Configurations dataset keeps a `pipeline` field (Task 3).

- [ ] **Step 5: Pass** — `bun run db:test && bun test apps/server/test/migrate-lifecycle.test.ts apps/server/test/migrate-pipelines.test.ts` → PASS. `bunx tsc -p packages/db/tsconfig.json --noEmit` → clean.

- [ ] **Step 6: Commit** — `git commit -m "feat(db): migration 0033 — no pipeline table, no pipeline_id"`

---

### Task 3: Server

**Files:**
- Delete: `apps/server/src/pipelines.ts`, `apps/server/src/orpc/routers/pipelines.ts`, `apps/server/test/pipelines.test.ts`
- Move: `apps/server/src/pipeline-sql.ts` → `apps/server/src/lifecycle-sql.ts`
- Modify: `lifecycle.ts`, `orpc/router.ts:16,55`, `auth.ts:21,142-145`, `i18n/index.ts:39` (+ drop `PIPELINE_*` keys in `en/es/eu.ts`), `notify.ts`, `config-project.ts:360`, `config-view.ts:121`, `config-quote.ts:26,302-322,373,437`, `config-timeline.ts:7,92-94,168-193`, `orpc/routers/{configs,requests,home}.ts`, `portal/journey.ts`, `portal/orpc/{home,projects}.ts`, `reports/confire.ts:3,20,50`, `ui-views.ts:120-160`, `assistant/skills.ts`, `agent-pairing.ts:212` (comment only)
- Tests: `test/harness.ts` (`onPipeline`), `test/configs-rows.test.ts`, `test/portal-journey.test.ts`, `test/portal-projects.test.ts:3,300-310`, and any other `bun test apps/server` failure from the renames

**Interfaces**
- Consumes: Task 1's module; Task 2's schema.
- Produces:
  - `lifecycle.ts`: `beasOf(q: DbOrTx, tenantId: string): Promise<boolean>`; `lifecycleFor(q: DbOrTx, tenantId: string, row: { portalCardCode: string | null; step: string }): Promise<Lifecycle>` (`lifecycleOf(portal, { beas, at: row.step })`). Deleted: `loadPipelines`, `pipelineOf`, `LoadedPipeline`, `pipelineFor`. `createConfiguration`'s input loses `pipelineId`; the row starts on `LIFECYCLES[kindOf(external)][0].key`. `move`/`enterFixed`/`assertWritable` keep their signatures. `enterFixed` and `move` lock nothing besides the configuration row (no pipeline rows to share-lock).
  - `lifecycle-sql.ts`: `perStepSql<T>(rule: (lc: Lifecycle, step: StepKey) => T | null): SQL<T | null>` — one `CASE` over `(portal_card_code is null, step)` for every step of both `LIFECYCLES`, judged on `lifecycleOf(kind === "request", { beas: true })`; `stepFields()` (no arg) = today's minus `pipeline` and `stalled`; `stepViewOf(r: { step: string; portal: boolean }): StepView`; `staffEditable(r: { step: string }): boolean`. No `tenantPipelines`, `stepsAt`, `TenantPipelines`.
  - `StepView` = `{ key: string; state: StepState; color: StepColor }` (no `label`, no `stalled`).
  - `configs.rows` and `requests.rows` answer `beas: boolean` beside `rows` (the board's columns need it; `pipelines.list.active` carried it before).
  - `i18n`: `stepText(key: string, l?: Lang): string` — the translated key, else the raw key.
  - `configs.get` and the portal project payload answer `lifecycle: Lifecycle` where they answered `pipeline: { steps }`; portal `projects.steps` answers `{ steps: { key }[] }` from `LIFECYCLES.request`.
  - `reports/confire.ts`: `pipeline` field = `case when portal_card_code is null then 'Quotes' else 'Requests' end` (no join), so saved reports keep running. `// ponytail:` note: named for the old pipelines; rename with the CRM if reports ever need it.
  - `ui-views.ts`: no `STALLED`, no Stalled seeded views.
  - `harness.ts`: `onPipeline` → `placed(v)` — same overloads, returns `T & { step: string; clientPrivate: boolean }`, no DB read; `makeTenant` seeds no pipelines.

- [ ] **Step 1: Pin the two new edges first** — in `apps/server/test/i18n.test.ts` (create if absent): `expect(stepText("s_yk5vus", "en")).toBe("s_yk5vus")` and `expect(stepText("in_review", "es")).not.toBe("in_review")`. In `configs-rows.test.ts` replace the two-pipeline test with "outcome and turn resolve per lifecycle in SQL": a request on `submitted` (turn staff, open), a request on `quoted` (turn client, open), an internal on `lost` (outcome lost), filtered through `configs.rows` / `requests.rows` with `outcome: ["open"]` and `turn: ["client"]`.

- [ ] **Step 2: Run** — `bun test apps/server` → FAIL widely (expected: the module moved).

- [ ] **Step 3: Implement** the Interfaces above, file by file; `bunx tsc -p apps/server/tsconfig.json --noEmit` is the checklist. `notify.ts` reads `stepInfo(LIFECYCLES …)` via `lifecycleOf(portal, { beas: true })` (a moved event's target is always in the full list). `config-timeline.ts`' Beas check becomes `conn.beas`.

- [ ] **Step 4: Pass** — `bunx tsc -p apps/server/tsconfig.json --noEmit` clean; `bun test apps/server` → the same failures as on `main` before this branch, no new ones (record `main`'s list first: memory notes ~5–9 pre-existing failures).

- [ ] **Step 5: Commit** — `git commit -m "refactor(server): configurations move on their hardcoded lifecycle"`

---

### Task 4: Staff app, portal, UI package

**Files:**
- Delete: `apps/app/src/components/pipeline/` (all), `apps/app/src/components/settings/PipelinesTab.tsx`, `apps/app/src/routes/$slug/pipelines/` (both); their `PIPELINE_*` / `SETTINGS_PIPELINES*` / `LIST_COL_PIPELINE` / `LIST_COL_STALLED` / `UI_STEP_STALLED` keys in the `.properties` files
- Modify: `apps/app/src/routes/$slug/settings.tsx:25` (drop `"pipelines"`), `routes/$slug/{configurations,requests}/index.tsx`, `components/board/{Board,MoveMenu,listColumns}.tsx`, `components/configurator/{ConfigProcessPage,GeneralForm,RequestOverview,configMessages,journeyText}.ts(x)` (+ `configMessages.test.ts`), `apps/portal/src/routes/$slug/projects/{$id,$id_.configuration,index}.tsx`, `apps/portal/src/components/Journey.tsx`, `packages/ui/src/timeline/{stepView,StepTag,ProjectTimeline,chapters}.ts(x)`, `packages/ui/src/journey/{JourneyBar,ring}.ts(x)`, `packages/ui/src/project/ProjectOverview.tsx`
- All `@confire/db/pipeline` imports → `@confire/db/lifecycle`

**Interfaces — Consumes:** Task 1's types; Task 3's payloads (`lifecycle`, `StepView` without label/stalled, `stepFields` without `pipeline`/`stalled`).
- `listColumns(t, ui, kind: LifecycleKind, currency?)` — Step options from `LIFECYCLES[kind]`; no Pipeline or Stalled column; `filterFields`: step, outcome, turn.
- `Board`: no `orpc.pipelines` query, no picker; columns = `lifecycleOf(source === "requests", { beas })` steps plus any step a card stands on; `beas` from the rows answer (Task 3). No stalled marker on cards.
- `stepLabel(key, t)` / `stepOptions(steps: { key: string }[], t)` / `stepIcon(s: Step)` in `stepView.ts`: by key only.
- `ConfigProcessPage`: no `pipelines` query, no `pipelineId` in `Head` or `create`; no "passed when" block (criteria are gone). `GeneralForm`: no `pipeline` prop.

- [ ] **Step 1: Pin the unknown-key timeline** — in `packages/ui/src/timeline/chapters.test.ts` (or a new `ProjectTimeline` pure helper test if the logic lives there): a `moved` event `{ to: "s_yk5vus", from: "draft", by: "staff" }` yields an entry labelled `"s_yk5vus"` with state `Information`, no throw.

- [ ] **Step 2: Run** — `bun run test:ui` → FAIL until the module renames land.

- [ ] **Step 3: Implement** the deletions and the Consumes list; type-checks are the checklist.

- [ ] **Step 4: Pass**
  - `bunx tsc -p packages/ui/tsconfig.json --noEmit`, `bun --cwd apps/app build`, `bunx tsc -p apps/app/tsconfig.json --noEmit`, `bun --cwd apps/portal build`, `bunx tsc -p apps/portal/tsconfig.json --noEmit` → clean
  - `bun run test:ui` and `bun test apps/app` → PASS
  - `grep -rn "pipeline" apps/app/src apps/portal/src packages/ui/src --include=*.ts --include=*.tsx | grep -v routeTree` → only unrelated hits (`masterdata/store.ts`' prose)

- [ ] **Step 5: Commit** — `git commit -m "refactor(app): no pipeline editor; boards and lists on the fixed lifecycles"`

---

### Task 5: Docs and whole-branch check

**Files:** `CLAUDE.md` (Single writers: drop the `pipeline` row, the `configuration.step` row names `lifecycle.ts` with pure rules in `@confire/db/lifecycle`, SQL mirror `lifecycle-sql.ts`; Domain map "Pipelines" → "Lifecycle", pointing at the 2026-11-29 spec), any `docs/*.md` operator guide mentioning Settings → Pipelines (`grep -rln "Pipelines" docs/*.md`).

- [ ] **Step 1:** Edit the docs.
- [ ] **Step 2:** Full gate — every project's `tsc`, `bun test` from the root: no failures beyond `main`'s recorded list; `bun run db:test` clean.
- [ ] **Step 3: Commit** — `git commit -m "docs: configurations on a hardcoded lifecycle"`
