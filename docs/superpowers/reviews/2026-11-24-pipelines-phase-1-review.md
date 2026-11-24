# Pipelines phase 1 — review

Date: 2026-11-24. Branch `pipelines` (14 commits over `main`). Spec:
`docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md` §5.1–§5.8; plan:
`docs/superpowers/plans/2026-11-23-pipelines-phase-1.md`.

Five read-only reviewers, one per slice: the pure rules (`@confire/db/pipeline`, `pipeline-sql.ts`), the
writers (`lifecycle.ts`, notify, quoting, the portal fence), migration 0030, the SAP/Beas chain, and the
pipeline/project servers with every phase-1 screen. All typechecks were clean and `pipeline.test.ts`
passed 55/55 before the fixes; what follows are the defects tests did not catch. Items marked ✔ were
re-read in the code by the reviewer of the reviews.

**One root mistake recurs**: a configuration's *current* step was judged against `activeSteps` (the
targets a workspace can reach) instead of the pipeline's full step list. Filtering targets is right;
filtering where a configuration already stands is not.

## 1. Must fix

| # | Where | Defect | Fix |
|---|---|---|---|
| 1 ✔ | `lifecycle.ts` enterFixed, `pipeline-sql.ts`, `journeyOf` | `sap_connection.beas` turning false (Beas service down, an agent re-set up) makes In production / Reclamation unknown steps: the forward-only guard is skipped, the next walk moves them **back** to Ordered / Delivered with events and client mail; the SQL rules return NULL, so the row leaves the portal home, the Open filters and the board. | Judge the current step against `all`; `activeSteps` only for targets and columns. |
| 2 | `doc-chain.ts` beasHops | One Beas failure (503, a 400) fails the whole walk: ordered/delivered/invoiced stop moving too. | Catch in `lineChain`, answer `beasRead: false`; then neither enter nor leave the overlay. |
| 3 ✔ | `configs.progressMany`, `stepAfterCopy` | The board's viewer is written as the actor of SAP's moves, so notify skips them (no `reclamation.opened` for the assignee) and the timeline credits them. | `null` actor for a walk. |
| 4 ✔ | `portal/orpc/projects.ts` payload | Every step is answered whole: staff steps' `criteria`, `stallDays`, `editable` reach the client. | Strip to `{ key, label, fixed, turn, outcome }`. |
| 5 ✔ | `portal/orpc/projects.ts` pricesOf | `declined` is true after an **accept** too (`by client, from quoted`). | Also require the new step to sit before `quoted`. |
| 6 ✔ | `pipelines.ts` save | Clearing `defaultFor` leaves no portal/internal default: every create fails `PIPELINE_NO_DEFAULT`. | A default moves only by another pipeline taking it. |
| 7 | `doc-chain.ts` work orders | Matched by the order's DocNum (unique per series only) and `BaseLineNumber`. | **Founder's correction**: `WorkorderPos.BaseType = 'K'`, `BaseDocEntry` = the order's **DocEntry**, `BaseLineNumber2` = the order line's **LineNum**. Matching on DocEntry also removes the DocNum collision and the `byNum` map. (The code's comment claimed DocNum was verified live on hera; the founder's mapping supersedes it.) |
| 8 ✔ | `0030_pipelines.sql` | Portal personal views (`portal:projects`) with a `status` filter are not rewritten → `FILTER_FIELD_NOT_ON_LIST`. | Include the table id. |
| 9 ✔ | `0030_pipelines.sql` | Bell rows renamed to `*.moved` keep old `params`: "… moved X to". | Set `params.step` per old type. |
| 10 ✔ | `0030_pipelines.sql` | A `quoted` filter value stays `quoted`; requests whose quote was accepted drop out. | `quoted` → `quoted, accepted`. |
| 11 | `configs.calculate`, `projects.ts` | A filed configuration's customer can be changed to another than its project's; `assertFilable` reads unlocked. | Check in `calculate`; lock the project. |
| 12 | `lifecycle.ts` pipelineOf | Saving a pipeline races a move onto a step being removed → a stranded configuration. | Read the pipeline `FOR SHARE` inside move/enterFixed/create. |
| 13 | `pipeline.ts` clientMoves, `lifecycle.ts` revise | Undo ignores what staff did since; `revise` runs on a client move. | Undo only while nothing happened since the client's move; `revise` for staff moves only. |
| 14 | `lifecycle.ts` move, portal `remove` | A request with a SAP quotation can become a private draft the client deletes (orphan quotation). | `client_private` only without `b1DocEntry`; the delete refuses one. |
| 15 | `lifecycle.ts` enterFixed | The `quoted` event freezes the inputs read under the lock, not those the lines were built from. | `doc.inputs` wins when given. |

## 2. Validation gaps (`pipelineProblems`, `canDrop`)

- Portal default whose second step is fixed (Draft → Quoted): clients can never submit. Require it custom.
- First step lost/won/not editable: configurations born finished. Require custom, open, editable.
- Fixed steps: `stallDays` and `label`/`turn`/`outcome`/`editable` unchecked. Check stall days on every
  step; refuse the custom-only fields on a fixed one.
- A custom step without a label (shows `s_ab12cd`) unless its key is a seeded one; custom keys equal to a
  fixed key or outside `^[a-z0-9_]+$`. Lifecycle compares `fixed`, never a key.
- `journeyOf` puts a reclamation at Invoiced always: use the step it entered from.

## 3. Risks and smaller defects

- Walk window: a reclamation's drop-back writes an older `sapStepAt` (keep the later); an open
  reclamation with no `finishDate` is walked forever (bounded by its own 12 months).
- Walk cost: every quoted configuration of a year, one `FOR UPDATE` transaction each even with nothing to
  move. Decide in memory first; skip `invoiced` without a Beas read; the board's progress gets a staleTime.
- Beas: the work-order header read is one unchunked OR; `Number(Closed)` is NaN on a char flag; Beas
  timeline entries draw Open/Preview targets that do not exist.
- Migration: no NULL check before `SET NOT NULL`; the seeded-view rewrite drops filters an admin added;
  `sortBy`/`columns`/`groupBy`/`adaptFilterKeys` still name `status`; a workspace created during the deploy
  gets no pipelines and nothing re-seeds it.
- UI: "Stalled" untranslated; the canvas loses Reclamation once Ordered is gone; canvas keys bubble from
  the "…" menu (Delete on it deletes the node), `aria-selected` on a listitem; Projects list shows a
  Standard that duplicates All; criteria uncapped client-side.
- `QUOTE_ALREADY_ANSWERED` gone; a portal rename losing the race is silent; submit → withdraw → submit
  mails "resubmitted".

## 4. Test holes

`enterFixed`'s target rule had no direct test (extracted as the pure `fixedTarget`); the Beas flag
turning false; a Beas failure; `progressMany`'s actor; accepting a quote; the reclamation journey; the
migration fixture lacked `claim`, `withdrawn`, `resubmitted`, a portal view, a `quoted` filter and bell
params.

## 5. Open questions (the founder's)

1. A client's forward move goes to the next custom step whatever its outcome — an admin who puts
   Declined right after Quoted turns "accept" into a decline. Refuse a lost step there?
2. Staff may move a configuration from `quoted` to a custom step placed after Ordered or Invoiced. Does
   "past quoted nobody moves by hand" mean position, or only fixed steps?
3. Fixed steps after `quoted` read `turn = staff`, so a staff-turn filter includes every ordered and
   invoiced configuration. Intended?
4. Requests "Open"/"Assigned to me" now include the client's turn (outcome open); the plan had added
   `turn: staff`. Which?

## 6. Resolution (2026-11-24, uncommitted on `pipelines`)

**The root fix.** `activeSteps(steps, { beas, at })` keeps the step a configuration stands on; the loaded
pipeline (`withSteps`, shared by `pipelineOf` and `tenantPipelines`) answers `at(step)`, and every rule
about one configuration reads it (`stepsAt` for lists). `perStepSql` emits a branch for every step of a
pipeline, so a Beas step without Beas stays in its filters. The board draws a column for any step cards
stand on. `enterFixed`'s target rule is the pure, tested `fixedTarget`.

| # | Fix |
|---|---|
| 1 | as above; test: Beas off keeps In production and refuses Ordered. |
| 2 | `lineChain` catches the Beas hops (`onBeasFailure`); `advanceSapSteps` enters or leaves the overlay only on a walk that read Beas. Test. |
| 3 | `progressMany` passes no actor; `advanceSapSteps(…, credit)` credits a copier only with the move its own document's entity causes. |
| 4 | `forClient` strips steps to key, label, fixed, turn, outcome, editable (the page reads `editable`). |
| 5 | `declined` requires the new step to sit before `quoted`. |
| 6 | `PIPELINE_DEFAULT_KEEP`. |
| 7 | `BaseDocEntry` = order DocEntry, `BaseLineNumber2` = LineNum; spec §3, §5.2, §5.3 corrected. Test includes an order of another series with the same DocNum. |
| 8–10 | 0030: views of `configs`/`requests`/`portal:projects` rewritten wherever they name `status` (filters, sort, grouping, columns); `quoted` → `quoted, accepted`; seeded views keep extra filters; bell rows get `params.step`; internal rows on request statuses → `draft`; a `DO` block names any configuration without a valid step before `SET NOT NULL`. Test fixture extended (claim, withdraw/resubmit, a hand-edited internal row, a portal view, bell params). |
| 11 | `configs.calculate` refuses a customer other than its folder's (pre-check, `ponytail:`); `assertFilable` locks the folder. |
| 12 | `pipelineOf` reads `FOR SHARE OF pipeline` (and `pipelineFor`); `savePipeline` already locks `FOR UPDATE`. |
| 13 | `entered.since` (a later event, or `updatedAt` past `stepAt`) blocks the undo; `revise` runs on staff moves only. |
| 14 | `client_private` never with a `b1DocEntry`; the portal delete refuses one. |
| 15 | createQuote's `inputs` win; `enterFixed`'s extra columns narrowed to the quote's (`QuoteColumns`). |

**§2** all done (`PIPELINE_FIRST_CUSTOM` widened, `PIPELINE_PORTAL_CLIENT_FIRST` needs a custom second
step, `PIPELINE_FIXED_CUSTOM_FIELD`, `PIPELINE_KEY_INVALID`, labels required unless seeded; `canDrop`
mirrors the first-step rule; `journeyOf` uses `entered.from`, the portal home passes it for reclamations).

**§3 done**: drop-back keeps the later `sapStepAt`; `reclamation` walked 12 months after it opened; the
walk decides in memory and skips `invoiced`/`reclamation` without Beas; the board's progress has a
60 s staleTime; Beas reads chunked by 50 keys; `Closed` read as number, boolean or char; Beas timeline
entries have no Open/Preview; "Stalled" translated; the canvas draws Reclamation under the last node when
it has nothing to hang from, ignores keys from the node's menu, focuses in pipeline order, uses
`aria-current` and a list of nodes only; Projects' All is the Standard view; criteria capped in the
form; `QUOTE_ALREADY_ANSWERED` back; a portal rename that loses the race says so; resubmit = after
staff's move only; a workspace without pipelines is seeded on its first create (`seedPipelines` is
idempotent). Simplifications: `withSteps`, `FIXED` from `FIXED_STEPS`, `edit.ts` uses `applyMove`,
`createProject`'s `projectId`, `BoardCard`.

**Not done**: the staff request overview still has no moves/criteria in its header (a UI change of its
own); problems keyed `other` rather than `<stepKey>:<field>`; server problems stay on screen until the
next Save; Settings' per-step counts include private drafts (the in-use check needs them); `pickedSql`
and `quotedEvent` stay in `lifecycle.ts`. The §5 questions are open.

**Checks**: typecheck clean in server, db, ui, app, portal. `pipeline.test.ts` 63/63; ui/db/app
308/308; migration test 8/8. Server suite 664 pass / 6 fail, all in files this review did not touch
(chat eval routing, portal document-field settings, `home.documents` — the test still expects
entity-set reads where the procedure now runs a stored query —, the reports idle timeout, the pairing
route).

**Dev database**: 0030's SQL changed after it may have run in dev; dev syncs with `db:push`, so only a
database migrated with the old 0030 misses the view/bell rewrites.

## 7. Simplifications (2026-11-24)

- **One pipeline loader**: `loadPipelines` (lifecycle.ts) is `pipelineOf` and `tenantPipelines`, with `withSteps` gone.
  It takes `FOR SHARE` only inside a transaction, so list reads no longer lock pipeline rows.
- **`liveProject` answers `pipeline` and `writable`**: `configs.get` and the portal payload stop reading the pipeline a
  second time and stop running `canEdit` again.
- **`canQuote` gone**: it was only `canEdit(…, "staff")`. `canEdit` takes `{ step, portal }`, and `staffEditable` is the
  one check for an internal configuration (list rows, delete, project page, merged quote). `configs.get` drops `canQuote`;
  the assistant reads `canEdit`.
- **Shared pure rules**: `needsBeas`, `fixedInOrder`, `canStart` (the first-step rule). `activeSteps`, `canDrop`,
  `pipelineProblems`, the canvas's `fixedAt` and `layoutOf` use them (`edit.ts`' `RANK` and `layout.ts`' `BEAS` gone).
- **Portal**: `changesRequested` gone (it was `journey.next === "changes"`); `moveAs` no longer reads `calculatedAt` again;
  `projects.steps` answers the pipelines' steps and the list uses `stepOptions`, so the de-duplication is written once.
- `addFile`/`addDocumentSent` share `withFile`; `DbOrTx` is declared once; `move`'s `by` is `turnOf`; `pipelines.ts`
  reads Beas once (`beasOf`); `PipelinePage`'s `whereOf`; duplicated comments removed.
- `stepWord` (lifecycle) and `stepName` (notify) are one `stepText` (i18n): label, else the translation in the
  request's or the mail's language. No lower-casing (it lower-cased admin labels too): the English refusals quote
  the step like Spanish and Basque already did.
