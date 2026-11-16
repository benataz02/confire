# The model assistant: building configuration models from the chat — design

## Intent

An admin explains a product's configuration logic in plain words ("a conveyor 2–40 m long, belts of
500, 650, 800 or 1000 mm; over 20 m it needs the heavy drive; a stainless frame adds 42 per metre").
The assistant works out how that maps onto a Confire model and the masterdata it needs, describes the
plan, waits for the admin's OK, fills the model builder with it and explains each part. The admin
checks the page and keeps chatting to finish it. The assistant also reads a model's versions,
explains what changed and restores one when asked.

Why: building a model by hand means learning the formula language and the builder's settings. The
assistant design reserved this job (2026-10-24 §4.3, §8): "the builder's draft lives in the browser,
so the assistant will likely edit the draft through client tools, with Save staying the admin's."

## Decided by the admin (2026-11-13)

- **Input**: plain-language logic. The assistant translates it into what a model can express.
- **Where the result shows**: the assistant opens the model builder and fills it in. The admin checks
  it there and keeps chatting.
- **Nothing is saved by the assistant.** Its changes are unsaved edits. The admin's **Save** stores
  them.
- **Plan first, then apply.** Before any change, the assistant says what it will build and waits for
  OK.
- **Masterdata too**, both kinds (maintained tables and SAP/Beas queries): explained, created only
  once the admin approves.
- **Admin only. Not over MCP.**
- **Versions**: list them, explain changes, restore one when needed.
- **One version diff engine for every consumer**, no duplicated code; simplify and clean up.

## Goals

- A third skill, `model`, beside `configure` and `report`.
- Nine tools: read the model on screen, change it as unsaved edits, read and restore its versions,
  read masterdata and the sources a query can use, and propose masterdata.
- Every change checked by the save gate (`checkModel` against the workspace's masterdata and
  tenant) before it reaches the page.
- One diff of two model versions, in `config-engine`, used by the Versions page and the assistant.
- One starter model, in `config-engine`, used by the builder and the assistant.

## Non-goals

- Saving, creating, duplicating or deleting a model; publishing it to the portal.
- Tenant visuals (developer code), deleting masterdata.
- MCP: none of these tools joins `mcpTools` / `MCP_TOOL_NAMES`.
- Running the model on sample figures from the chat (`model_try` in the first draft): the builder's
  preview does it, on the page the admin is looking at.
- Configurations: the `configure` skill is unchanged.

## Anti-goals

- A model change reaching configurations without the admin's Save.
- Masterdata written without the admin's click: no tool writes it, auto mode never applies.
- A change applied before the admin approved its plan.
- A made-up item code, price list, generic quote item, entity set, field or masterdata name: each is
  looked up or asked for.
- A change that adds `checkModel` problems to the draft.
- Two pieces of code answering the same question (a diff, a starter, a masterdata save, a restore
  refusal).

## Current state (what this builds on)

- **The model**: `ModelDef`, one jsonb document. `checkModel(model, knownTables, tenantSlug)` is the
  save gate and reports every problem with a path. `ModelPatchZ` / `applyModelPatch` / `diffModel`
  (`model-patch.ts`) are a model's edit as keyed upserts/removes plus whole parts: what `models.save`
  takes.
- **The builder's draft** (`draftScope.tsx`): one `useObjectRecord` (`alwaysEdit`) kept alive across
  the builder's routes. `editModel(fn)` edits it, `restore(version, definition)` loads a snapshot with
  `restoredFrom` for the Save, a new model starts from the app's `starterModel(name, t)`.
- **Versions**: every model write stores a numbered full snapshot (`model-versions.ts`), so **the
  newest version is the stored model**. `models.versions` lists them, `models.version` answers one
  (`definition`, `portal`, `portalPricing`).
- **The diff** (`apps/app/.../versionDiff.ts`) holds `modelChanges(before, after, labels)`: generic
  over the JSON, keyed items matched by key, keyless lines aligned with the `diff` package's
  `diffArrays`, words lent by the builder's declarations (`diffLabels(t)`), `AREA_OF` (top-level key →
  builder tab). It also holds `restoreBlock` (stale / same), on the builder's records. The Versions page
  adds `diffWords` highlighting. Only the app can use any of it.
- **Masterdata** (`masterdata.ts`, all `adminProcedure`): `list`, `save` (a rename carried into
  models), `entities`, `fields`, `queryPage`, `sync`. The editor's Save (`MasterdataEditor.tsx`
  `onSave`) is a pipeline: a query is test-read first and stored with the columns B1 answered, then
  `save`, the caches invalidated, and `sync` for a query.
- **The assistant**: skills via `load_skill`; one sorted tool list `CHAT_TOOLS` on every page; tools
  are procedures (`procedureTool`), the builder is the permission; a run ends on a tool in `WAITS`
  (`ask_user`, `read_request`) or on a SAP proposal; a card's action is the user's click, its outcome
  sent as their next message (`B1WriteCard`). The builder's page note says "You cannot change models
  here."

## Design

### 1. The conversation

1. The admin asks, anywhere. The model loads the `model` skill.
2. **Understand.** It reads before it asks: the model on screen (`model_get`), the masterdata
   (`masterdata_list`), SAP price lists and items (`b1_read`), the models (`configs_models`). It asks
   only what nothing settles, one `ask_user` at a time. A model that can be saved always needs the
   price list and the generic quote item.
3. **Plan.** One answer in plain words, in the admin's language: each field (label, type, control,
   options, default, when shown, when required), computed values, rules and their messages, tables
   and the items grid's columns, BOM, routing, how the price is built, and which masterdata it will
   create from what. It ends with `ask_user` "Build it like this?" (*Yes, build it* / *Change
   something*).
4. **Apply**, after OK:
   - each planned masterdata as a proposal card (`masterdata_propose`). The run ends on each; the
     admin's Create or Discard comes back as their next message.
   - then `model_edit` with the plan as one patch (or a few). The panel opens the builder and applies
     it (§5). A refusal names every problem; the assistant fixes them and sends it again.
5. **Explain** what it defined and where it sits in the builder, any problem left for the admin, and
   that Save stores it.
6. **Follow-ups** go around the same loop, even a one-line change.

**Versions**: "what changed in version 7?" is `model_versions { version: 7 }`. "Put it back to
Friday's" is a plan like any other: `model_versions { version: N, against: <newest> }` says what the
restore would change (none: it is already the model, nothing to do), the admin's OK, `model_restore`,
the panel loads it, the admin saves and the list records "Restored from vN".

### 2. One version diff engine

`modelChanges` moves, whole, to `packages/config-engine/src/model-diff.ts`, exported from the index
with `Change`, `Labels` and `AREA_OF`. The Versions page and the assistant call the same function;
nothing is copied.

- **Input**: two snapshots as `models.version` answers them, `{ definition, ...columns }`; the engine
  lays the columns (`portal`, `portalPricing`) beside the definition, as `flat` does today. Both
  consumers pass the procedure's answer as it is.
- **Labels are optional.** `modelChanges(before, after, labels?)`. With the app's `diffLabels(t)` it
  answers in the builder's words and field order, as today. Without, `area` is the tab id
  (`settings`, `params`, `rules`, `outputs`, `history`), `field` the path, booleans `true`/`false`;
  the assistant puts those into words itself.
- **No new dependency**: `diffArrays` is replaced by a small LCS over `canonicalJson` inside the file
  (`// ponytail: O(n·m) over one list's lines, fine for a model's BOM and routing`), so
  `config-engine` stays zod-only. The `diff` package stays in the app for `diffWords`, which is
  presentation.
- **`asCode` / `asLiteral`** (a DSL string literal read and written) move from the builder's
  `lines.ts` to `config-engine`'s `dsl.ts`, the DSL's home: the diff names a BOM line by its item code.
  `lines.ts`, `LineTables.tsx` and their test import them from there.
- **`AREA_OF`** is typed by the engine (`ModelArea`); the app's `MODEL_SECTIONS` gains
  `satisfies Record<ModelArea, string>`, so the two cannot drift.
- **Stays in the app**: `diffLabels(t)` (the builder's declarations), `restoreBlock` (the builder's
  records) and the page's `diffWords`. `versionDiff.ts` shrinks to those two functions.
- **Tests move with the code**: the generic cases (keyed change, move, inserted and edited lines, key
  order and empties, raw paths, portal columns, removed items) to `config-engine`'s
  `model-diff.test.ts`, run without labels and with a small inline `Labels`; the app keeps the
  label and `restoreBlock` tests.

### 3. One starter model

`starterModel(name)` moves to `config-engine` beside `itemsTable()`, unlabelled. The app keeps its
localization (`localizeItems`, the section title) laid over it, so `/models/new` looks as today. The
assistant's new model starts from the same function. Labels never change what `checkModel` says, so
the server's check of a new model's patch holds for the builder's localized base.

### 4. The draft the tools work on (server)

- On a builder route the panel sends `model: { id: string | null, definition, dirty }` in
  `forwardedProps` (`PropsZ`, `ModelDefZ`; `id` null on `/models/new`).
- `ToolCtx` gains that `model` and one working draft per run: each accepted `model_edit` replaces it,
  so a second edit in a run lays over the first.
- A tool's `modelId` picks the base: absent or the page's id → the page's draft; another id → the
  stored definition (`models.get`); `"new"` → `starterModel("")`.
- New procedure `models.check` (`adminProcedure`): `{ definition, patch? } → { definition, issues,
  added }`. It lays the patch, runs `checkModel` with `knownTables` and the tenant slug (the
  `assertValid` inputs, shared), and `added` is the result's problems absent from the base's (matched
  by message, since paths shift). It writes nothing. It is the model tools' permission too.

### 5. The panel and the builder (app)

- While mounted, `ModelDraftScope` registers a handle with `AssistantProvider`: `{ id, definition(),
  dirty, apply(patch), restore(version) }`. `ChatView` reads it for the `model` prop.
- **A `model_edit` that answered `applied`**: the patch is the tool call's own input. On the target
  model the panel calls `apply(patch)` = `editModel((d) => applyModelPatch(d, patch))`; elsewhere it
  navigates to the model (or `/models/new`) and queues the patch, which the scope applies once mounted
  with its masterdata loaded. Only results streamed live in this panel apply, each tool-call id once;
  reopening a chat replays nothing. Leaving a dirty builder for another model goes through the leave
  guard.
- **One restore**: the scope's `restore(version)` fetches the snapshot and the newest version (the
  Versions page's query keys, so cached), refuses through `restoreBlock`, which now takes the record
  and answers `dirty` too (dirty, stale, same), and loads it with `restoredFrom`. The Versions page's button and the
  panel's `model_restore` call the same method; the page shows the same refusal as its button's
  reason. A refusal from the panel is a toast.
- **One masterdata save**: the editor's `onSave` pipeline (test read for a query, save with the
  answered columns, invalidate `masterdata.list` / rows / models, `sync` for a query) becomes one
  function, `storeMasterdata`, which the editor and the masterdata card both call.

### 6. Tools

All run through an `adminProcedure`, join `CHAT_TOOLS` (sorted), and are not MCP tools.

| Tool | What it does | Procedure |
|---|---|---|
| `model_get` `{ modelId? }` | The base (§4): definition, `id`, `dirty`, its `checkModel` problems. | `models.check` (+ `models.get`) |
| `model_edit` `{ modelId?, patch }` | `models.check` with the patch. `added` non-empty → refused whole, naming each problem with its path. Otherwise the run's draft becomes the result; answers `{ applied: true, modelId, open }` (`open`: problems already there). | `models.check` |
| `model_versions` `{ modelId, version?, against? }` | No version: the list. With one: its line (who, when, kind) and `modelChanges(against, version)` without labels; `against` defaults to `version − 1`, and the newest number is the stored model. | `models.versions` / `models.version` |
| `model_restore` `{ modelId, version }` | Refused while the page's draft is dirty ("save or discard first"). Otherwise reads the snapshot (the version exists, the caller is admin) and answers `{ restore: { modelId, version }, issues }`, `issues` being its `checkModel` against today's masterdata. The panel restores it (§5). | `models.version` + `models.check` |
| `masterdata_list` | Every masterdata: name, kind, columns; a table's rows (capped) and count; a query's source, filter, columns, cache state. | `masterdata.list`, slimmed |
| `masterdata_entities` `{ target }` | A source's entity sets. | `masterdata.entities` |
| `masterdata_fields` `{ target, entitySet }` | A set's selectable fields. | `masterdata.fields` |
| `masterdata_queryPage` `{ target, query, columns, top }` | A test read of an unsaved query. | `masterdata.queryPage` |
| `masterdata_propose` `{ id?, …SaveZ }` | Its input is `masterdata.save`'s own `SaveZ`. Reads the list: an `id` must exist (its row is `before`), a new name must be free. Answers `{ proposal: { op, before?, after } }` and writes nothing. In `WAITS`, so the run ends on it. | `masterdata.list` |

Existing tools the skill uses: `configs_models`, `b1_read` / `b1_find` / `b1_schema`, `ask_user`.

**The masterdata card** (`MasterdataCard`, by the tool's name in `cards/registry.tsx`, a `DECISION`):
what will be stored (a table's columns and rows; a query's source, entity set, filter, columns), an
update as before → after, and that a rename is carried into every model naming it. **Create** is
`storeMasterdata` (§5), so a query stores what B1 answered, exactly as from the editor. **Discard** or
the outcome of Create, a refusal included, goes to the chat as the user's next message.

### 7. The `model` skill

In `skills.ts`. Description: "Building or changing a configuration model in the model builder, the
masterdata it uses, and reading or restoring a model's versions." The text (about `REPORT`'s length)
teaches:

- **The loop** of §1. Every change has its plan; never say the model is saved.
- **Which part for what**: parameter vs computed; a typed list vs a masterdata table vs a query; a
  range and the controls; `mandatory` vs `requiredWhen`; `visibleWhen` on a field, group or section;
  `priceExpr` as a per-unit extra; calculation tables vs the items grid; expression rules vs
  combination tables; BOM item codes as literals; routing lines, Beas-linked or not; batch defaults;
  the margin as a share of the price; the price list and the generic quote item.
- **The formula language**: operators and the 12 functions with signatures (`exprGuide.ts`' content);
  what is in scope (`<param>_<column>`, `<table>_count`, `<table>_<column>`, visual outputs, `qty` in
  BOM and routing, `beasSetup`/`beasRun`/`beasRate`, a table row's earlier columns); strings in
  double quotes, LOOKUP's table a literal.
- **The items grid**: `itemcode`, `itemname`, `quantity` fixed; `unitcost`, `unitprice` taken;
  `basisExpr`; the map never targets ItemCode, Quantity, UnitPrice or LineNum.
- **The price**: materials (BOM qty × price list) + operations ((setup per batch + run × qty) × rate)
  + other (`priceExpr`); price = cost ÷ (1 − margin/100). Example figures from the admin: point to the
  builder's preview to check them.
- **Masterdata**: table or query and which; first column the key, second the label; a query's fields
  from `masterdata_fields`, tested with `masterdata_queryPage` before it is proposed.
- **Keys and labels**: identifiers vs the admin's language.
- **Versions**: `model_versions`' areas are the builder's tabs (settings, params, rules, outputs,
  history), its paths the fields; explain them in the builder's words; empty changes against the
  newest = already the model; restore through the loop, never over unsaved edits.
- **Never**: visuals, portal publishing, saving, deleting.

### 8. Prompts and pages

- `SYSTEM`'s first bullet: building or changing a configuration model, its masterdata or versions →
  `model`.
- `pages.ts`' `model` note covers every builder route of `/models/new` and `/models/$id` and says what
  is open (model "<name>" (id …) or a new model), whether it has unsaved edits, to load `model` if it
  is not loaded, and to read it with `model_get` before changing it.
- `GENERAL` gains "build or change a configuration model (admins)".
- `WAITS` gains `masterdata_propose`. The new tools change `prefixHash` once (older thinking is not
  replayed, expected).

## Tests (the gates)

- **config-engine**: `model-diff.test.ts` (the moved generic cases plus LCS alignment: an inserted, a
  removed and an edited line, unlabelled and labelled); `starterModel` passes `checkModel` but for the
  price list (its test moves too).
- **Server**: `model_edit` applies and answers `open`, refuses a patch that adds problems naming each,
  lays a second edit over the first, works on `"new"`; `model_versions` lists and answers changes with
  the default and an explicit `against`; `model_restore` refuses a dirty draft and answers a renamed
  table as an issue; `masterdata_propose` refuses a taken name, answers before → after, writes
  nothing and ends the run; a non-admin is refused by every new tool; `CHAT_TOOLS` and the page
  registry cover them, `MCP_TOOL_NAMES` unchanged.
- **App**: the label and `restoreBlock` tests stay green over the engine's diff; a `model_edit` result
  applies once; a queued patch applies after mount; the scope's `restore(version)` refuses dirty /
  stale / same and loads with `restoredFrom`; `MasterdataCard`'s Create runs `storeMasterdata` and
  sends its message; the editor's Save still stores what B1 answered.

## Calls made (not the admin's — check these)

1. **The diff's LCS is written in `config-engine`** (about 15 lines) instead of adding `diff` there,
   to keep it zod-only. Say if you would rather `config-engine` depend on `diff`.
2. **The assistant's diff has no labels**: the builder's words are the app's i18n, which the server
   cannot read. It gets tab ids and paths and words them itself, in the admin's language.
3. **The plan's OK is `ask_user`**, for every change. Say if "set the margin to 25%" should count as
   its own OK.
4. **A patch that adds problems is refused whole**; problems already there don't block it.
5. **`model_try` is cut.** `// ponytail:` add it over the builder preview's engine call if admins want
   the chat to check their example figures.
6. **`masterdata_propose` checks only shape and name**; Create's own save (the editor's pipeline) is
   the full check, and its refusal reaches the chat.
7. **Stale and same are the panel's**, through the one `restoreBlock`. The assistant sees "same" as
   empty changes in its plan. `// ponytail:` a refusal by the panel is a toast the chat does not see.
8. **Masterdata: create and change, never delete.** A rename is carried into every model, as `save`
   already does, and the card says so.
9. **No link between a chat and a model.** `// ponytail:` `assistant_thread.model_id`, like
   `report_id`, if admins lose track of a model's chat.
10. **Files dropped in the chat** may become a table's rows, through `masterdata_propose`. No new tool.

## Left to the plan

- The skill's wording, the card's layout, how the handle reaches the panel, a cap on the `model`
  prop's size, optional scenarios for `scripts/assistant-chat-eval.ts`.
