# Hardcoded configuration lifecycle — design

Date: 2026-11-29. Status: **approved by the founder**. Supersedes the configurable part of
`2026-11-23-sales-lifecycle-crm-design.md` (phase 1, §5.2, §5.5–§5.7).

## 1. Intent

Phase 1 gave every workspace editable pipelines for its configurations (a `pipeline` table, a canvas in
Settings → Pipelines, a generic rule engine over a step list). The founder wants that gone: configurations
follow a **lifecycle fixed in code**, and pipelines a workspace defines come back only with the CRM
(phase 2, deals), designed from scratch. Aim: less code, the same behaviour.

## 2. Goals, non-goals, anti-goals

**Goals**
- Two lifecycles in code: a client's **request** (has `portalCardCode`) and an **internal** configuration.
- One table of statuses (turn, outcome, editable, set by SAP/Beas) and one **transition table**
  (`{ from, to, by }`) replace the step-list engine (`movesFor`, `stepInfo`, `fixedTarget`, `canEdit`,
  `stepState`, `stepColor`, `journeyOf` over `PipelineStep[]`).
- Every move allowed today is allowed after, and nothing more.

**Non-goals**: deal pipelines, any CRM table, renaming `step` back to `status`, changing event kinds,
notifications, the portal's words or URLs.

**Anti-goals**
- A configuration losing its step, an event, a file or a quotation link in the migration.
- A saved view or report that stops loading because it names a removed field.
- Any visible change to moves, editing rights, colours, the portal journey or SAP/Beas following.

## 3. Constraints

- Migration 0030 ran in dev and on confire.ai; 0031–0032 came after. Changes are forward-only (0033).
- `lifecycle.ts` stays the only writer of `configuration.step` and `configuration_event`.
- SQL pseudo-fields (`outcome`, `turn`, `first`, `ours`, the portal's next/rank) must stay computed from
  the same pure rules the pages use (today `pipeline-sql.ts`' `perStepSql` pattern).
- The Beas statuses are inert without `sap_connection.beas` (today's `activeSteps`).

## 4. Approaches (the founder picked 2)

1. *Hardcode the two pipelines as constants, keep the generic step-list engine.* Smallest diff; keeps
   an engine built for editable pipelines that no longer exist.
2. **Chosen: hardcode and go back to plain statuses with a transition table.** More churn, but the rules
   read as what they are; nothing generic is left for the CRM to inherit.
3. *Revert phase 1.* 95 files overlap later work (SAP access, "General improvements"), 0030 cannot be
   un-applied, and the Beas statuses and board would be lost.

## 5. The design

### 5.1 Statuses (`@confire/db/lifecycle`, pure, replaces `@confire/db/pipeline`)

Keys are today's step keys, so stored rows, events, texts and views keep working.

```
request:  draft(client) submitted(staff, not editable) in_review(staff) quoted[SAP] accepted(staff)
          ordered[SAP] in_production[Beas] delivered[SAP] invoiced[SAP] reclamation[Beas] declined(lost)
internal: draft(staff) quoted[SAP] ordered[SAP] in_production[Beas] delivered[SAP] invoiced[SAP]
          reclamation[Beas] lost(lost)
```

Per status: `turn` (staff | client; `quoted` is the client's on a request), `outcome` (open | won | lost),
`editable`, `fixed` (sap | beas | none). `ordered`…`invoiced` and `reclamation` are won; `quoted` open.

### 5.2 Transitions

A const table `{ from: Step[], to: Step, by: "staff" | "client", kind?: "undo" }[]` per lifecycle,
encoding today's rules exactly (spec 2026-11-23 §5.4):
- **Staff**, from any non-fixed status or `quoted`, to any other non-fixed status of the lifecycle
  (forward or back; so a declined request can be reopened, `quoted` → before it = reopen).
- **Client** (requests only): `draft → submitted` (submit), `quoted → accepted` (accept the quote),
  `quoted → in_review` (decline the quote), and undo `submitted → draft` while nothing has happened since
  (withdraw).
- Fixed statuses are entered only by `enterFixed` (forward only, `reclamation` as an overlay dropping
  back to the furthest SAP status — unchanged).
- Editing (`canEdit`): non-fixed, editable, before `quoted`, and the actor's turn. First staff move with
  no assignee assigns the mover; `client_private` as today.

The table may be written out literally or generated from the status list by a few lines; either way a
test lists today's moves per status and actor (the current `allowedMove` cases) and must pass unchanged.

### 5.3 What else reads it

- **Colour/state** (`stepState`, `stepColor`): a fixed map per status, same results as today's seeded
  pipelines produce.
- **Journey** (`journeyOf`, `rankOf`): same output, over the lifecycle's statuses minus lost and
  `reclamation`.
- **SQL** (`pipeline-sql.ts` → `lifecycle-sql.ts`): one `CASE` over `(portal_card_code is null, step)`,
  built from the pure rules; no tenant read.
- **Beas**: `beasOf(tenant)` still decides whether `in_production`/`reclamation` are targets, columns and
  journey steps.

### 5.4 Removed

- `pipeline` table, `pipelines.ts`, `orpc/routers/pipelines.ts`, `seedPipelines` and its call in
  `auth.ts`, `components/pipeline/*`, `settings/PipelinesTab.tsx`, routes `$slug/pipelines/*`, their
  i18n keys (`PIPELINE_*`), `test/pipelines.test.ts`, `packages/db/src/pipeline.test.ts` (its still-valid
  cases move to the new module's test).
- `configuration.pipeline_id`, the *New configuration* pipeline picker, the board's pipeline picker, the
  lists' Pipeline column. The Configurations report's `pipeline` field stays, computed (`Requests` for a
  client's request, else `Quotes`), so saved reports keep running unchanged.
- Per-step `label`, `criteria`, `stallDays`; the **Stalled** seeded view, the `stalled` pseudo-field and
  the stalled flag on cards/rows (`inStep` days stay).

### 5.5 Migration 0033

1. Refuse (RAISE naming the ids) if a configuration's step is not in its lifecycle — internal rows with
   request-only steps or any custom key.
2. Drop FK, `configuration_tenant_pipeline_step_idx`, `configuration.pipeline_id`; create
   `configuration_tenant_step_idx` on `(tenant_id, step)`; drop `pipeline`.
3. Delete the seeded shared Stalled views; remove filter conditions on `pipeline` and `stalled` from
   every other `ui_view` row. Saved reports need nothing (the `pipeline` field stays, computed).

Tested over a fixture like `migrate-pipelines.test.ts` (a view and a report naming both fields).

### 5.6 Board and screens

Each list (Configurations, Requests) keeps List | Board; the board's columns are its lifecycle's active
statuses. *Move to* lists the transition table's targets. A configuration's page shows its status and
moves as today.

## 6. Left to the builder

- Exact file and export names (keep `move`, `enterFixed`, `assertWritable` signatures minus pipeline ids).
- Whether the transition table is literal or generated, as long as the move-list test holds.
- The migration fixture and statement order.

## 7. Calls made (the founder's to check)

- `step` column and `moved` events keep their names.
- Staff keep today's freedom (any non-fixed status, declined reopenable).
- Stalled goes: nothing sets thresholds any more.
- One fixed board per list.
