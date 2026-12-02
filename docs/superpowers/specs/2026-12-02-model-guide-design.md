# The model guide: model and masterdata expertise for the assistant and MCP — design

## Intent

An admin builds and changes configuration models with an AI, in Confire's own chat or in their own
Claude or ChatGPT over MCP. Today that AI knows a one-page summary of the model format (the `model`
skill, `skills.ts`). It misses much of what a model can do, and it cannot spot mistakes that the save
gate lets through. ALUMIGRAF (tenant hera) shows both: it uses features the skill never mentions, and it
holds three bugs a model expert would catch (below). Both are the reference this guide is written from.

Why: building a good model means knowing every option a parameter, table, rule, BOM line, routing
line and price can take, every formula function, and how they combine. The admin should be able to
explain their product in plain words and have the AI build it right, from either place.

## Decided by the user (2026-12-02)

- **Approach B**: one reference served by a `model_guide` tool, by topic, the same in the app and
  over MCP. The `model` skill keeps the way of working and sends the assistant to the guide for detail.
- **MCP writes: save after a confirm.** Over MCP the model and masterdata tools save, each write
  confirmed by the admin in their client first (elicitation, as `b1_write` today).
- **Improve both toolsets** (the model tools and the masterdata tools), written with the samples
  collected as context: ALUMIGRAF and hera's masterdata.
- **ALUMIGRAF and hera's masterdata are the writer's reference, never content.** Nothing of them appears
  in the guide, the skill or a tool description: no model, table, field, code or filter of theirs. Every
  example is the guide's own, generic, showing the patterns ALUMIGRAF uses.
- **ALUMIGRAF is a work in progress**: its bugs are normal and not fixed. The guide teaches those
  mistakes in general terms.
- **No plugin** (a Claude Code plugin bundling a skill + the connector): the guide lives on the server,
  reaches every MCP client and always matches the deployed engine. A thin plugin may come later.

## Goals

- `model_guide { topic? }`: the whole model format and its behaviour, accurate to the engine, split
  in topics so a call costs little context. Same tool in the chat and over MCP.
- Over MCP, admins get the model tools and the masterdata tools; every write is confirmed in the
  client and then saved (a new model version, a created model, a stored masterdata).
- The guide cannot drift from the engine: tests hold its lists to the engine's, and its worked example
  (its own) must pass the save gate against its own masterdata.
- The existing tools' descriptions and the `model` skill are corrected and sharpened with generic
  examples drawn from real use.

## Non-goals

- A `model_review` tool (lint beyond the save gate). The guide's pitfalls topic teaches the same
  mistakes; a tool can come later.
- New tenant visual kinds (developer code). Placing an existing kind in a model is in scope.
- Publishing to the portal, deleting a model or a masterdata, duplicating a model.
- A plugin. A per-user MCP tool list (tools hidden from non-admins).
- Fixing ALUMIGRAF: it is a work in progress.
- Shipping ALUMIGRAF or hera's masterdata in the guide, the skill, a tool description or a test fixture.

## Anti-goals

- A guide that says something the engine does not do. Every claim in it is checked against the engine
  source; lists are generated from or tested against the engine.
- An MCP write without the admin's accept in their client, or one that saves a model the save gate
  refuses.
- A second copy of the knowledge (skill text and guide saying the same thing in two places).
- A second masterdata store pipeline (the app's and the server's).

## Current state

- **Engine** (`packages/config-engine`): `ModelDefZ` (`model.ts`), `checkModel` (`check.ts`, the save
  gate), `propagate`/`bindings` (defaults, visibility, derived keys, rules), `tables.ts` (row
  formulas, aggregates, the items split), `output.ts` (BOM, routing, other, price), `visuals/`
  (`VISUALS`, `visualsFor(tenant)`), `FUNCS` and `dsl.ts`.
- **Assistant** (`apps/server/src/assistant/`): the `model` skill (`skills.ts` `MODEL`), nine tools
  (`model-tools.ts`: `model_get`, `model_edit`, `model_versions`, `model_restore`,
  `masterdata_list`, `masterdata_entities`, `masterdata_fields`, `masterdata_queryPage`,
  `masterdata_propose`), all admin procedures, in `CHAT_TOOLS` (`pages.ts`). In the chat `model_edit`
  only lays unsaved edits on the builder (the panel applies them), and the admin's Save stores them.
- **MCP** (`mcp.ts`, `tools.ts` `mcpTools`/`MCP_TOOL_NAMES`): the chat's tools less the thread's, plus
  confirmed SAP writes (`confirmed()` = elicitation; `CONFIRM_NOTE`, `DESTRUCTIVE`). None of the nine
  model tools (`mcp.test.ts` asserts it).
- **Masterdata store**: the app's `storeMasterdata` (`apps/app/src/features/masterdata/store.ts`)
  test-reads a query (`masterdata.queryPage`, 5 rows) and saves it with the columns SAP answered and
  its labels/hidden pruned to them; the editor's Save and the chat's `MasterdataCard` call it, then
  `masterdata.sync` for a query.

### ALUMIGRAF's bugs (found by running its formulas through the engine; reference only)

1. `imp_seri_setuptime`'s default is `imp_seri_colores*imp_seri_setuptime`: it reads itself, never
   evaluates, and the field never gets a default.
2. The routing line PUNZONADO has `condition: HAS(mec_metodo, "PUNZONADO")`. `mec_metodo` is a number
   dropdown, not a multicombo: once one is picked, HAS throws ("HAS expects a multi-value parameter")
   and the whole calculation fails. Meant: `HAS(mec_mecanizado, "Punzonado")` (that option's value).
3. The milling table's `Dimensiones` reads `items_salesLength`/`items_salesWidth`: those are sums
   over every item row. The visual guards with `items_count == 1`; the table does not.

(Not a bug: `imp_metodo`'s default `SMART` unquoted — a multicombo's default is comma-separated keys,
not a formula.)

Also unfinished (a reviewer's read): most collected times feed no BOM, routing line or `priceExpr`; the
milling time's circular branch is a length; `mec_punz_prodtime` has no default; the Tratamiento group is
empty; `TR_Tratamientos` and `Recursos` are unused.

## Design

### 1. `model_guide`

A tool with no procedure behind it (like `ask_user`): `{ topic?: Topic }`. No topic answers the index
(each topic, one line on what it covers) plus the `workflow` topic. Text in English (the assistant
answers in the admin's language). Open to every staff user: it is documentation, holds nothing a
procedure fences, and the configure skill may use it to explain a rule. Read-only, idempotent
(`readOnlyHint` over MCP).

Topics, each written from the engine's behaviour, with examples of the guide's own (generic names: a
sheet part, `material`, `format`, `machining`…). Where the table below names ALUMIGRAF's use of a
feature, that is the writer's reference for what to teach, not text for the guide:

| Topic | Covers |
|---|---|
| `workflow` | Read before asking (model, masterdata, SAP price lists/items, models), plan, confirm, apply, explain. In the chat: `ask_user` "Build it like this?", unsaved edits, the admin's Save. Over MCP: the client's own conversation for the plan; every write asks the admin to accept in the client and then saves (a version; the builder's Versions tab restores). What is never done. |
| `parameters` | `type`; each `ui` and when to use it (`select` = value help over a big/query list vs `dropdown` plain list; `slider` over a range or a small table; `multicombo` + HAS; `checkbox` boolean; `radio`; `textarea`); `mandatory` vs `requiredWhen`; `visibleWhen` (hidden = null: never required, never billed, rules read it unset); `defaultExpr` (fills until the user types; re-evaluated; multicombo default = comma-separated keys); `readonly`; `excludeFromDomains` (not a dimension of the candidates; a combination table refuses it; free numbers, text and ranges never are one, so it matters on an options or boolean field that only carries a value); `unit`, `help` (shown to the user and read by the assistant when configuring); `priceExpr`. Computed values (`param` = drawn under). |
| `options` | `domain` kinds: range `{min,max,step}`; options from `manual` / `table` / `query`. First column = key, second = label. `columns` = what the picker shows; every column, hidden ones too, is read as `<param>_<column>` (ALUMIGRAF: `mp_PurchaseUnitHeight`, `dimensionFormato_Ancho`, `mec_metodo_pasox`). `where` splits one masterdata per field (ALUMIGRAF: CatalogoOperaciones by `OpGroup`). A big query list is picked, never enumerated. |
| `masterdata` | Table vs query; when each. Columns (key, label, type), rows. Query: `target` b1/beas, `entitySet`, `filter`/`orderby` (OData, with SAP's typed values: `'tYES'`, enum members, Beas booleans bare), `columns`, `labels`, `hidden`, `syncMinutes`. Find the set and fields, test, then propose; a rename is carried into every model; never delete. An example of each shape, the guide's own. |
| `formulas` | Operators, the 12 functions (signature, meaning, example, edge cases: HAS only on a multicombo, ISBLANK/SELECTED/HAS read an unpicked field as empty, every other read of it is "undecidable", LOOKUP's table a string literal and a missing row an error, CONCAT skips empty), literals (`true`, `false`, `null`, numbers, double-quoted strings with `\"`), what is in scope where (parameters, computed, `<param>_<column>`, `<table>_count`/`<table>_<numeric column>` sums, visual outputs `<visual>_<output>`, `qty` in BOM/routing only, `beasSetup`/`beasRun`/`beasRate` on a linked routing line, a row's own and earlier columns in a table formula). An undecidable formula leaves its value unset; it never breaks the form — except in BOM, routing and pricing, where an error fails the calculation. |
| `structure` | Sections → groups → keys in drawing order; a parameter exists only while placed; `visibleWhen` on a section or group hides everything in it (tables' rows count for nothing); the items grid is always shown (no rule on its section/group); one visual per group. |
| `tables` | Calculation tables (`calc`, `minRows`/`maxRows`) and the one items grid. Columns: input, options (first option is the default for a manual/table list; a query pick reads 0 until picked), formula (declaration order; a typed value overrides it). Derived cells `<column>_<source column>` (ALUMIGRAF: `itemcode_ItemName`). Aggregates are sums: `items_salesLength` is every row's together — guard with `items_count == 1`. Items grid: fixed `itemcode`/`itemname`/`quantity`; a sole row's quantity is 1 (the batch is the quantity); `unitcost`/`unitprice` reserved; `basisExpr` splits cost and price; `map` to DocumentLine fields (ALUMIGRAF: `WarehouseCode`, `Width1`, `Lengh1` — SAP's own spelling), never ItemCode/Quantity/UnitPrice/LineNum; an `itemcode` that is not an SAP item is quoted on `pricing.quoteItemCode` with the code in `U_CF_ItemCode`. |
| `rules` | Expression rules (`when`, `assert`, `message`) and combination tables (`allow`/`forbid`); what propagation removes (options of up to two open fields) and what it only checks once bound; conflicts shown as messages. |
| `pricing` | BOM (`itemCode` expression, usually a literal or `<param>_ItemCode`; `qty` per finished unit; `condition`; `desc`); routing (setup per batch, run per unit, rate per hour; a Beas-linked line: `operationId` expression — ALUMIGRAF: `dis_op_OperationId` from a picked operation — and `beasSetup`/`beasRun`/`beasRate`, needing `pricing.operationTable`); `priceExpr` as other cost; unit cost and price formulas exactly as `output.ts`; margin a share of the price; `priceList`, `quoteItemCode`; an unpriced item / uncatalogued operation costs 0 and is flagged; `batchDefaults`; candidates (every open field with options, enumerated, cap 200). |
| `visuals` | What a visual is; the kinds this workspace may place, read live from `visualsFor(tenant)` (kind, label, inputs with types, outputs) — hera: `hera.sheetLayout`, `formato_piezas`/`formato_aprovechamiento`; inputs are formulas; outputs are values every formula reads. |
| `history` | Similar past quotes: `history.table` (a query), mappings (param or items-grid column, `match` exact/closeness/contains, weight), `display`. |
| `pitfalls` | The mistakes, each with its symptom and fix, in general terms (never ALUMIGRAF's): a key renamed while formulas name it; a derived key colliding with a field; BOM qty per batch instead of per unit; margin read as a markup; a default that reads itself; HAS on a single-value field; option values compared with the label instead of the value, or with different capitals; `excludeFromDomains` missing on an options or boolean field that only carries a value (candidate explosion) or set on a field a combination table needs; a query field in a calc table read before it is picked. |
| `example` | One generic worked model of the guide's own, annotated part by part: a cut-and-printed sheet part with an items grid (a SAP items query, mapped line fields), a material from a SAP items query with hidden columns read in formulas, a formats table with defaults from its columns, a multicombo driving groups' `visibleWhen`, a slider over a small table, a Beas operations catalogue split per field with `where`, a Beas-linked routing line from a picked operation, a BOM line from the picked material, a rule, a calculation table, batch defaults, similar-quotes history and model instructions — with the masterdata it needs. No visual (kinds are per workspace: the `visuals` topic). |

Where the text lives: `apps/server/src/assistant/model-guide.ts`: the topics as template strings, and
the example's model and masterdata as data (the `example` topic renders them), so the example the AI
reads is the one the tests check.

### 2. The `model` skill

`MODEL` shrinks to the way of working in the chat (understand → plan with `ask_user` → apply →
explain), the patch shape, what is never done, and "for every part of the format, read `model_guide`
(the topic you need) before you plan". The format details move to the guide (one copy). The parts
that were wrong or missing are fixed there: visuals may be placed (a kind the workspace has), not
written; `excludeFromDomains`, `where`, `columns`, hidden columns still read, aggregates are sums.

`SKILLS_FINGERPRINT` changes, so earlier thinking is not replayed once (expected, as before).

### 3. The tools in the chat (improved)

Behaviour unchanged; descriptions sharpened and pointed at guide topics:
- `model_edit`: a short generic example patch (a parameter over a table domain, placed in
  `structure`), "read model_guide first".
- `masterdata_propose`: one generic example of each shape (a maintained table with extra columns; a B1
  `Items` query with a typed filter, labels and hidden columns; a Beas `OperationsCatalog` query with
  `syncMinutes`, meant to be split per field with `where`).
- `masterdata_fields`/`masterdata_queryPage`: how a filter writes SAP's typed values.
- `model_guide` joins `CHAT_TOOLS` (sorted).

### 4. The tools over MCP

`mcpTools` gains `model_guide` and the nine model and masterdata tools, same names. Their procedures
are admin procedures, so a non-admin's call is refused, as in the chat. The reads are the same tools as
the chat's. The three that change something work on the stored model and save, after the admin's accept:

- **`model_get { modelId }`**: `modelId` required (a model's id, or `"new"` for the starter). Answers the
  definition and every problem the save gate finds.
- **`model_edit { modelId, patch }`**: the base is the stored model (`models.get`) or the starter for
  `"new"`. `models.check` lays the patch; **any** problem refuses it before anything is asked (a save
  must pass the gate whole), naming each with its path. Otherwise the admin is asked to accept, with a
  message built from what will be saved: the model's name, then `modelChanges(before, after)` (no
  labels: tab, item, field, before → after; capped at 40 lines with "and N more"). Accepted: `models.save
  { id, patch }` (a new version, merged under the row lock as every save) or `models.create
  { definition }` for `"new"`. Answers `{ saved: true, modelId, version }`; declined or no elicitation:
  `{ saved: false, note }` (the same notes as `confirmed()`).
- **`model_restore { modelId, version }`**: the change list is the version against the stored model;
  none = already the model, nothing asked. Accepted: `models.save { id, patch: diffModel(stored,
  snapshot), restoredFrom: version }` (portal columns too, when they differ).
- **`masterdata_propose { masterdata }`**: the same name and id checks as the chat's; the message shows
  what will be stored (before → after for a change, and that a rename is carried into every model).
  Accepted: stored through the one store pipeline (§5), then `masterdata.sync` for a query.

These three carry `DESTRUCTIVE` and `CONFIRM_NOTE` (worded for Confire, not SAP). Under spec-2026
elicitation the call runs twice (`confirmed()`): everything before the accept only reads.

Code shape: `model-tools.ts` takes a `CtxOf` for the parts both share (reads, versions, the proposal
checks); the chat's `model_edit`/`model_restore`/`masterdata_propose` stay as they are; the MCP ones
are a second function `mcpModelTools(ctx)` in the same file. `MCP_TOOL_NAMES` grows accordingly.

### 5. One masterdata store

`masterdata.save` does the store pipeline itself: for a query, it test-reads 5 rows and stores the
columns SAP answered, labels and hidden pruned to them (today's `storeMasterdata` + `prunedColUi`). The
app's `storeMasterdata` becomes a call to `save` (its test moves to the server). The editor and the
card keep calling it, then `sync`; MCP calls `save` then `sync`. One writer, as `entity-write.ts` is
for SAP.

### 6. Tests (the gates)

- **Guide vs engine** (no DB): every name in `FUNCS` is in `formulas`, and nothing else is named as a
  function; every `ParamZ` `ui`, every cell kind, constraint kind, history match and every top-level
  `ModelDefZ`/`ParamZ` key is in some topic; `visuals` for hera lists `hera.sheetLayout` with its
  inputs and outputs, and for another tenant lists none.
- **The example holds**: the guide's example model passes `checkModel` with its own masterdata;
  `propagate` on it: a multicombo's default is its list of keys, `<param>_<column>` reads the picked row
  (a hidden column too); `computeOutputs` runs with every field picked.
- **Reference stays out**: none of ALUMIGRAF's or hera's names (model, masterdata, field keys, item
  codes) appears in any topic, the skill text or a tool description (a list of strings, checked; the
  topics rendered for a workspace with no visuals — the `visuals` topic lists the workspace's own code).
- **The pitfalls are true**: on small models of the test's own, a default that reads itself stays unset,
  HAS on a single-value field fails `computeOutputs`, and `<table>_<column>` sums every row.
- **Chat**: `model_guide` in `CHAT_TOOLS`, not admin-only; skill text names `model_guide`.
- **MCP** (DB, harness + mock agent): the surface equals `MCP_TOOL_NAMES` and the destructive set is
  `b1_write`, `b1_copy`, `post_quotation`, `model_edit`, `model_restore`, `masterdata_propose`; a
  non-admin's `model_get` is refused; `model_edit` with problems refuses before asking; declined → no
  new version; accepted → a new version with the change; `"new"` accepted → a model created;
  `model_restore` accepted → `restoredFrom` on the version; `masterdata_propose` accepted on a query
  → stored with the columns the mock agent answered.
- **Masterdata store**: `save` of a query stores the answered columns and prunes labels/hidden (the
  moved `store.test.ts` cases); the editor and card still work (app test).

## Calls made (not the user's — check these)

1. **`model_guide` is open to all staff**, not admin-only: it is documentation.
2. **Over MCP, a model with any save-gate problem cannot be edited** until the patch fixes them all
   (the chat allows existing problems because Save comes later).
3. **The confirmation lists the changes without the builder's labels** (tab, item, field path), capped
   at 40 lines.
4. **`masterdata.save` does the test read** (moved from the app), so all three callers store the same
   way. Saving a query now needs SAP reachable, as the editor already did.
5. **Placing an existing visual kind is allowed** to the assistant; the old skill forbade visuals.
6. **No "via MCP" mark on the version**; `savedBy` is the admin. `// ponytail:` add a detail if the
   Versions list needs to tell them apart.
7. **Non-admins see the model tools in their MCP client's list** and are refused on call, as in the chat.
8. **A client that cannot confirm cannot save** (the existing `confirmed()` limit, as for `b1_write`): it can
   read and plan, and the admin applies the change in Confire. `// ponytail:` an approval page in Confire if a
   client admins use cannot elicit.
