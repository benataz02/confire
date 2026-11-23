# Pipelines on configurations (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the fixed project status with per-workspace pipelines on configurations: one writer of steps, fixed SAP and Beas steps, project folders, a board, and a pipeline canvas in Settings. A big-bang refactor behind one migration.

**Architecture:** The pure rules (`PipelineStep`, the fixed catalog, `activeSteps`, `pipelineProblems`, `allowedMove`, `canEdit`, `stepState`, `journeyOf`, `canDrop`) live in `@confire/db/pipeline`. It has no drizzle import, so the server, `@confire/ui` and both SPAs import the same rules. `lifecycle.ts` (formerly `project-lifecycle.ts`) is the only writer of `configuration.step` and its events: `move` and `enterFixed`. SQL that has to agree with the pure rules (list pseudo-fields, the portal's `next`) is generated per tenant from its pipelines by one helper, `perStepSql`, which maps each (pipeline, step) through the pure function. This is the pattern today's `nextSql` already uses.

**Tech Stack:** Bun, Drizzle (Postgres 17), oRPC v2 beta, React 19 + UI5 Web Components for React 2.27, TanStack Router/Query.

**Spec:** `docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md` (§5.1–§5.8, §5.11, §7, §8)

## Global Constraints

- No backward compatibility: the old names, procedures and statuses are deleted, not aliased. No new dependency.
- The portal keeps the word "project": its URLs `/projects/$id`, its i18n words, its mail and the `project.*` notification ids. In code and in the staff app, "project" means only the folder.
- Unchanged: `U_CF_Config`, every row id, staff URLs `/configs/$id…`.
- Step keys: fixed `quoted | ordered | in_production | delivered | invoiced | reclamation`; seeded custom `draft | submitted | in_review | accepted | declined | lost`. Seeded and fixed steps have no `label` and are translated by key (`UI_STEP_<KEY>` in `@confire/ui`, `STEP_<KEY>` on the server).
- One migration, `drizzle-kit migrate`-safe, generated with `drizzle-kit generate --custom` (no rename prompts) and filled by hand.
- Type-checking is per project: `packages/{db,ui}`, `apps/{server,app,portal}`; `bun --cwd apps/app build` and `bun --cwd apps/portal build` regenerate the route trees.
- Tests run from the repo root (`bun test apps/server/test`, `bun test packages`). Baseline before this work: 632 pass, 6 fail (chat eval routing, portal doc-fields, reports idle timeout, home.documents, agent pair route, one unhandled error). This work must not add a failure.
- After a schema change: `confire_test` is disposable. Drop it and run `bun run db:test` (push on an empty DB asks no rename questions).
- Tests never reach SAP, Beas, Anthropic or any real endpoint; Beas reads go through `mock-agent.ts`.
- `// ponytail:` comments named in the spec are written where the code takes the shortcut (12-month walk window, one label per custom step, 25 quotations per walk, the board's row cap).

## Review Focus

1. **A request staff sent back, then submitted again.** The client's forward move must be allowed. `client_private` must stay false, and the portal must stop showing "Changes requested". Test in Task 4 (`move` resubmit case).
2. **An order made in SAP on a configuration marked Lost or reopened** must enter `ordered` on the next SAP read (rule 1). Before this change, `STEP_FROM` ignored such orders. Test in Task 6.
3. **A reclamation closes after an invoice was raised during it**: the configuration drops back to `invoiced`, not `delivered`, and the drop is one `moved` event by `sap`. Test in Task 6.
4. **An admin edits a pipeline that configurations sit on**: they remove a step in use, change its turn, or drag it across `quoted`. The save is refused, naming the step and its count, and nothing is half-saved. Test in Task 8.
5. **A saved personal view or report filtering `status`** must still open after the migration, filtering `step`. Test in Task 3 (migration test).

---

### Task 1: The pure pipeline model

**Files:**
- Create: `packages/db/src/pipeline.ts`, `packages/db/src/pipeline.test.ts`
- Modify: `packages/db/package.json` (exports `"./pipeline": "./src/pipeline.ts"`), `packages/db/src/index.ts` (re-export), `apps/app/package.json` (direct dep `@confire/db`), then `bun install`

**Interfaces — Produces** (every later task uses these names):
```ts
export type FixedStepKey = "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
export type PipelineStep = { key: string; label?: string; fixed?: FixedStepKey; turn?: Turn; outcome?: Outcome;
  editable?: boolean; stallDays?: number; criteria?: string[] };
export type PipelineKind = "config" | "deal";
export type DefaultFor = "portal" | "internal" | "deal";
export const FIXED_STEPS: readonly { key: FixedStepKey; needs: "sap" | "beas"; outcome: Outcome }[]; // catalog order
export const SEEDED_PIPELINES: Record<"requests" | "quotes", { name: string; defaultFor: DefaultFor; steps: PipelineStep[] }>;
/** what a configuration needs to be judged: is it a client's request, where it is, how it got there */
export type ConfigState = { step: string; portal: boolean; clientPrivate: boolean;
  /** the move that entered the current step, null for the creation */
  entered: { by: "staff" | "client" | "sap"; from: string } | null };
export type StepInfo = PipelineStep & { turn: Turn; outcome: Outcome; editable: boolean; index: number };
export function activeSteps(steps: PipelineStep[], o: { beas: boolean }): PipelineStep[];
export function stepInfo(steps: PipelineStep[], key: string, portal: boolean): StepInfo | null;
export function pipelineProblems(steps: PipelineStep[], kind: PipelineKind, o: { sap: boolean; portalDefault: boolean }):
  { field: string; message: string }[];     // field `<stepKey>:<field>` or `other`; message is a text key + args (below)
export function allowedMove(steps: PipelineStep[], c: ConfigState, actor: "staff" | "client", to: string): boolean;
export function movesFor(steps: PipelineStep[], c: ConfigState, actor: "staff" | "client"): { to: string; kind: "forward" | "back" | "undo" }[];
export function canEdit(steps: PipelineStep[], c: ConfigState, actor: "staff" | "client"): boolean;  // rule 4
export const canQuote = (steps: PipelineStep[], c: ConfigState) => boolean; // canEdit(…, "staff") (spec rule 4)
export type StepState = "None" | "Negative" | "Critical" | "Positive" | "Information";
export function stepState(steps: PipelineStep[], c: Pick<ConfigState, "step" | "portal">): StepState;
export type Next = "finish" | "changes" | "answer" | "review" | "progress" | "done" | "lost";
export function journeyOf(steps: PipelineStep[], c: ConfigState): { step: number; next: Next; labels: PipelineStep[] };
export const rankOf: (n: Next) => 0 | 1 | 2 | 3;    // client's turn, staff's, private draft, finished
export function canDrop(steps: PipelineStep[], from: number, to: number): boolean;
export function applyMove(steps: PipelineStep[], from: number, to: number): PipelineStep[];
export const newStepKey: (steps: PipelineStep[]) => string;  // `s_<6 base36>`, unique in `steps`
```
The problem messages are text keys with args, `{ field, message: "PIPELINE_<CODE>", args?: string[] }`. Each app translates them. The server sends them as one `BAD_REQUEST` naming every problem, `checkModel`'s pattern.

Rules to encode (spec §5.2, §5.4), where the code has to decide something:
- `stepInfo` for a fixed step: outcome from the catalog. Turn is `client` for `quoted` on a portal configuration and `staff` otherwise. `editable` is false. A custom step without a turn is `staff`, and on a non-portal configuration every custom step's turn is `staff`.
- `allowedMove(…, "staff", to)`: `to` must be a custom step ≠ the current step. The current step must be custom or `quoted`.
- `allowedMove(…, "client", to)`, where `cur` is the current step's info:
  - *forward*: `cur` is the client's turn and `to` is the next active step, which is custom.
  - *back*: `cur` is `quoted` and `to` is the nearest custom step before it.
  - *undo*: `cur.turn === "staff"`, `entered?.by === "client"`, `entered.from === to`, and `to` is a client custom step.
  - Accepting a quote is final: after the forward move off `quoted`, the next step is staff's turn, so the client has no move left.
- `canEdit`: the current step is custom and `editable`, its index is before the first fixed step in `steps` (any index when there is none), and its turn is the actor's.
- `stepState`: first step → None; lost → Negative; `reclamation` → Critical; won or fixed → Positive; client's turn → Critical; staff's → Information. **Check order:** `reclamation` before the general fixed rule; the first-step check runs first.
- `journeyOf`: `labels` = active steps without the lost ones. `step` = the index of the current step among them; `reclamation` sits at the step it drops back to, which the caller passes as `c.step`. For lost: the last open step entered, or 0.
  - `next`: `finish` if `clientPrivate`; `lost` if the outcome is lost; `changes` for a client custom step; `answer` for `quoted` on the client's turn; `review` for staff's turn on a custom step; `done` for a won step with no later non-lost active step; `progress` for any other fixed step.
  - `rankOf`: changes|answer→0, review|progress→1, finish→2, done|lost→3.
- `canDrop(steps, from, to)`: the moved step is custom, and the result passes `pipelineProblems`' order rules (first step custom; fixed steps in catalog order).

- [ ] **Step 1: Write the failing tests** in `packages/db/src/pipeline.test.ts`.
  - Each of today's ten transitions as an `allowedMove` case on `SEEDED_PIPELINES.requests`:
    - submit: Draft→Submitted, client ✓.
    - withdraw: Submitted→Draft, client, `entered:{by:"client",from:"draft"}` ✓; after accept (`entered.by:"staff"`) ✗.
    - accept: Submitted→In review, staff ✓.
    - sendBack: In review→Draft, staff ✓.
    - decline: →Declined, staff ✓.
    - reopen: Quoted→In review, staff ✓.
    - quote accept: Quoted→Accepted, client, portal ✓.
    - quote decline: Quoted→In review, client ✓.
    - Accepted→anything, client ✗.
    - Ordered→In review, staff ✗.
  - The same moves on `SEEDED_PIPELINES.quotes` with `portal:false`: client moves ✗; staff Quoted→Draft ✓.
  - `canEdit`: Submitted ✗ for staff (not editable); In review ✓ for staff, ✗ for client; Draft ✓ for client (portal); Accepted ✗ (after quoted); Quotes/Draft ✓ for staff.
  - `pipelineProblems` refuses each of: a duplicate key, a fixed step first, fixed steps out of catalog order, a missing `quoted` with `sap:true`, `reclamation` without `delivered`/`invoiced`, no open custom step, a label of 61 chars, `stallDays: 0`, a portal default starting with a staff step, a deal pipeline with a fixed step. Assert the field and code of each, and that all problems come in one answer.
  - `activeSteps(requests, {beas:false})` drops `in_production` and `reclamation`.
  - `stepState`: one case per row of the rule, including `reclamation` → Critical.
  - `journeyOf`: a private draft → `finish`; sent back → `changes`; Quoted on a portal configuration → `answer`; Invoiced with Beas off → `done`; Ordered → `progress`; Declined → `lost`.
  - `canDrop`: moving a custom step before Quoted ✓; moving a fixed node ✗; dropping a custom step to index 0 when Draft is first ✓, and the result's first step is custom.
- [ ] **Step 2: Run** `bun test packages/db/src/pipeline.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `packages/db/src/pipeline.ts` against the interfaces above. `SEEDED_PIPELINES` are the two lists of spec §5.2. Requests: Draft client; Submitted staff, `editable:false`; In review staff; Quoted; Accepted staff; Ordered; In production; Delivered; Invoiced; Reclamation; Declined `outcome:"lost"`. Quotes: Draft staff; Quoted; Ordered; In production; Delivered; Invoiced; Reclamation; Lost `outcome:"lost"`.
- [ ] **Step 4: Run** the test again. Expected: PASS. Then `bunx tsc -p packages/db/tsconfig.json --noEmit` is clean.
- [ ] **Step 5: Commit** `feat(db): the pure pipeline model`

### Task 2: Schema — renames, pipelines, folders, Beas flag

**Files:**
- Modify: `packages/db/src/schema/configurator.ts`, `packages/db/src/schema/assistant.ts`, `packages/db/src/schema/sap.ts`, `packages/db/src/schema/index.ts`
- Create: `packages/db/src/schema/pipeline.ts` (`pipeline`, `project`)

**Interfaces — Produces:**
- `configuration` table (was `config_project`): adds `pipelineId uuid not null → pipeline.id`, `step text not null`, `stepAt timestamptz not null default now()`, `clientPrivate boolean not null default false`, `projectId uuid null → project.id on delete set null`. Removes `status`, `quoteResponse`, `quoteRespondedAt`. Indexes `configuration_tenant_pipeline_step_idx (tenant_id, pipeline_id, step)` and `configuration_portal_company_idx`. Type `Configuration`.
- `configurationEvent` (`configuration_event`): `configurationId`, index `configuration_event_configuration_idx`. Type `ConfigurationEvent`. `ConfigEventKind = "created" | "moved" | "revised" | "comment" | "file" | "assigned" | "document_sent"`. `MovedPayload = { to: string; from: string; by: "staff" | "client" | "sap" } & ({ docEntry; docNum; value; mode; inputs; company? } | SapStepPayload | { inputs: ProjectInputs; prices?: PortalPrice[] } | {})`. `SapStepPayload.entity` also `"Workorder" | "Reclamation"`.
- `configurationFile` (`configuration_file`, `configurationId` null = branding logo).
- `assistantThread.configurationId`, `aiUsage.configurationId` (columns `configuration_id`).
- `pipeline`: `id, tenantId, kind ("config"|"deal"), name, steps jsonb PipelineStep[], defaultFor text null, updatedAt`. Unique index `pipeline_tenant_default_uq (tenant_id, default_for) where default_for is not null`.
- `project`: `id, tenantId, name, cardCode null, createdBy, createdAt, updatedAt`, index on `tenant_id`.
- `sapConnection.beas boolean not null default false`.
- Deleted exports: `PROJECT_STATUSES`, `ProjectStatus`, `SAP_STEPS`, `SapStep`, `QuoteResponse`, `PROJECT_EVENT_KINDS` (replaced by `CONFIG_EVENT_KINDS`), `configProject*`, `projectFile`.

- [ ] **Step 1: Make the schema edits** above, keeping each comment's *why* and retargeting its words (status → step).
- [ ] **Step 2: Run** `bunx tsc -p packages/db/tsconfig.json --noEmit`. Expected: clean (the db package alone; the server goes red until Task 5).
- [ ] **Step 3: Commit** `refactor(db): configurations carry a pipeline step; projects are folders` (the server still red: big-bang, see Task 5).

### Task 3: The migration and its test

**Files:**
- Create: `packages/db/drizzle/0030_pipelines.sql` (via `bun --cwd packages/db drizzle-kit generate --custom --name=pipelines`, then filled), `apps/server/test/migrate-pipelines.test.ts`
- Modify: `apps/server/src/ui-views.ts` (seeded views, see Step 3)

**Interfaces — Consumes:** `SEEDED_PIPELINES` (Task 1); the schema (Task 2). The SQL inlines the two seeded step lists as jsonb literals. A test asserts they equal `SEEDED_PIPELINES`, so the two cannot drift.

Statement order (spec §5.5's seven steps, made concrete):
1. `ALTER TABLE … RENAME` for each of the three tables, the `project_id` columns (event, file, `assistant_thread`, `ai_usage`) and every index name. `ALTER TABLE sap_connection ADD beas boolean not null default false`.
2. `CREATE TABLE pipeline`, `CREATE TABLE project`. Insert Requests (`default_for 'portal'`) and Quotes (`'internal'`) for every `organization`.
3. Add the configuration columns nullable. Fill them:
   - `pipeline_id`: by `portal_card_code is null`.
   - `step`: the spec's table. `quoted` + `quote_response = 'accepted'` → `accepted` (Requests). `returned` → `draft`. `claim` never occurs; map it to `in_review`.
   - `step_at`: the latest status event's `at`, else `updated_at`.
   - `client_private`: `portal_card_code is not null and status = 'draft'`.
   
   Then set them NOT NULL.
4. Events: `update configuration_event set kind = 'moved', payload = coalesce(payload,'{}') || jsonb_build_object('to', <map>, 'from', <previous status event's to, else 'draft'>, 'by', <client|sap|staff>)` for the status kinds (`submitted, resubmitted, withdrawn, accepted, returned, declined, quoted, reopened, quote_accepted, quote_declined, ordered, delivered, invoiced`). `to` per kind:

   | kind | to |
   |---|---|
   | submitted, resubmitted | submitted |
   | withdrawn, returned | draft |
   | accepted, reopened (portal), quote_declined | in_review |
   | reopened (internal) | draft |
   | declined | declined |
   | quoted | quoted |
   | quote_accepted | accepted |
   | ordered, delivered, invoiced | themselves |

   `from` uses a `lag()` over each configuration's status events by `at`.
5. Opt-outs: per (tenant, user, channel), insert the replacement when the user had switched off every type it replaces:
   - `request.moved` ← `request.submitted, request.resubmitted, request.quote_accepted, request.quote_declined`
   - `project.moved` ← `project.accepted, project.returned, project.declined`

   Delete the old opt-outs. Retype the old `notification` bell rows to the replacement.
6. `ui_view` rows with `table_id in ('configs','requests')`: `state.filterValues.status` → `state.filterValues.step`, values mapped as in step 3 (`returned`→`draft`). Saved reports (`assistant_report.def`): in each dataset whose entity is `Configurations`, rename the field `status` → `step` wherever a field is named (filter, select, groupBy, measures, the report's `filters`), values mapped the same way. Insert a shared `Stalled` view (`{stalled:["yes"]}`) on `configs` and `requests` for every tenant that has those tables' seeded views.
7. Drop `status`, `quote_response`, `quote_responded_at`, and the old status index.

- [ ] **Step 1: Write the failing test** `migrate-pipelines.test.ts`:
  1. Create a scratch database `confire_migrate_<rand>`.
  2. Run the journal's migrations up to 0029, from a temp folder holding those SQL files and a trimmed `_journal.json`, with drizzle-orm's `migrate`.
  3. Insert the fixture: one tenant; one configuration per old status (portal and internal), with its status events; a `quoted` + `quote_response='accepted'` one; a `returned` one; one quotation shared by two configurations; a file; an opt-out set covering all four `request.*` types for one user and only two for another; a personal `ui_view` filtering `status:["quoted","in_review"]`; a report filtering `status eq "draft"`.
  4. Run `0030_pipelines.sql`.
  5. Assert:
     - Every row id survives, with its event and file counts.
     - The steps follow the table, and the shared quotation keeps both configurations' own steps.
     - `returned` reads `draft` with `client_private=false`.
     - Event `to`/`from`/`by` are as mapped.
     - The first user has the `request.moved` opt-out and the second does not.
     - The view filters `step:["quoted","in_review"]` and the report's field is `step`.
     - `status` no longer exists.
     - The seeded jsonb equals `SEEDED_PIPELINES`.
  6. Drop the scratch database in `afterAll`.
- [ ] **Step 2: Run** `bun test apps/server/test/migrate-pipelines.test.ts`. Expected: FAIL (0030 empty).
- [ ] **Step 3: Write `0030_pipelines.sql`.** In `ui-views.ts`, change `OPEN_CONFIG`/`OPEN_REQUEST` to `{ outcome: ["open"] }` (requests also `turn:["staff"]` for Mine) and add `["Stalled", seeded({ stalled: ["yes"] })]` to both. Write `seedPipelines(tenantId)` (in `pipelines.ts`, Task 8; call it from `auth.ts`' `afterCreateOrganization` beside `seedViews`).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): migration 0030 — pipelines, steps, folders`

### Task 4: `lifecycle.ts` — the one writer of steps

**Files:**
- Delete: `apps/server/src/project-lifecycle.ts`. Create: `apps/server/src/lifecycle.ts`
- Create: `apps/server/src/pipeline-sql.ts`
- Test: rewrite `apps/server/test/portal-projects.test.ts`, `portal-internal.test.ts`, `config-process.test.ts` lifecycle cases onto `move`

**Interfaces — Produces:**
```ts
export type Side = "internal" | "external";
export type Actor = { userId: string; side: Side; cardCode?: string };
/** the pipeline a configuration sits on, with the workspace's Beas flag, read once per call */
export async function pipelineOf(q: DbOrTx, tenantId: string, pipelineId: string): Promise<{ steps: PipelineStep[]; beas: boolean }>;
export async function move(tenantId: string, configId: string, to: string, actor: Actor,
  o?: { note?: string | null; expectCalculatedAt?: Date; payload?: (row: Configuration) => Record<string, unknown> }):
  Promise<{ from: string; to: string; eventId: string }>;
export async function enterFixed(tenantId: string, configId: string, key: FixedStepKey | { dropTo: FixedStepKey },
  doc: SapStepPayload | QuotedPayload, userId: string | null, set?: Partial<typeof configuration.$inferInsert>): Promise<boolean>;
export async function assertWritable(tenantId: string, configId: string, actor: Actor, q?: DbOrTx): Promise<{ step: string; portal: boolean }>;
export const stepIs = (step: string) => SQL;   // `configuration.step = <step>`, the input UPDATE's race guard
export const staffVisible: SQL;                // `not configuration.client_private`
export async function createConfiguration(tenantId: string, actor: Actor, input: { modelId: string; name: string;
  customer?: ProjectCustomer | null; pipelineId?: string; projectId?: string | null; portalCardCode?: string }, via?: "assistant" | "mcp"): Promise<{ id: string }>;
// unchanged but renamed: addComment, addFile, addDocumentSent, assign, configurationFileFor, recordCreated, inputsOf, revisionDiff
```
`pipeline-sql.ts`:
```ts
/** one CASE over (pipeline_id, step[, portal]) for the tenant's pipelines, each branch's value from `fn` — the SQL
 *  twin of a pure rule, so a list filter and the page can never disagree. ponytail: one branch per step of each pipeline. */
export async function perStepSql<T extends string | number>(tenantId: string,
  fn: (steps: PipelineStep[], step: string, portal: boolean) => T | null): Promise<SQL<T | null>>;
```
Behaviour (spec §5.4, §5.6) where the code has to decide something:
- `move` locks the row and reads the latest `moved` event, which gives `entered` for `ConfigState`. It checks `allowedMove(activeSteps(…))` and then writes, in one transaction:
  - `step`, `step_at`;
  - `client_private` = a client move into the pipeline's first step, or creation there by a client; otherwise false;
  - `assignee_id = coalesce(assignee_id, actor)` on a staff move;
  - the `moved` event `{to, from, by}` plus `payload(row)`.
  
  It notifies after commit. A refusal is `CONFLICT` naming the step (`PROJECT_MOVED_ON` with the step's word).
- Revisions apply to portal configurations only, as today. They freeze the inputs (`{inputs}` in the moved payload) on a client→staff move and on entering `quoted`. They write one `revised` on a move out of a staff step toward the client, diffed against the last moved event carrying `inputs`.
- The submit gate stays in the portal router (Task 7). `move` checks only `expectCalculatedAt`.
- `enterFixed`:
  - It is allowed from any custom step (rule 1). From a fixed step it moves forward only, by catalog index.
  - `{dropTo}` leaves `reclamation` for that step.
  - A key the active pipeline lacks writes nothing.
  - It writes `step`, `step_at`, `sap_step_at = doc.docDate` (non-quoted), `client_private=false`, `set`, and the `moved` event `{to, from, by:"sap" | "staff", ...doc}`.
  - It notifies after commit.
  - For `quoted` it also clears `sap_step_at` (today's quote rule).
- `assertWritable` refuses with today's messages: `CONFIG_QUOTED_LOCKED`; `REQUEST_ACCEPT_FIRST` when the step is not editable but staff's; `REQUEST_LOCKED`/`PROJECT_LOCKED` with the step's word otherwise.
- `createConfiguration`:
  - The pipeline is `pipelineId` (staff only; it must be a `config` pipeline of the tenant), else the default for `portal`/`internal`.
  - The step is the pipeline's first step.
  - `client_private` is true when a client creates it.
  - The `created` event, and `projects.ts`' customer rule when `projectId` is set (call `assertFilable`, Task 9).

- [ ] **Step 1: Rewrite the lifecycle tests.**
  - Every current `transition({action})` call becomes `move(…, to)`, asserting the same outcomes and messages.
  - New cases:
    - resubmit after send-back: `client_private` false throughout.
    - withdraw refused once staff accepted.
    - quote decline after accept refused.
    - a staff move to Accepted after `quoted` is allowed.
    - editing refused in Accepted.
    - first staff move assigns the mover; a reassigned request keeps its assignee.
- [ ] **Step 2: Run** `bun test apps/server/test/portal-projects.test.ts`. Expected: FAIL (compile).
- [ ] **Step 3: Implement** `lifecycle.ts` and `pipeline-sql.ts`.
- [ ] **Step 4:** (Server compile completes in Task 5. Tests are re-run there.)
- [ ] **Step 5: Commit** `feat(server): lifecycle.ts — move and enterFixed`

### Task 5: Every server reader and writer onto steps (server green)

**Files:**
- Modify:
  - Routers: `orpc/routers/{configs,requests,home,models,portal}.ts`, `portal/orpc/{projects,home,docs,timeline,onboarding}.ts`, `portal/journey.ts`
  - Core: `config-project.ts`, `config-quote.ts`, `config-view.ts`, `entity-write.ts`, `document-mail.ts`, `files.ts`, `notify.ts`, `notifications.ts`, `reports/confire.ts`
  - Assistant: `assistant/{tools,extract,route,threads,files,auto}.ts`, `mcp.ts`
  - Other: `i18n/{en,es,eu}.ts`, `mail/portal-mail.tsx`, `scripts/seed-demo.ts`, `scripts/seed-portal*.ts`
- Rename: `project-timeline.ts` → `config-timeline.ts`
- Test: every suite in `apps/server/test` that names the old API (the grep list: `portal-notify`, `document-mail`, `merged-quote`, `company-switch`, `configurator`, `configs-rows`, `home`, `portal-journey`, `mcp`, `assistant-*`, `openapi`, `reports`, `list-sql`)

**Interfaces — Consumes:** Task 4's `move`, `enterFixed`, `assertWritable`, `stepIs`, `staffVisible`, `createConfiguration`, `perStepSql`; Task 1's pure rules.
**Produces (procedures):**
- `configs.move({ id, to, note? }) → { step }`. It replaces `requests.accept/sendBack/decline` and `configs.reopen`.
- `configs.get` adds `pipeline: { id, name, steps: PipelineStep[] }` (active steps), `step`, `moves: {to, kind}[]` (staff), `canEdit`, `canQuote` and `project: {id, name} | null`, and drops `quoteResponse`. `request.journey` comes from `journeyOf`.
- `configs.rows` / `requests.rows` fields: `name, customerName, cardCode, projectName, pipeline (id), step, assignee, value, inStep (days), stalled, outcome, turn, mine, updatedAt`.
  - `outcome`/`turn`/`stalled` are `perStepSql` columns.
  - Each row carries `stepView: { key, label: string | null, state: StepState }`.
- Portal `projects.move({ id, to, note? })`. It replaces `submit/resubmit/withdraw/respondQuote`, and runs the submit gate (today's `submit()`) when the move is a client forward move out of a client step. The payload adds `pipeline`, `moves`, `canEdit` and `changesRequested` (client step && !client_private), and drops `quoteResponse`. `journey` comes from `journeyOf`. The `next` list filter is `perStepSql`-based.
- `portal/journey.ts` shrinks to `figuresOf(nexts)` (needAnswer = changes+answer, withSupplier = review, inDelivery = progress) and the SQL `nextSql(tenantId)` over `perStepSql`. `journeyOf`/`rankOf` come from `@confire/db/pipeline`.
- Notifications:
  - `NOTIFICATION_TYPES` replaces the seven old types with `request.moved` (staff) and `project.moved` (client), and adds `project.production` (client) and `reclamation.opened` (staff).
  - `notify.ts` picks the type from the `moved` event:
    - by client, into staff's turn → `request.moved`;
    - by staff → `project.moved` unless `to` is the private draft (never: staff moves never set it);
    - by sap:
      - `quoted` → `project.quoted`;
      - `ordered|in_production|delivered|invoiced` → `project.order|production|delivery|invoice`;
      - `reclamation` → `reclamation.opened`, to the assignee else every staff member, internal configurations included, never the client.
  - A drop back out of `reclamation` tells nobody.
  - Staff mail kind `moved`: "‹client› moved ‹request› to ‹step›" with the note. Client mail kind `moved`: "Your request is now ‹step›" with the note, plus `production`. Step words from `STEP_<KEY>` in the mail's language, or the admin's label.
- `quotedOrLater(p)` becomes `quotationIn(p, company) && stepInfo(…)` on a fixed step or later. `groupOf`'s "fresh" becomes `canQuote` and no quotation here.
- The `configs.remove` lock: refused unless `canEdit` for staff, internal, and `b1DocEntry` null.
- `home.overview`: drafts = step is the pipeline's first step (`perStepSql` index 0); `myInReview` = assignee me && turn staff && outcome open && custom step; `newRequests` = step `submitted`. Its doc says the three tiles' filters, which Task 10's tiles link with (`turn`, `outcome`).
- Reports dataset `Configurations`: add `pipeline` (name), `step`, `project`; drop `status`.
- `lastDoc` in `configs.ts`: the latest `moved` event whose payload has `docNum` in the connected company (fixed steps carry `company`; `quoted` the current quotation). No more status branch.

- [ ] **Step 1: Rewrite the suites' calls** onto the new procedures (the same assertions). Add:
  - `portal-notify`: a staff move to Accepted tells the client `project.moved`; a client quote accept tells staff `request.moved`; withdraw tells nobody.
  - `configs-rows`: `outcome:["open"]` and `stalled:["yes"]` filter across two pipelines.
  - `home`: the tiles' counts equal the lists under their filters.
- [ ] **Step 2: Run** `bunx tsc -p apps/server/tsconfig.json --noEmit`, then fix until clean.
- [ ] **Step 3: Reset the test DB:** drop `confire_test`, `bun run db:test`. Run `bun test apps/server/test`. Expected: the baseline's 6 failures only.
- [ ] **Step 4: Commit** `refactor(server): steps everywhere; one move procedure per side`

### Task 6: Fixed steps follow SAP and Beas — the trace

**Files:**
- Modify: `apps/server/src/doc-chain.ts`, `apps/server/src/config-timeline.ts`, `apps/server/src/agent-pairing.ts` (`agentStatus` writes `sap_connection.beas` from `services.beas` on every status read), `apps/server/test/mock-agent.ts` (a Beas route serving `WorkorderPos`, `Workorder`, `Reclamation` fixtures, honouring the request's filter the way its B1 crossjoin does)
- Test: `apps/server/test/doc-chain.test.ts` (extend)

**Interfaces — Produces:**
- `ChainEntity` adds `"Workorder" | "Reclamation"`.
- `lineChain(b1: Pick<B1Transport,"crossJoin">, quotations, o?: { beas?: Pick<B1Transport,"readEntitySet"> })`. With `o.beas`, after Orders it reads `WorkorderPos`:
  - filter `BaseType eq '<SO>' and (BaseDocEntry eq a or …)`;
  - select `DocEntry, LineNumber, BaseType, BaseDocEntry, BaseLineNumber`;
  - `orderby DocEntry`, top 1000.
  
  It credits through `17:<BaseDocEntry>:<BaseLineNumber>`, then reads the `Workorder` headers (`DocEntry eq …` OR group; `DocNum, DocDate, CardCode, WorkorderStatus, Closed`). After Invoices it reads `Reclamation`:
  - filter `(baseObjType eq '15' and (baseDocEntry eq …)) or (baseObjType eq '13' and (…))`;
  - select `id, documentNo, status, baseObjType, baseDocEntry, baseLineNum, cardCode, reclamationDate, finishDate`;
  - `orderby id`.
  
  It credits through `15|13:<entry>:<line>`. The `ChainDoc` for a reclamation sets `docStatus` to `open` while `finishDate` is empty.
  
  `// unverified (hera)` on the SO BaseType value, `BaseLineNumber` = LineNum, `baseObjType` strings, and open = empty `finishDate`.
- `furthestOf(docs) → { furthest: FurthestStep | null; reclamation: ChainDoc | null }`. Rank by `FIXED_STEPS` order without `reclamation`; `Workorder` → `in_production`. `reclamation` = the latest open one.
- `advanceSapSteps(tenantId, fence, userId?)`:
  - Walk set: configurations with a quotation in the connected company whose `coalesce(sap_step_at, quoted_at)` is within 12 months, plus every one on `reclamation`, whatever its step (`// ponytail: 12-month window`).
  - Beas: passes `{ beas: c.beas }` when `sap_connection.beas` is set and any walked pipeline holds a Beas step.
  - Per configuration:
    - an open reclamation → `enterFixed("reclamation", doc)`;
    - on `reclamation` with none open → `enterFixed({dropTo: furthest.step}, doc)`;
    - else `enterFixed(furthest.step, doc)`.
- `config-timeline.ts` documents: Beas docs in the chain, drawn without a link; fenced by `cardCode` like SAP's.

- [ ] **Step 1: Write the failing tests** (doc-chain + an `advanceSapSteps` integration in `portal-journey.test.ts`):
  - A's reclamation on A's delivery line does not move B on the same quotation.
  - Beas off → no Beas read (the mock counts `/beas/request` calls).
  - Open reclamation → `reclamation`; finished → back to the furthest step.
  - An invoice raised during a reclamation leaves it on `reclamation`, and closing drops it to `invoiced` with one `moved` event by `sap`.
  - An order on a Lost configuration enters `ordered`.
  - An invoiced configuration within 12 months is still walked.
  - `furthestOf` ranks `Workorder` between Orders and DeliveryNotes.
- [ ] **Step 2: Run** `bun test apps/server/test/doc-chain.test.ts apps/server/test/portal-journey.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS. Then the full server suite: baseline failures only.
- [ ] **Step 5: Commit** `feat(server): Beas work orders and reclamations move configurations`

### Task 7: The live hera check (read-only)

**Files:** none committed but the `// unverified (hera)` comments, rewritten as `verified on hera 2026-11-xx` with the observed values, or the code fixed to them.

- [ ] **Step 1:** With the `live-b1-probe` recipe (memory), GET on hera's Beas service:
  - `WorkorderPos?$top=3&$orderby=DocEntry desc&$select=BaseType,BaseDocEntry,BaseLineNumber`;
  - `Reclamation?$top=3&$orderby=id desc&$select=status,baseObjType,baseDocEntry,baseLineNum,finishDate`.
  
  Compare with a sales order's `DocumentLines/LineNum`.
- [ ] **Step 2:** Fix the SO `BaseType` literal, the `baseObjType` type and the open rule if they differ. Re-run Task 6's tests.
- [ ] **Step 3: Commit** `fix(server): Beas base fields as hera has them`

### Task 8: `pipelines.ts` — the only writer of pipelines

**Files:**
- Create: `apps/server/src/pipelines.ts`, `apps/server/src/orpc/routers/pipelines.ts` (mounted in the internal router as `pipelines`), `apps/server/test/pipelines.test.ts`

**Interfaces — Produces:**
- `seedPipelines(tenantId)`.
- `pipelines.list` (userProcedure) → `{ id, name, kind, defaultFor, steps, counts: Record<step, number> }[]`.
- `pipelines.get({id})`.
- `pipelines.save({ id?, name, defaultFor, steps })` (adminProcedure). It refuses with every problem at once: `pipelineProblems`, plus the in-use rules under a row lock against the current counts per step:
  - a step in use may not be removed, change its turn, or move across a fixed step;
  - the first step may not change while configurations sit on it;
  - a custom key never changes.
  
  Setting `defaultFor` takes it from the pipeline holding it, in the same transaction.
- `pipelines.remove({id})`: refused while a configuration uses it, or while it is a default.

- [ ] **Step 1: Write the failing tests.** Each in-use refusal names the step and its count. A save with two problems lists both. A default moves atomically. Remove is refused when used. A non-admin gets FORBIDDEN. A workspace has Requests and Quotes after `afterCreateOrganization`.
- [ ] **Step 2: Run** `bun test apps/server/test/pipelines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): pipelines — save, defaults, in-use checks`

### Task 9: `projects.ts` — folders

**Files:**
- Create: `apps/server/src/projects.ts`, `apps/server/src/orpc/routers/projects.ts` (mounted as `projects`), `apps/server/test/projects.test.ts`

**Interfaces — Produces:**
- `assertFilable(tx, tenantId, projectId, configIds)`: a project with a `cardCode` refuses a configuration whose `customer.cardCode` differs (`PROJECT_OTHER_CUSTOMER`).
- `projects.rows` (ListPageZ; fields `name, cardName, count, mine, updatedAt`).
- `projects.get({id}) → { project, configurations: { id, name, stepView, value, updatedAt }[] }`.
- `projects.create({ name, cardCode?, cardName?, configIds? })`.
- `projects.update({ id, name?, customer? })`: setting a customer refuses while the project holds another's.
- `projects.remove({id})`: the folder only; the configurations stay, unfiled.
- `projects.add({ id, configIds })`, `projects.unfile({ configIds })`.

All `userProcedure`. No events written. A client's private draft can never be filed (`staffVisible`).

- [ ] **Step 1: Write the failing tests.** The customer rule both ways. Delete leaves the configurations with `project_id` null. A foreign tenant's id → NOT_FOUND. `createConfiguration` with `projectId` files it.
- [ ] **Step 2: Run**, **Step 3: Implement**, **Step 4: Run** (PASS), **Step 5: Commit** `feat(server): project folders`

### Task 10: Staff app — steps on every page, Move to, the board

**Files:**
- Modify:
  - `packages/ui/src/timeline/projectStatus.ts` → `stepView.ts` (`StepTag`, `stepLabel(view, t)`)
  - `packages/ui/src/timeline/ProjectStatus.tsx` → `StepTag.tsx`
  - `packages/ui/src/timeline/{ProjectTimeline.tsx,chapters.ts}`: chapters by `moved` events' `to` index in `journey.labels`; the step events become `moved` with `by:"sap"`
  - `packages/ui/src/journey/{JourneyBar.tsx,ring.ts}`: labels and icons per step, from the pipeline. Icon: fixed step → `sales-quote | sales-order | factory | shipping-status | receipt | alert`; custom → `paper-plane` (client turn) / `inspection` (staff turn); won → `accept`
  - `packages/ui/src/project/ProjectOverview.tsx`
  - App: `apps/app/src/components/configurator/{ConfigProcessPage,RequestOverview,ProcessFooter,configMessages,runView,copyToQuote}.tsx|ts`, `apps/app/src/routes/$slug/{configs/index,requests/index,index}.tsx`, `apps/app/src/assistant/{ChatView.tsx,cards/data.ts,replies.ts}`
  - i18n: the three bundles of `packages/ui` and `apps/app`
- Create: `apps/app/src/components/board/Board.tsx`, `apps/app/src/components/board/MoveMenu.tsx`

**Interfaces — Consumes:** `configs.get`'s `pipeline/step/moves/canEdit/canQuote/project`; the rows' `stepView`; `configs.move`; `StepState`; `journeyOf`'s `Next`.
**Decisions:**
- **Moves:**
  - The footer's request decisions (Accept / Send back / Decline) become the configuration's `moves`, drawn as buttons in the footer.
  - The current step's next custom step is Emphasized. Other targets go behind a "Move to ▾" `Menu`.
  - A move that today asked a note (to a client step, or to a lost step) asks one with `promptNote`.
  - Reopen is the move out of `quoted` back to a custom step before it, in the title's actions as today.
  - The step's `criteria` show under the title as a `Text` list.
  - The progress is the active steps (`JourneyBar` with the pipeline's labels).
  - The project, when filed, is a `Link` in the subheader.
  - `staffWritable` is gone: `locked = !view.canEdit`.
- **Lists:**
  - Columns: Name, Customer, Project, Pipeline, Step (`StepTag`), Assignee (requests), Value, In step ("12 d", "⚠" when `stalled`), Updated.
  - Filters: Step (free tokens), Outcome, Turn, Stalled.
  - The configs list gets **Add to project** for selected rows: a `SelectDialog` over `projects.rows` plus "New project…" asking a name.
- **Board:**
  - Each list has a `SegmentedButton` List | Board in its header (`?view=board`).
  - The board picks a pipeline (`Select`, the list's default preselected) and reads `configs.rows`/`requests.rows` with `filter pipeline eq <id>`, top 500 (`// ponytail: 500 cards`). It calls `configs.progress` for the cards shown.
  - Columns are the pipeline's active non-lost steps, then the lost ones. Each card is a `Card` with `CardHeader` (name, customer, value · days, ⚠ stalled) and a `MoveMenu` built from `movesFor` (computed client-side with the row's `ConfigState` fields, which the rows expose: `portal`, `clientPrivate`, `enteredBy`, `enteredFrom`). Fixed columns have no menu.
- **New configuration:**
  - The General form gets a Pipeline `Select` (config pipelines, the internal default preselected).
  - A `?project=<id>` search param files it there (`createConfiguration`'s `projectId`).

- [ ] **Step 1:** `bunx tsc -p packages/ui/tsconfig.json --noEmit` and `bun --cwd apps/app build`, driven to clean.
- [ ] **Step 2:** `bun run test:ui` and `bun test apps/app`, with `chapters.test.ts`, `configMessages.test.ts`, `cards/data.test.ts` and `replies.test.ts` rewritten to steps. Expected: PASS.
- [ ] **Step 3:** Headless browser check (memory: `headless-browser-probe`) against `bun run dev` with a test tenant. The configs list shows Step and In step; the board shows columns; Move to on a request moves it and the list refetches. Then stop any server you started.
- [ ] **Step 4: Commit** `feat(app): steps, Move to and the board`

### Task 11: Staff app — Projects pages

**Files:**
- Create: `apps/app/src/routes/$slug/projects/index.tsx`, `apps/app/src/routes/$slug/projects/$id.tsx`
- Modify: the side navigation (`AppShell.tsx`): Projects under Configurations; the app bundles

**Decisions:**
- The list is a local `ListReport` over `projects.rows` (Name, Customer, Configurations, Updated; system views All · Mine).
- Each project page is an `ObjectPage`:
  - The header has the name and customer, editable with the explicit Save of `useObjectRecord`: the customer through the BusinessPartners CFL.
  - One section holds a table of the configurations (Name, `StepTag`, Value, Updated), with toolbar actions:
    - *New configuration*: `/configs/new?project=<id>`;
    - *Add existing*: a `SelectDialog` over `configs.rows`, filtered by `cardCode` when set;
    - *Remove*;
    - *Copy to → Quotation*: the existing `copyToQuote` with the selected ids.

- [ ] **Step 1:** `bun --cwd apps/app build`, driven to clean.
- [ ] **Step 2:** Browser check: create a project with a customer, add a configuration of another customer (refused, message shown), remove one, delete the project (its configurations remain on the configs list).
- [ ] **Step 3: Commit** `feat(app): project folders`

### Task 12: Settings → Pipelines, the canvas

**Files:**
- Create:
  - `apps/app/src/components/settings/PipelinesTab.tsx` (the list)
  - `apps/app/src/routes/$slug/pipelines/$id.tsx` (one pipeline's page; admin-guarded like Settings' admin tabs)
  - `apps/app/src/components/pipeline/{Canvas.tsx,Node.tsx,Lines.tsx,StepSettings.tsx,layout.ts,layout.test.ts}`
- Modify: `apps/app/src/routes/$slug/settings.tsx` (`TABS` gains `pipelines`), the app bundles

**Interfaces — Consumes:** `pipelines.list/get/save/remove`, `pipelineProblems`, `canDrop`, `applyMove`, `newStepKey`, `FIXED_STEPS`, `sap.status`' `services.beas`.
**Decisions** (spec §5.7's canvas; the geometry is ours):
- **Page:** an `ObjectPage` with `useObjectRecord`. Its record is `{ name, defaultFor, steps }`, `validate` = `pipelineProblems` mapped to `<stepKey>:<field>`, shown by `PageMessages`. Save = `pipelines.save`; a server refusal's problems become record messages.
- **`layout.ts`** (pure, tested): `layoutOf(steps, beas) → { main: {key, col}[], lost: {key, col}[], reclamation: {key, col, joins: string[]} | null }`.
  - The main chain is the non-lost steps without `reclamation`, columns 0…n.
  - Lost steps sit in row 1, columns 0….
  - `reclamation` sits in row 1 under the midpoint of `delivered`/`invoiced` and joins both.
  - Inactive (Beas off) steps keep their place, `dimmed: true`.
- **Canvas:** a scrolling `div` with a `radial-gradient` dot ground in `var(--sapContent_ForegroundBorderColor)`. Nodes are absolutely positioned on a 13rem × 7rem grid. `Lines.tsx` is one `<svg>` under them, with paths from the nodes' boxes measured by `ResizeObserver`, an arrowhead `marker`, and dashed lines for lost and reclamation joins. A "+" `Button` (icon `add`) sits at each main-chain line's midpoint; its `Menu` offers Custom step, Won, Lost, and the fixed steps `canDrop`/catalog order allow there (the Beas ones only with Beas).
- **Node:** a `Card` + `CardHeader`:
  - title = label or translated key; subtitle = turn · outcome;
  - `avatar` slot `Icon`; `Tag`s for stalled-after and "needs Beas";
  - an `action` "…" `Button` → `Menu` (Move left, Move right, Delete; a fixed node: Delete only);
  - selected or with a Negative problem: outlined in `--sapSelectedColor` / `--sapErrorBorderColor`.
  
  Custom nodes are draggable (HTML5 drag, `canDrop` gates `dragover`, `applyMove` on drop). Keyboard: `role="list"`; ←/→ focus; Alt+←/→ move; Enter selects; Delete removes.
- **StepSettings:** a `FlexibleColumnLayout` second column with a `Form`:
  - Name `Input`, showing the translated name as placeholder for a seeded step;
  - Turn `SegmentedButton`; Outcome `Select`; Editable `Switch`;
  - Stalled after `StepInput` (empty = never, `min 1`, no `valuePrecision`: memory `ui5-stepinput-precision`);
  - Passed when `MultiInput` with tokens.
  
  A fixed node shows, read-only, its entering document and base link (text keys `PIPELINE_FIXED_<KEY>`).
- **The tab** lists pipelines (Name, Default for, Steps, Configurations) with *New pipeline*, which opens the page with Quotes' steps as a start. *Delete* is refused by the server while in use.

- [ ] **Step 1: Write the failing test** `layout.test.ts`: Requests with Beas → reclamation joins `delivered`+`invoiced`, Declined in the lost row; without Beas → the Beas nodes dimmed, same columns.
- [ ] **Step 2: Run** `bun test apps/app/src/components/pipeline/layout.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and `bun --cwd apps/app build` until clean.
- [ ] **Step 4:** Browser check:
  - Add a custom step between In review and Quoted and save; it appears on the board.
  - Drag Accepted before Quoted; `canDrop` lets it.
  - Rename Submitted, then delete a step in use: the save is refused, with the message on the node.
  - Keyboard Alt+→ moves a node.
- [ ] **Step 5: Commit** `feat(app): Settings → Pipelines canvas`

### Task 13: The portal onto steps

**Files:**
- Modify: `apps/portal/src/routes/$slug/{index,projects/index,projects/$id,projects/$id_.configuration}.tsx`, `apps/portal/src/components/Journey.tsx`, the portal bundles

**Decisions:**
- The project page's actions come from the payload's `moves`:
  - a forward move from a client step = *Submit* (or *Resubmit* when `changesRequested`);
  - undo = *Withdraw*;
  - forward from `quoted` = *Accept quote*; back from `quoted` = *Decline quote* (asks a note).
  
  Each calls `projects.move`. Labels stay today's words.
- `changesRequested` drives the "Changes requested" strip.
- The journey is the pipeline's labels. The home tiles link with `next`, as today.
- Editing follows `canEdit`.

- [ ] **Step 1:** `bun --cwd apps/portal build`, driven to clean.
- [ ] **Step 2:** Browser check on the portal (:5180) with `seed:portal`: create, submit, withdraw, resubmit after a staff send-back, accept a quote.
- [ ] **Step 3: Commit** `feat(portal): requests move on their pipeline`

### Task 14: Docs, dev data, final gate

**Files:**
- Modify: `CLAUDE.md` (the "Portal projects" paragraph, `project-lifecycle.ts` → `lifecycle.ts`, the status wording, the new `pipelines.ts`/`projects.ts` writers, the Beas hops in "doc-chain"), `docs/*.md` where they name statuses

- [ ] **Step 1:** Apply `0030_pipelines.sql` to the dev database. Dev has no journal (built by push), so run the file's statements in one transaction with a bun script. Then `bun run db:push` shows no diff.
- [ ] **Step 2:** Gates:
  - `bunx tsc --noEmit -p` for each of `packages/{b1,config-engine,db,ui}` and `apps/{server,app,portal,admin}`;
  - `bun --cwd apps/app build`, `bun --cwd apps/portal build`;
  - `bun test apps/server/test packages apps/app` (baseline failures only).
- [ ] **Step 3:** `grep -rn "configProject\|PROJECT_STATUSES\|SAP_STEPS\|quoteResponse\|internalVisible\|writableBy\|staffWritable\|project-lifecycle\|transition(" apps packages scripts` returns nothing outside migrations.
- [ ] **Step 4: Commit** `docs: pipelines on configurations`
