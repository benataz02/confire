# No Quotation Table Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Drop the `quotation` table: SAP quotations are keyed by DocEntry everywhere, the portal request keeps
its full lifecycle and timeline after posting, and the assistant's auto mode goes.

**Architecture:** The lifecycle machinery that runs on `quotation` rows today (`lifecycle.ts` writers, `walk.ts`,
`@confire/db/lifecycle` rules) is retargeted to `request` rows. Every consumer of `quotation` either reads SAP live
by DocEntry or reads the request posted as that DocEntry. Auto mode is deleted independently, first.

**Tech Stack:** Bun, Drizzle (Postgres 19), oRPC v2 (load the `orpc` skill before touching procedures), React +
UI5 web components, TanStack Query/Router.

**Spec:** `docs/superpowers/specs/2026-12-11-no-quotation-table-design.md` (read it whole before Task 1).

## Global Constraints

- Work in a Herdr worktree: `confire-wt claude no-quotation-table`, then `EnterWorktree` with
  `path: ~/.herdr/worktrees/confire/no-quotation-table`. Never `git worktree add`; never run `confire-wt dev`/`new`
  or a second `bun run dev`.
- Precondition: the founder's uncommitted assistant work on `main` (`auto.ts`, `tools.ts`, `pages.ts`,
  `ChatView.tsx` …) is committed before the worktree is cut. If it is not, stop and ask.
- Never commit on `main` (a commit there deploys).
- Request statuses, exactly: `draft` · `submitted` · `quoted` · `accepted` · `declined` · `ordered` ·
  `in_production` · `delivered` · `invoiced` · `reclamation` (overlay). `private` is renamed `draft`.
- `lifecycle/lifecycle.ts` is the only writer of `request.status`, `quotation_event` and timeline `quotation_file`.
- No column on any table copies a SAP quotation field. A DocEntry + company pair is a pointer and is allowed.
- **The portal fence holds on write too.** A request's history always shows to its customer, so nothing from SAP
  lands on it unless it is that customer's: the walk credits only chain documents whose `cardCode` is the
  request's `card_code`, and skips a request whose SAP quotation's live CardCode (`quotationChain`'s `heads`) is
  another's; `document_sent` lands only when the sent document's CardCode is the request's; a SAP quotation row
  joins a request (portal list, redirect) only when the request's `card_code` is the seat's. Today's timeline
  shows a customer "of the documents only its own CardCode's" (`quotations/timeline.ts`); this keeps that rule.
- **Exports outlive their importers.** Bun refuses to load a module that imports a missing export
  (`SyntaxError: Export named … not found`), type-checked or not, and the test harness imports `sap/b1.ts`, which
  imports `quotation`. So a task deletes an export only once nothing imports it (grep first); what is left goes in
  Task 9 (`bun run dead`). "Retired" below means exactly that.
- Schema changes: edit `packages/db/src/schema/*.ts`, then `bun run db:test` (a `push --force` to the test
  database; no migration needed for tests). The quotation change ships as **one** migration, generated in Task 6
  once the `quotation` table and every `quotation_id` column are gone from the schema; Task 1's is its own.
- `confire_test` (like `confire`) is shared by every worktree: after a `db:test` here, `bun test` on `main` fails
  until it reruns `db:test`. Say so in the handoff.
- Gates per task: the named `bun test <paths>` from the repo root. At the end of Tasks 6, 7, 8:
  `bunx tsc -p <project>/tsconfig.json --noEmit` for every project it touched
  (`packages/db`, `packages/ui`, `apps/server`, `apps/app`, `apps/portal`). Task 9: all of them, `bun test`,
  `bun run dead`, `bun --cwd apps/app build`, `bun --cwd apps/portal build`.
- i18n: every key added or removed in all three locales (en/es/eu); Basque compounds without hyphens.
- Comments explain why; `ponytail:` marks a deliberate shortcut with its ceiling.

## Review Focus

1. A portal customer opening a quoted request whose SAP quotation's CardCode was changed after posting: the
   request and its timeline show, the SAP part (quotation, chain) does not, and nothing SAP did for the new
   customer reaches the old one's timeline or mail (the walk moves nothing; a sent order records nothing). Tests in
   Tasks 4, 5 and 6.
2. A post retried with the same `commandId` for a request (lost answer): the second call answers the same
   `docEntry`; the request is `quoted` once, one `moved` event, configurations linked once. Test in Task 4.
3. The walk on open with the agent down or in another company: the page answers, the status stays, `progress`
   reports the failure without throwing from `get`. Test in Task 5.
4. A copy that succeeds in SAP while advancing the request fails: the copy still answers success. Already true:
   `stepAfterCopy` runs in `background()` (`entity-write.ts:331`), which catches and logs. Keep it there; no test.
5. A second answer from a stale page (customer accepts, staff then declines): `CONFLICT` with
   `QUOTE_ALREADY_ANSWERED`. Test in Task 3.

---

### Task 1: Remove the assistant's auto mode

Independent of the rest; its own commit.

**Files:**
- Delete: `apps/server/src/assistant/auto.ts`
- Modify: `apps/server/src/assistant/route.ts` (the `Taint`, `chatHasClientContent`, `readsClientContent`,
  `clientContent` metadata), `apps/server/src/assistant/tools.ts` (`Taint`, the auto branch of SAP writes),
  `apps/server/src/assistant/router.ts` (`status.autoWrite`), `apps/server/src/entities/b1-router.ts` (auto branch),
  `packages/db/src/schema/assistant.ts` (drop `b1AutoWrite`), `apps/app/src/features/assistant/ChatView.tsx`
  (toggle, `AUTO_WRITE_KEY`), `apps/app/src/features/settings/AssistantSettings.tsx` (switch), the settings
  procedure that saves `b1AutoWrite`, i18n keys of both, `docs/superpowers/specs/2026-11-02-b1-tools-design.md`
  §5.3 (mark superseded), `CLAUDE.md` Assistant bullet ("SAP writes are proposals unless auto mode…" → "SAP writes
  are proposals"), `scripts/architecture.test.ts` (delete `"assistant <-> entities"` from `TWO_WAY`: `b1-router.ts`'
  import of `auto.ts` is the only `entities → assistant` edge, and the ratchet fails on a pair that goes away too).
- Test: `apps/server/src/assistant/assistant-tools.test.ts`, `apps/server/src/entities/b1-tools.test.ts`,
  `scripts/architecture.test.ts`

**Interfaces:**
- Produces: `chatTools(...)` without `taint`; `assistant.status` without `autoWrite`.

- [ ] **Step 1:** Replace the auto-mode tests with one: `test("an assistant b1.write always answers a proposal, nothing posted")`, asserting the answer is a proposal and the mock agent's store is unchanged, with the user's `assistant:autoWrite` state set to `true` beforehand (it must be ignored; the workspace switch is a column this task drops, so the test does not set it). Delete tests of the client-content taint.
- [ ] **Step 2:** No red run: the test could only fail with the workspace switch on, the column this task drops. It
  guards the removal from here on.
- [ ] **Step 3:** Delete auto mode and the taint everywhere listed; drop the column; `bun run db:generate` (this task's own migration), `bun run db:test`.
- [ ] **Step 4:** Rerun the step 2 command and `bun test scripts/architecture.test.ts`: PASS. `bunx tsc` for `apps/server`, `apps/app`, `packages/db`: clean.
- [ ] **Step 5:** Commit `refactor(assistant): auto mode removed; every SAP write is a proposal`.

### Task 2: The request lifecycle rules (`@confire/db/lifecycle`)

**Files:**
- Modify: `packages/db/src/lifecycle.ts`
- Test: `packages/db/src/lifecycle.test.ts`

**Interfaces:**
- Produces:
  - `REQUEST_STATUSES` (the ten keys above, in that order), `type RequestStatus`.
  - `type FixedStepKey = "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation"` (`quoted` is
    entered by posting only, no longer by `fixedTarget`); `FIXED_STEPS` without `quoted`.
  - `LIFECYCLE: readonly Step[]` over every status after `submitted` (`quoted`, `accepted`, the fixed ones,
    `declined`); `lifecycleOf({ beas, at })`, `stepInfo`, `stepState`, `stepColor` unchanged in shape.
    `stepState("quoted")` stays `Positive` as today: `quoted` is no longer `fixed`, so the rule must say it (else its
    `client` turn makes it `Critical`).
  - `type RequestState = { status: RequestStatus; submitted: { since: boolean } | null; answered: boolean }`
    (`answered`: the move into `accepted`/`declined` from `quoted` was the customer's or staff's answer).
  - `answersFor(s: RequestState): ("accepted" | "declined")[]`: both while `quoted`, none otherwise.
  - `fixedTarget(lc, status, key)`: as today; from `quoted`, `accepted` or `declined` any fixed key; from a fixed one
    only forward; `reclamation` overlay and `{ dropTo }` unchanged. Never from `draft` or `submitted`.
  - `canEditRequest`, `canSubmit`, `canWithdraw`, `canDecline` with `private` → `draft`.
  - `requestStepView(status)`: one view for every status (key, state, colour) via `stepState`/`stepColor`; `draft`
    `None`, `submitted` `Information`.
  - Retired (still imported by the server, `apps/app` `documents.tsx` and the portal until Tasks 3–7):
    `QuotationState`, `SAP_MADE`, `movesFor`, `allowedMove`. Leave them in place.

- [ ] **Step 1:** Rewrite `lifecycle.test.ts` to the new rules. Must include: `fixedTarget(lc, "submitted", "ordered") === null`; `fixedTarget(lc, "declined", "ordered") === "ordered"`; `fixedTarget(lc, "delivered", "ordered") === null`; `fixedTarget(lc, "reclamation", { dropTo: "delivered" }) === "delivered"`; `answersFor({ status: "quoted", … })` equals `["accepted", "declined"]`; `answersFor` of `accepted` is `[]`; `canWithdraw` only from `submitted` with `since: false`; `lifecycleOf({ beas: false })` has no `in_production`/`reclamation` unless `at` is one.
- [ ] **Step 2:** `bun test packages/db/src/lifecycle.test.ts`: FAIL.
- [ ] **Step 3:** Implement the interfaces above in `packages/db/src/lifecycle.ts`.
- [ ] **Step 4:** Rerun: PASS.
- [ ] **Step 5:** Commit `refactor(db): the lifecycle is the request's`.

### Task 3: The request's columns and the lifecycle writer on requests

From here `apps/server` does not type-check until Task 6; run tests per file. No migration yet (Task 6).

**Files:**
- Modify: `packages/db/src/schema/quotation.ts` (`request` columns; `quotation` and the `quotation_id` columns
  stay until Task 6), `packages/db/src/schema/configurator.ts` (add `b1DocEntry`, `b1Company` beside
  `quotationId`; index on `(tenant_id, b1_company, b1_doc_entry)`), `packages/db/src/schema/crm.ts`
  (`dealQuotation`), `apps/server/src/lifecycle/lifecycle.ts`, `apps/server/src/lifecycle/lifecycle-sql.ts`,
  `apps/server/test/harness.ts`
- Test: `apps/server/src/lifecycle/lifecycle.test.ts`

**Interfaces:**
- Produces:
  - `request`: `b1DocEntry integer`, `b1Company text` (null until posted; check both null or both set),
    unique `(tenant_id, b1_company, b1_doc_entry)` where `b1_doc_entry is not null`, `quotedAt timestamptz`,
    `statusAt timestamptz not null default now()`, `sapStatusAt date`. Status default `'draft'`.
  - `dealQuotation`: `{ tenantId, dealId, b1Company, b1DocEntry }`, PK `(tenant_id, b1_company, b1_doc_entry)`
    (replaced now: `linkQuotation` follows in Task 4, the CRM reads in Task 6).
  - `lifecycle.ts`:
    - `type On = { requestId: string }`; the `{ quotationId }` form is retired (timeline, files and document mail
      still pass it until Tasks 5–6).
    - `markPosted(tx: Tx, tenantId: string, requestId: string, posted: { company: string; docEntry: number;
      docNum: number | null; value: number; inputs: Record<string, ProjectInputs>; salesPersonCode: number | null },
      userId: string): Promise<string>`: in the caller's transaction; `submitted → quoted` (else `CONFLICT`
      `REQUEST_POSTED`), sets the pointer, `quotedAt`, `salesPersonCode`, revises blocks against the submit's frozen
      inputs, appends `moved` (payload `QuotedPayload`, `by: "staff"`); returns the event id (the caller notifies
      after commit with `notifyInBackground`).
    - `answer(tenantId: string, requestId: string, to: "accepted" | "declined", actor: Actor, note?: string | null):
      Promise<{ eventId: string }>`: fenced; `answersFor` decides; a stale second answer is `CONFLICT`
      `QUOTE_ALREADY_ANSWERED`, any other refusal `CONFLICT` `QUOTATION_MOVED_ON`.
    - `enterFixed(tenantId: string, requestId: string, key: FixedStepKey | { dropTo: FixedStepKey },
      doc: SapStepPayload, userId: string | null): Promise<boolean>`: as today on the request row; writes `status`,
      `statusAt`, `sapStatusAt` (the later date kept on a drop back).
    - `decline` stays (`submitted → declined`); `submit`/`withdraw`/`createRequest` use `draft`.
    - Retired (their importers go in Tasks 4–6): `adoptPosted`, `sidesOf`, `move`, `stateOf`, `QuotationRow`,
      `listFieldsOf`, `ListFields`, `fenced` (quotation form).
  - `harness.ts`: `makeQuotation` retired; `makeRequest(tenantId, o)` accepts `status`, `b1DocEntry`, `b1Company`
    (default `TEST_COMPANY` when `b1DocEntry` is given), `salesPersonCode`.

- [ ] **Step 1:** Rewrite `lifecycle.test.ts`: drop side/adoptPosted/listFieldsOf tests; `private` → `draft`. Add:
  - `test("posting moves a submitted request to quoted and keeps it, its events and files")`: `markPosted` inside
    `db.transaction`; the request row still exists with `status: "quoted"`, `b1DocEntry`, `b1Company: TEST_COMPANY`;
    its earlier events still have its `requestId`; a second `markPosted` is `CONFLICT`.
  - `test("the customer answers a quoted request once")`: client `answer(..., "accepted")` → `accepted`; staff
    `answer(..., "declined")` after it → `CONFLICT` with message `t("QUOTE_ALREADY_ANSWERED")` (Review Focus 5).
  - `test("a document moves a posted request forward only")`: `enterFixed(..., "ordered", doc, null)` from
    `accepted` → `ordered`, `sapStatusAt` = the doc date; `enterFixed(..., "ordered", …)` again → `false`.
- [ ] **Step 2:** `bun run db:test`. Run `bun test apps/server/src/lifecycle/lifecycle.test.ts`: FAIL.
- [ ] **Step 3:** Implement the `lifecycle.ts`, `lifecycle-sql.ts` (mirror the rules over `request.status`) and harness changes.
- [ ] **Step 4:** Rerun: PASS.
- [ ] **Step 5:** Commit `refactor(lifecycle): the request keeps its lifecycle after posting`.

### Task 4: Posting, the walk and the copy trigger

**Files:**
- Modify: `apps/server/src/quotations/post.ts`, `apps/server/src/lifecycle/walk.ts`,
  `apps/server/src/entities/entity-write.ts` (`stepAfterCopy`, ~352), `apps/server/src/configurator/config-project.ts`
  (`writableConfig`, `Writable`, `ownedBy` and its caller at ~370), `apps/server/src/quotations/duplicate.ts`,
  `apps/server/src/portal/orpc/blocks.ts` (`queryPage`'s `coalesce`, ~167), `apps/server/src/crm/deals.ts`
  (`linkQuotation` only)
- Test: `apps/server/src/quotations/post.test.ts`, `apps/server/src/lifecycle/walk.test.ts`,
  `apps/server/src/quotations/duplicate.test.ts`

**Interfaces:**
- Consumes: `markPosted`, `enterFixed` (Task 3); `fixedTarget`, `lifecycleOf` (Task 2).
- Produces:
  - `postQuotation(...)` returns `{ docEntry: number; docNum: number | null; mail: MailAnswer }`; with `requestId`
    it links configurations (`b1DocEntry`/`b1Company`, frozen figures) and calls `markPosted` in one transaction;
    without, it links configurations only. `dealId` links via `linkQuotation(tenantId, dealId, company, docEntry)`.
  - A retry of a request's post: today's `status !== "submitted"` check runs before `foundByKey`, so a retry after a
    lost answer would get `REQUEST_POSTED`. A request already `quoted` whose `(b1Company, b1DocEntry)` is the
    document `foundByKey(commandId)` finds answers `{ docEntry, docNum, mail: null }` and writes nothing; any other
    non-`submitted` request stays `CONFLICT` `REQUEST_POSTED`.
  - Postable: `b1DocEntry is null and cardCode is null and (requestId is null or = the posted request)`. An update's
    "mine": `b1Company = ctx.companyDb and b1DocEntry = input.docEntry` (a DocEntry means nothing in another
    company), or a staff draft.
  - `walk.ts`: `advanceRequests(tenantId: string, requestIds: string[], credit: { userId: string; entity:
    ChainEntity } | null = null): Promise<{ changed: number; due: Record<string, string> }>` (today's
    `advanceSapSteps` over posted requests; no list-field refresh). The CardCode fence (Global Constraints): a
    request whose root's `heads` CardCode is not its `card_code` is skipped; `furthestOf` and the reclamation read
    only chain documents with `cardCode === request.cardCode`. `requestsPostedAs(tenantId: string, company: string,
    docEntries: number[]): Promise<string[]>`. `sideFor`, `refreshListFields` retired (document mail and the
    quotation view still import them until Tasks 5–6).
  - `entity-write.ts`: `stepAfterCopy` becomes `quotationsBehind` → `requestsPostedAs` → `advanceRequests(...,
    credit)`, still run through `background()` (which already logs a failure and never fails the copy).
  - `config-project.ts`: `type Writable = { requestId: null } | { requestId: string; status: RequestStatus } |
    { posted: { company: string; docEntry: number } }`; `ownedBy` of `posted` matches that pointer (the request it
    keeps is not checked). `writableConfig`: posted (`b1DocEntry` set) is staff's with Write on Quotations, whatever
    its request's status; the portal never writes one (the `b1DocEntry` check comes before the `requestId` one).
  - Blocks fence (`queryPage`): `coalesce(request.card_code, configuration.card_code) = context.cardCode` (the
    `quotation` join goes).

- [ ] **Step 1:** Rewrite tests:
  - `post.test.ts`: a post with `requestId` leaves the request `quoted` with the DocEntry; its configuration has
    `b1DocEntry` and `quotedValue`. `test("a retried post of a request quotes it once")`: two `postQuotation`
    calls with one `commandId` both answer the same `docEntry` → one SAP document in the mock store, one `moved` to
    `quoted` (Review Focus 2). A staff post without `requestId` creates no request row.
  - `walk.test.ts`: the same scenarios on `makeRequest({ status: "quoted", b1DocEntry: 7 })`.
    `test("a copy advances the request it came from, by its maker")` (await `notificationsSettled()`: the copy's walk
    is in the background). `test("a walk credits only the request's customer's documents")`: the mock store's
    quotation 7 and its order carry `CardCode: "C2"`, the request is C1's → status stays `quoted`, no `moved` event
    (Review Focus 1).
  - `duplicate.test.ts`: `quotationId` fixtures → `b1DocEntry`.
- [ ] **Step 2:** `bun test apps/server/src/quotations/post.test.ts apps/server/src/lifecycle/walk.test.ts apps/server/src/quotations/duplicate.test.ts`: FAIL.
- [ ] **Step 3:** Implement the interfaces above.
- [ ] **Step 4:** Rerun: PASS.
- [ ] **Step 5:** Commit `feat(requests): posting keeps the request; copies and the walk move it`.

### Task 5: The read APIs by DocEntry and by request

**Files:**
- Modify: `apps/server/src/quotations/router.ts`, `apps/server/src/quotations/view.ts`,
  `apps/server/src/requests/router.ts`, `apps/server/src/requests/view.ts`, `apps/server/src/requests/fields.ts`,
  `apps/server/src/portal/orpc/requests.ts`, `apps/server/src/portal/orpc/quotations.ts`,
  `apps/server/src/portal/proof.ts`, `apps/server/src/entities/b1-router.ts`, `apps/server/src/entities/router.ts`,
  `apps/server/src/portal/orpc/router.ts`, `apps/server/src/orpc/router.ts`
- Move: `apps/server/src/quotations/timeline.ts` → `apps/server/src/requests/timeline.ts`, and its
  `timeline.test.ts` beside it (`bun scripts/move.ts` with a two-line map)
- Test: `apps/server/src/quotations/router.test.ts`, `apps/server/src/requests/requests.test.ts`,
  `apps/server/src/portal/portal-quotations.test.ts`, `apps/server/src/entities/b1-tools.test.ts`,
  `apps/server/src/quotations/timeline.test.ts` (moved beside it)

**Interfaces:**
- Consumes: `answer`, `advanceRequests` (Tasks 3–4).
- Produces:
  - Staff `quotations`: `rows` (SAP live, `Key` = DocEntry, no Confire filters), `documents({ docEntry })` (the live
    chain), `duplicate`, `post`, `update`, `priceLines`. Gone: `board`, `sync`, `get`, `move`, `moves`, `timeline`.
  - Staff `requests`: `rows` over every status except `draft`; `get` adds `docEntry: number | null` and
    `answers: ("accepted" | "declined")[]`; `answer({ id, to, note? })`; `progress({ id }) → { changed: boolean }`;
    `documents({ id })`; `decline`, `timeline.list`, `timeline.comment` as today.
  - Portal `requests`: the same `get`/`answer`/`progress`/`documents` for the seat's company; `rows` over every status.
    The SAP part (`documents`, the quotation read) only when `request.card_code` and SAP's live CardCode
    (`proof.ts`) both equal the seat's.
  - Portal `quotations`: `rows` SAP live for the CardCode, each with `requestId: string | null` and
    `status: RequestStatus | null` joined from `request` by `(b1_company, b1_doc_entry)` **and** `request.card_code =`
    the seat's (a quotation moved to this customer in SAP must not reveal another's request); `get` and `print`
    stay; `get` names the request to redirect to under the same join. Gone: `board`, `steps`, `answer`, `progress`,
    `timeline`.
  - `b1.read` / `entities.rows`: quotation rows carry no `QuotationId` / `Step`.
  - `timelineEvents(tenantId, { requestId }, actor, proven?)`, `requestDocuments(tenantId, requestId, actor)`.

- [ ] **Step 1:** Rewrite the listed tests to the interfaces. Add:
  - `test("a quoted request whose SAP CardCode changed hides its SAP part, not its history")`: request posted as
    DocEntry 40 for C1, mock store's quotation 40 with `CardCode: "C2"`; portal `get` answers the request and its
    events, `documents` answers `NOT_FOUND` (Review Focus 1). C2's portal `quotations.rows` lists quotation 40 with
    `requestId: null`.
  - `test("progress with the agent down answers, the status stays")`: stop the mock agent; `get` succeeds;
    `progress` rejects with `SERVICE_UNAVAILABLE` or `BAD_GATEWAY`; the status is unchanged (Review Focus 3).
  - `b1-tools.test.ts`: `b1.read` of `Quotations` has no `QuotationId`/`Step` property.
- [ ] **Step 2:** Run the listed tests: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Rerun: PASS.
- [ ] **Step 5:** Commit `refactor(quotations): SAP's by DocEntry; the request carries the rest`.

### Task 6: The other consumers, the migration, and the server gate

**Files:**
- Modify: `apps/server/src/notifications/notify.ts`, `apps/server/src/notifications/notifications.ts`,
  `apps/server/src/documents/document-mail.ts`, `apps/server/src/files/files.ts` (the upload route by quotation id,
  ~187), `apps/server/src/home/router.ts`, `apps/server/src/portal/orpc/home.ts`, `apps/server/src/reports/confire.ts`,
  `apps/server/src/crm/crm.ts`, `apps/server/src/crm/deals.ts`, `apps/server/src/crm/router.ts`,
  `apps/server/src/assistant/tools.ts`, `apps/server/src/assistant/pages.ts`, `apps/server/src/assistant/skills.ts`,
  `apps/server/src/assistant/threads.ts`, `apps/server/src/assistant/files.ts`,
  `apps/server/src/configurator/config-view.ts`, `apps/server/src/configurator/router.ts`,
  `apps/server/src/sap/b1.ts` (`adoptCompany`'s backfill of `quotation.b1Company`, ~53: delete it; a request's
  pointer always has its company), `apps/server/src/portal/staff-router.ts` (the logo check on
  `quotationFile.quotationId`, ~279 → `requestId`), every other `apps/server/src` file `bunx tsc` names; then the
  schema: `packages/db/src/schema/quotation.ts` (drop `quotation`; `quotationEvent.quotationId` and
  `quotationFile.quotationId` go; `quotationEvent.requestId` NOT NULL; `quotationFile.requestId` stays nullable for
  the logo), `packages/db/src/schema/configurator.ts` (`quotationId` goes), `packages/db/src/schema/index.ts`, the
  one migration under `packages/db/drizzle/`
- Test: `notify.test.ts`, `document-mail.test.ts`, `crm.test.ts`, `portal-files-home.test.ts`,
  `assistant-tools.test.ts`, `mcp.test.ts`, `configurator.test.ts`, `license-doors.test.ts`; then every server test
  (Step 4), among them `home.test.ts`, `reports.test.ts`, `license.test.ts`, `doc-chain.test.ts`,
  `portal-docs.test.ts`, `company-switch.test.ts`, `config-process.test.ts`, `assistant-router.test.ts`,
  `assistant-threads.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - Notifications keep their type ids (`quotation.client.quoted`, `.order`, `.production`, `.delivery`, `.invoice`,
    `quotation.client.moved` for an answer, `reclamation.opened`), built off request events, routed by
    `request.sales_person_code` and `request.card_code`; links `/Requests/<id>` in both apps.
  - `document-mail.ts`: `document_sent` + PDF on each request posted as a quotation behind the sent document
    (`quotationsBehind` → `requestsPostedAs`) whose `card_code` is the sent document's CardCode (the fence, Global
    Constraints); none otherwise; the mail goes either way.
  - The migration (`bun run db:generate` once the schema above is final, so one file holds Task 3's additions and
    these drops). `drizzle-kit` writes only DDL: add the data statements by hand, in this order, and read the file
    whole before committing:
    1. after `request.status` exists as today: `update request set status = 'draft' where status = 'private'`;
    2. after `configuration.b1_doc_entry`/`b1_company` are added and **before** `quotation_id` is dropped:
       `update configuration c set b1_doc_entry = q.b1_doc_entry, b1_company = q.b1_company from quotation q where
       c.quotation_id = q.id`;
    3. before `deal_quotation`'s new NOT NULL columns and key: `delete from deal_quotation`;
    4. before `quotation_event.request_id` turns NOT NULL: `delete from quotation_event where request_id is null`,
       and `delete from quotation_file where request_id is null and quotation_id is not null` (the logo has both
       null and stays);
    5. then the generated `DROP TABLE "quotation"`. Never `delete from quotation`: `configuration.quotation_id` is
       `ON DELETE CASCADE` and would take the configurations step 2 kept.
    `db:test` pushes and never runs it, so check it once on a scratch database (not `confire`/`confire_test`, both
    shared): create `confire_migcheck`, run every earlier migration file in order (Bun `SQL.unsafe` per file), insert
    one quotation with a configuration, an event, a file and a deal link, plus a `private` request, run the new
    file, and assert the configuration kept its row with `b1_doc_entry` set and the request reads `draft`; drop the
    database.
  - Home: staff `awaitingCustomer` = requests `quoted` (mine by `sales_person_code`), `accepted` = requests
    `accepted`; `myQuotedValue` removed. Portal home reads requests.
  - Reports: dataset `Requests` (Key, CardCode, CardName, SalesPersonCode, NumAtCard, status, statusAt, quotedAt,
    createdAt), gated by Quotations read; `Quotations` gone.
  - CRM: `link`/`unlink` input `{ id, docEntry: number }`; a deal's quotations read from SAP
    (`DocEntry in (…)`, capped at the existing list cap) with the linked request's status when there is one.
  - Assistant: tools `quotations_get`, `quotations_rows`, `timeline_list` gone (and from `READS`, skill lists,
    MCP exposure); `pages.ts` quotation paragraph rewritten without `QuotationId`/`Step`.

- [ ] **Step 1:** Rewrite the listed tests. Must include: `notify.test.ts` `test("a document on a posted request
  notifies its customer")` (order → one `quotation.client.order` in `devOutbox` after `notificationsSettled()`);
  `document-mail.test.ts` sending an order of a request-born quotation records `document_sent` on the request,
  of a staff-made one records nothing and still mails, and an order whose CardCode is not the request's records
  nothing on it (Review Focus 1); `assistant-tools.test.ts` the tool list has no
  `timeline_list`/`quotations_get`/`quotations_rows`.
- [ ] **Step 2:** Run the listed tests: FAIL.
- [ ] **Step 3:** Implement the consumers; then the schema drops, `bun run db:test`, `bun run db:generate`, the hand
  edits and the scratch check above; then `bunx tsc -p apps/server/tsconfig.json --noEmit` and
  `bunx tsc -p packages/db/tsconfig.json --noEmit` until clean.
- [ ] **Step 4:** `bun test apps/server packages scripts`: PASS (record any failure that also fails on `main` before Task 1 as pre-existing, with its name).
- [ ] **Step 5:** Commit `refactor(server): the quotation table dropped; notifications, mail, home, reports, CRM and the assistant off requests`.

### Task 7: Staff app

**Files:**
- Delete: `apps/app/src/features/docs/quotations/board/Board.tsx` (and `?view=board` wiring in
  `QuotationsList.tsx` / `quotations.tsx`)
- Modify: `apps/app/src/features/docs/quotations/quotations.tsx` (no Step column), `QuotationRecord.tsx` /
  `apps/app/src/features/docs/documents.tsx` (no `moves`, timeline, files), `apps/app/src/routes/$slug/Requests.index.tsx`
  and `Requests.$id.tsx` (every status; once quoted: the SAP quotation link, `requests.documents`, timeline,
  answer action; `requests.progress` on open, refetch `get` when `changed`), `apps/app/src/routes/$slug/index.tsx`
  and `features/assistant/cards/registry.tsx` (tiles → `/Requests?Status=quoted|accepted`),
  `apps/app/src/routes/$slug/crm/deals/$id.tsx` (by DocEntry), `features/configurator/ConfigProcessPage.tsx`
  (link `/Quotations/<DocEntry>`), `features/assistant/ChatView.tsx` (request timeline), `apps/app/src/freshness.ts`
  (+ its test), `packages/ui/src/files.ts` (`uploadFile`: the `{ quotationId }` form goes), staff i18n parts
  (`private` → `draft`, removed keys)
- Test: `apps/app/src/freshness.test.ts`, existing app tests that break

- [ ] **Step 1:** `bun --cwd apps/app build` and `bunx tsc -p apps/app/tsconfig.json --noEmit`: list errors.
- [ ] **Step 2:** Make the changes above until both are clean.
- [ ] **Step 3:** `bun test apps/app`: PASS.
- [ ] **Step 4:** Browser check, only with the user's go-ahead. The running stack serves `main` and the shared
  `confire` database, which cannot hold this branch's schema without a `db:push` that drops dev's `quotation` rows.
  Ask the user to run `confire-wt dev` in this worktree and to accept that push; if they decline, skip this step and
  list it in the handoff. Then: open `/Quotations`, a quotation, `/Requests`, a quoted request; check the walk
  request fires once on open and the page shows status, chain and timeline.
- [ ] **Step 5:** Commit `feat(app): requests carry the lifecycle; the quotations board removed`.

### Task 8: Portal

**Files:**
- Move: `apps/portal/src/features/quotations/Board.tsx` → `apps/portal/src/features/requests/Board.tsx`, a column per
  request status (from `lifecycleOf` + `draft`/`submitted`), fed by `requests.rows`
- Modify: `apps/portal/src/routes/$slug/Requests.index.tsx` (List | Board), `Requests.$id.tsx` (posted: SAP
  quotation live, `requests.documents`, timeline, Accept/Decline via `requests.answer`, `requests.progress` on
  open), `Quotations.index.tsx` (no Step column/filters; a row with `requestId` opens `/Requests/<id>`),
  `apps/portal/src/features/quotations/QuotationPage.tsx` (SAP-only; request-born redirects to the request),
  `apps/portal/src/routes/$slug/index.tsx` (tiles to `/Requests`), portal i18n, `packages/ui/src/timeline/*`
  where it names quotation steps
- Test: `apps/portal/src/features/quotations/quotation.test.ts`, `packages/ui` tests that break (`bun run test:ui`)

- [ ] **Step 1:** `bun --cwd apps/portal build`, `bunx tsc` for `apps/portal` and `packages/ui`: list errors.
- [ ] **Step 2:** Make the changes until clean.
- [ ] **Step 3:** `bun test apps/portal` and `bun run test:ui`: PASS.
- [ ] **Step 4:** With Task 7's stack running this worktree (else skip, and list it in the handoff): portal
  `:5180/<slug>/Requests`: board columns, a quoted request's page (Accept works once), `/Quotations/<DocEntry>` of a
  request-born quotation lands on its request.
- [ ] **Step 5:** Commit `feat(portal): the board and the lifecycle on requests`.

### Task 9: Cleanup, docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (single-writer table rows for `quotation.step`/list fields → request, and the request's
  `sales_person_code`: `requests.ts` off its header, and `markPosted` the posted value; Domain map Quotations,
  Lifecycle, Portal; Assistant), `docs/*.md` operator guides naming steps, the board or auto mode,
  `docs/superpowers/specs/2026-12-06-quotations-design.md` and `2026-12-08-requests-design.md` (a superseded note
  pointing at the new spec), `scripts/seed-demo.ts`, `scripts/assistant-eval.ts`, `scripts/perf/web/serve.ts`,
  `apps/site/scripts/shots.ts` fixtures, `scripts/architecture.test.ts` (shrink the mutual-import list if a pair
  disappeared)

- [ ] **Step 1:** `bun run dead`: remove what it lists that this change orphaned, the retired exports first
  (`QuotationState`, `SAP_MADE`, `movesFor`, `allowedMove`, `adoptPosted`, `sidesOf`, `move`, `stateOf`,
  `listFieldsOf`, `sideFor`, `refreshListFields`, `makeQuotation`, the `{ quotationId }` form of `On`), then
  `@confire/ui/timeline/stepView.ts` pieces and i18n keys. Grep each retired name: none may survive.
- [ ] **Step 2:** `grep -rn "quotationId\|QuotationId\|b1AutoWrite\|\"private\"" apps packages scripts --include=*.ts --include=*.tsx`:
  only unrelated hits remain (list them in the commit message if any).
- [ ] **Step 3:** Full gate: `bunx tsc` for `packages/{b1,config-engine,db,ui}` and `apps/{server,app,portal,admin}`;
  `bun --cwd apps/site astro sync && bunx tsc -p apps/site/tsconfig.json --noEmit`; `bun test`; `bun run dead` exit 0;
  `bun --cwd apps/app build`; `bun --cwd apps/portal build`.
- [ ] **Step 4:** Commit `docs: the request keeps the lifecycle; quotation table and auto mode gone`.
