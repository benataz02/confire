# Configure quotation lines: the line is the configured product

Date: 2026-12-07 · Status: approved by the founder 2026-12-07, with §10 · Amends `2026-12-06-quotations-design.md` (§5.2 lines,
§5.3 posting, §5.11 items table) on the unmerged `quotations` branch. Big-bang rewrite, no backward compatibility.

## 1. Intent

A quotation works as a standard SAP document, draft included. The salesperson opens a new quotation, adds a
line with a configurable item (the item a model is linked to) and configures that line. Several such lines
selected together are configured at once as one joint run: one configuration, one BOM, one routing, n items.

The configured block goes completely. A quotation's lines are SAP DocumentLines from the draft on, stored
exactly as they will post, in the standard lines grid of `documents.tsx`, for staff and portal alike. The
model loses its item grid, and its formulas read the lines' own SAP fields (`WarehouseCode`, `Width1`,
`Lengh1`…). Those fields are standard line columns available on every SAP document.

## 2. Goals, non-goals, anti-goals

**Goals**
- One lines grid, the standard `documents.tsx` DocumentLines grid, for drafts, posted quotations, staff and
  portal. Nothing quotation-specific in it.
- Toolbar: **Configure**, beside the standard Add line and Delete. Add line is an empty row that must get an
  item before Save.
- A line is a sales item or a configurable item (a model's `pricing.quoteItemCode`).
- Configure on one line or on several lines of the same model's item. With nothing selected, a dialog of the
  models' items.
- The configuration writes its lines' prices and its alternative lines into the document, the way a SAP add-on
  writes back to a document line.
- The order copy keeps today's flow: a configured line becomes a real item named by its `U_CF_ItemCode`.

**Non-goals**
- Configuring after posting. A configuration is written only while its quotation is an unposted draft
  (`assertWritable`, unchanged). To re-quote, duplicate it into a new draft.
- Several designs (candidates) quoted as alternatives in one configuration.
- Model-declared line fields, a masterdata picker on a line, a per-line formula, a split basis.
- Keeping models, configurations or drafts in their old shape working.

**Anti-goals**
- A line with no item, or a generic "new item".
- One item linked to two models.
- Anything block-like: lines grouped under a header, lines rebuilt on read, rows the grid treats unlike
  SAP's own.
- A configuration calculated on lines other than the ones the quotation holds.

## 3. Decided with the founder

1. A configurable item is the model's **Quote item code** (`pricing.quoteItemCode`). One item, one model.
2. **Configure** in the grid toolbar:
   - Nothing selected: a dialog lists the models' items. Picking one adds that line and opens its new
     configuration.
   - Lines selected: they are configured together.
3. A part that already exists in SAP is added as a plain line with its own item code. A configured line is
   always on the quote item.
4. **Quantities:**
   - One line configured alone: its Quantity is the main quantity, and each other batch is an alternative
     line.
   - Several lines: as today, the batches multiply the lines' quantities.
5. **The line owns its fields** (approach 1, §4), and they are SAP's DocumentLine fields: the ones ALUMIGRAF's
   grid mapped are added as available columns for every SAP document. Nothing is declared in the model.
6. **Portal: exactly the same.** Its dialog lists published models' items.
7. **No "Add new item"** and no generic new item. Add line must be filled with an item.
8. **Order copy: today's flow** (`U_CF_ItemCode` → item created, put on the quotation line, then copied).
9. **The block goes completely**: as standard SAP documents as possible.

## 4. Approaches

Who owns a configured line's fields:

- **1 — The line owns them (picked).** Draft lines are SAP DocumentLines. A configured line is an ordinary line
  tagged `U_CF_Config`. The configuration keeps its inputs, its calculation and its picked design, reads its
  lines' fields from the draft, and writes their prices back. It never needs SAP to calculate, since it is
  written only on unposted drafts.
- **2 — The configuration owns them, and the grid is a window onto them.** One grid with two owners behind it,
  and the line is not what SAP gets. Rejected.

## 5. Design

### 5.1 The engine reads the lines (`packages/config-engine`)

- `TableDefZ` loses the `items` role. `tables` holds `calc` tables only. These go:
  - `itemsTable()`, `ItemsTable`, `itemsTableOf`;
  - `ITEM_COL`, `ITEM_NAME_COL`, `QTY_COL`, `REQUIRED_ITEM_COLS`, `PRICE_COL`, `COST_COL`, `basisExpr`, `map`;
  - the item-grid rules in `check.ts`;
  - `starterModel`'s item group.
- **The lines are the engine's rows**: the configuration's draft lines, as SAP fields, under the fixed key
  `lines`:
  - every numeric field gives the aggregate `lines_<Field>`, and `lines_count` is the number of lines.
    ALUMIGRAF's `items_salesLength` becomes `lines_Lengh1`, `items_count` becomes `lines_count`;
  - `Quantity` is each line's pieces.
- `check.ts` validates a `lines_<Field>` reference against the DocumentLines fields it is given: the
  Quotations line metadata from `sap_cache`, passed in by the server and by the builder's preview. A field
  SAP does not have is an issue on save.
- **The joint cost is split by quantity**: each line's share = its Quantity over the lines' total (today's
  `basisExpr: "1"`, the only one in use). `shortcut: quantity-weighted only; add a split expression when a
  model needs to weight by area or time.`
- History mappings name a line field as `table: "lines"`, `param: <Field>` (ALUMIGRAF matches its part code
  on `U_CF_ItemCode`).
- **Quote item uniqueness**: `models.save` refuses a quote item code another model of the tenant already uses,
  naming that model.
- The builder: the items table page and its structure placement go. Nothing replaces them.

### 5.2 Draft lines are DocumentLines (`packages/db/src/schema/quotation.ts`)

- `DraftLineZ` is one object with SAP's field names:
  - `ItemCode` (required, non-empty) and `Quantity` (> 0);
  - optionally `ItemDescription`, `UnitPrice`, `LineType`, `WarehouseCode`, `U_CF_Config` (the
    configuration the line belongs to), `U_CF_ItemCode`, `U_CF_CalcPrice` (the configuration's calculated
    price);
  - plus any other DocumentLine field the grid sends.

  Who may send which fields:
  - **Staff:** every field (the Quotations profile's editable `DocumentLines`, as on a posted quotation).
  - **Portal:** only the portal grid's columns (§5.8), which is the trust boundary.
- The `item`, `new` and `block` kinds, `BlockLine` and `ViewLine` go. The view's lines are the stored lines,
  as SAP returns a document's.
- A configuration's lines are the draft's lines tagged with its id: its regular lines are the ones the user
  added, its alternative lines are the ones it wrote (§5.5).

### 5.3 The lines grid (`documents.tsx`)

The draft page and the posted quotation's page use the same declared `documents.tsx` lines table:

- **Available columns for every SAP document**, in the grid's settings, hidden by default as the existing
  extra columns are: `Width1`, `Lengh1` (ALUMIGRAF's other grid fields; `WarehouseCode` is already shown),
  `U_CF_ItemCode` (Part code), `U_CF_Config`, `U_CF_CalcPrice` (Calculated price, read-only). Further fields a
  model reads are added there the same way. A UDF column shows where SAP has the field (QUT1 for Confire's).
- **Add line** (standard): an empty row. The ItemCode value help is SAP sales items (`cfl.salesItems()`), which
  include the quote items. A row without an item fails validation and the page does not save.
- **Configure** (Quotations only, Configurator licence). It writes the quotation at once, so it is disabled
  while the form has unsaved edits (today's rule for such actions):
  - **nothing selected** → the **model items dialog**: each model as quote item code · model name. Picking
    one appends a line on that item (Quantity 1, description the item's name) in a new configuration, then
    opens it;
  - **one configured line selected** → opens its configuration;
  - **lines selected**, all on the same model's quote item, unconfigured or in at most one configuration →
    one configuration over them (the existing one, joined, or a new one), then opens it;
  - anything else is refused with the reason (a plain item, two models, two configurations).
- No other change to the grid. Alternative lines show as any SAP alternative line does (the `LineType`
  column).

### 5.4 Configure (`quotations.configure`, `quotations/drafts.ts`)

`configure({ id, expectUpdatedAt, lines?: number[], modelId? })`. Exactly one of `lines` (positions in the
stored draft) or `modelId` is given. It answers `{ configId }`. In one transaction under `lockWritable`:
- checks what §5.3 checks, server-side;
- creates the `configuration` row (`quotation_id`, `model_id`, `name` = the model's name) or reuses the one
  configuration among the selected lines;
- with `modelId`, appends the new line;
- tags the lines `U_CF_Config` and empties that configuration's calculation, since its lines changed.

`addBlock`, `removeBlock` and `duplicateBlock` go. Removing is deleting lines. The quotation's Duplicate
copies each configuration and re-tags the copied lines with the copy's id.

### 5.5 Calculation, quantities and the write-back

- **Quantities:** the regular lines are the user's. `configuration.batches` holds only the extra quantities:
  - one regular line: absolute quantities; the engine's batches are `[Quantity, …extras]`, and the sole line
    reads quantity 1, as today;
  - several regular lines: multipliers; the regular batch is 1, and each extra `b` gives alternative lines at
    `Quantity × b`.

  The extras are seeded from the model's `batchDefaults`, minus the regular batch and duplicates. When the
  regular line count crosses one (1 → several, or back), they are reset to that seed in the same write.
- **One design per configuration.** `selection` becomes `{ candidateIdx } | null`. A lone candidate is the pick.
  `ConfigSelection` pairs and `validateSelectionPairs` go.
- **The write-back** (`drafts.ts`, the draft's one writer). This is the configuration writing to its document,
  in one transaction under `lockWritable`:
  - sets **`U_CF_CalcPrice`** on its regular lines (the picked design's split at the regular batch), and
    **`UnitPrice`** to the same, unless the user has overwritten it: a `UnitPrice` that differs from the
    line's previous `U_CF_CalcPrice` is the user's and stays;
  - replaces its alternative lines with fresh ones right after its last regular line: each regular line's
    fields copied, `Quantity` per extra batch, that batch's split price as both `U_CF_CalcPrice` and
    `UnitPrice`, `LineType: "dlt_Alternative"`, `U_CF_Config`.

  It runs whenever the configuration's calculation or pick changes (`configs.patch`, `configs.calculate`,
  `configs.select`). An uncalculated configuration, or one with no design picked among several, clears its
  regular lines' `U_CF_CalcPrice` (and a `UnitPrice` the user has not overwritten) and removes its alternative
  lines.
- **A draft save that changes a configuration's regular lines recalculates it and writes back in the same
  request.** That covers a field or Quantity edited, a line deleted, a reorder. The draft write and the
  emptied calculation go in one statement batch (inputs and candidates move together). Then
  `calculateProject`, then the write-back. A calculation that cannot complete leaves it uncalculated with its
  reason, as today.
- Deleting the last regular line of a configuration deletes the configuration (and its alternative lines) in
  the same transaction. A configured line whose `ItemCode` is changed away from its model's quote item is
  refused on save.
- The user overwrites `UnitPrice` like on any SAP line; `U_CF_CalcPrice` keeps what the configuration says,
  side by side. A user's price on an alternative line is lost when the alternatives are rewritten (they are
  replaced whole). `shortcut: alternatives keep no override; match them by line and batch if staff ask.`

### 5.6 Posting (`quotations/post.ts`)

The draft's lines post as stored: header, lines in order, `U_CF_Key` check-then-create, `enterFixed(quoted)`,
`draft` null. `quoted_value` is the sum of each configuration's regular lines as posted, and `quoted_cost` its
regular batch cost from the engine. These are refused, naming the line:
- a line on a quote item outside a configuration;
- a configuration not calculated;
- a configuration with no design picked among several.

`buildQuoteLines`, `quoteBlock`, `sapItemsOf` (the SAP-item swap), `liveBlock` and `postedLines`' grouping go.

### 5.7 The configurator page

- No item grid: the model's parameters, today's form.
- Batches: the extra quantities, labelled as quantities (one line) or multipliers (several).
- Candidates: pick one design.
- The cost rail's per-line money is read from the configuration's lines instead of grid rows.
- Similar configurations fill parameters only and never write a line.

### 5.8 Portal

The portal draft page gets the same `EditGrid` lines with the portal's fixed columns: `ItemCode`,
`ItemDescription`, `Quantity`, `Width1`, `Lengh1`, `WarehouseCode`. This list is also the server's allowlist
for a customer's line fields. Differences from staff:
- Add line's value help is ordered-before plus published models' quote items. `ordered-before.ts` still
  leaves quote items out of its own list.
- Configure's dialog lists published models (Portal + Configurator).
- Prices hidden on a draft, or indicative where the model allows, as today. The stored `UnitPrice` and
  `U_CF_CalcPrice` are stripped from a customer's read otherwise.

**Submit validates at the trust boundary**:
- at least one line;
- every ItemCode either in ordered-before (one read) or a published model's quote item inside a
  configuration;
- quantities > 0;
- every configuration calculated.

`QuotationLines`, the portal's item dialog and `AddBlockDialog` are replaced.

### 5.9 Order copy (`entities/doc-copy.ts`)

Today's flow, unchanged: `partLines` finds open lines whose `U_CF_ItemCode` holds a code other than their
`ItemCode`; `duplicateItem` creates the item from the quote item; `swapLine` puts it on the quotation line;
the copy runs. `uncodedNewItems` becomes **`uncodedConfigured`**: a kept open line tagged `U_CF_Config` with
an empty `U_CF_ItemCode` refuses the copy, naming the line.

### 5.10 Removed

- The block: the `block` line kind, `ViewLine`, `BlockLine`, `packages/ui/src/quotation/` (`QuotationLines.tsx`,
  `lines.ts`), `addBlock` / `removeBlock` / `duplicateBlock`, live block building in `view.ts`, block texts.
- The `new` line kind, `sap_connection.new_item_code`, `sap/new-item.ts`, Settings → SAP's new-item field,
  `NEW_ITEM_*` texts.
- The item grid (§5.1), `ConfigTable`'s item-grid paths, the builder's items table page, `sapItemsOf`.
- `ConfigSelection` pairs.

`bun run dead` must stay clean.

### 5.11 Assistant, MCP, projection

Tools are the procedures, so they follow them:
- `configs_create` becomes `quotations.configure` with `modelId` (creating the draft first when the
  assistant starts one).
- Line fields are set through `quotations.patch` lines.
- `configs_select` takes one candidate.
- `model-guide.ts`, `skills.ts` and `extract.ts` (`read_request`'s proposed rows become proposed lines)
  describe `lines_<Field>` instead of the item grid.

`portal/projection.ts` drops the item table and still never sends a `ModelDef`.

### 5.12 Data (one migration, `db:generate`)

- `sap_connection.new_item_code` dropped.
- `CONFIRE_UDFS` gains `U_CF_CalcPrice` on QUT1 (`db_Float`, `st_Price`, "Confire calculated price"), made by
  `ensureUdfs` like the others; posting refuses while it is missing, as for `U_CF_Config`.
- Every model and model version: the `items` table removed from `tables` and from `structure` groups.
  **ALUMIGRAF's four formulas are fixed by hand in the builder** (`items_salesLength` → `lines_Lengh1`,
  `items_salesWidth` → `lines_Width1`, `items_count` → `lines_count`), and its history mapping moves to
  `lines.U_CF_ItemCode`.
- Configurations: `tables.items` dropped and `selection` reset. Drafts:
  - `item` lines lose `kind`;
  - `new` lines are deleted;
  - `block` lines and their configurations are deleted.

  This is dev data on an unmerged branch.

### 5.13 Texts and docs

New and changed keys in en, es and eu (Basque: no hyphenated compounds): Configure, the model items dialog,
the refusals of §5.3–§5.6/§5.9, Part code, the new line columns' labels where SAP's metadata label is poor.
CLAUDE.md:
- Quotations domain map (no blocks: configured lines, write-back);
- config-engine (no items table; `lines_<Field>`);
- the draft's single writer (`drafts.ts`: `configure`, write-back);
- the `U_CF_ItemCode` order-copy rule.

The 2026-12-06 spec's §5.2/§5.3/§5.11 point here. Operator docs that mention blocks or the item grid.

## 6. Constraints that bind

- The server is the one source of every figure: the write-back's prices are the engine's, written server-side.
- Inputs and candidates move in one statement; a configuration's lines are its inputs.
- `assertWritable` / `lockWritable` on every draft and configuration write; the portal's fences unchanged.
- SAP writes: `U_CF_Key` on create, `prepareWrite` SAP access, ETag on updates; the assistant proposes, MCP elicits.
- No `readAll`; the runtime never reads SAP for lookups (`sap_cache`, the line metadata included).
- Architecture test unchanged.

## 7. Plan order (on the `quotations` branch)

1. Engine: the lines as rows, quantity split, `check.ts` against line metadata; tests ported.
2. Schema and migration; `DraftLineZ`; `drafts.ts` (lines rules, `configure`, write-back, recalculation on save).
3. Post; order copy.
4. Staff app: `documents.tsx` columns, the draft page on the standard grid, Configure and its dialog; configurator page.
5. Portal.
6. Assistant/MCP, removals, texts and docs.

## 8. Left to the builder

- The exact `quotations.configure` input and its i18n keys.
- How the draft page puts `documents.tsx`'s lines table over the draft (the feature is already built on
  `documentFeature`; the custom `lines` template goes).
- Verify on hera: B1 accepts `Lengh1` / `Width1` on QUT1 as posted, and that the quote items (CONFIGURADOR)
  are sales items so `cfl.salesItems()` offers them.

## 9. Calls made without the founder (check these)

- **The write-back**: the configuration writes its prices and alternative lines into the draft as ordinary
  lines, rather than the page building them on read.
- **Saving a draft recalculates every configuration whose lines changed**, and writes back.
- **A `UnitPrice` the user overwrote survives recalculation** (it differs from the previous `U_CF_CalcPrice`);
  only `U_CF_CalcPrice` moves. On alternative lines it does not survive.
- **Order copy refuses a configured line with no Part code** (`U_CF_ItemCode`).
- **One design per configuration**; every batch of it is quoted.
- **Alternatives go right after their configuration's last regular line.**
- **The joint cost is split by quantity only** (no split expression).
- Extra batches reset to the model's defaults when a configuration goes from one line to several, or back.
- Configure with nothing selected appends the line at the end, Quantity 1.
- Quote item codes are unique per tenant (save refuses).
- ALUMIGRAF's formulas are fixed by hand; nothing rewrites formulas.
- The portal's line columns are a fixed list, which is also the customers' allowlist.

## 10. Decided at approval (2026-12-07)

1. **A draft line's identity is SAP's `LineNum`.** The server gives each new line the next number (max + 1, never
   reused within the draft); the grid echoes it. On a save the server merges by `LineNum`: the fields it owns
   (`U_CF_Config`, `U_CF_CalcPrice`, an alternative's `LineType`; a customer's `UnitPrice`) come from the stored
   line, never from the sender, and a configuration's regular lines changed is read off the lines with its tag.
   Fields SAP derives (`LineTotal`, `VisualOrder`, `LineStatus`, `RemainingOpenQuantity`, `Price`, `GrossTotal`,
   `OpenAmount`) are dropped on save. Posting sends no `LineNum`: SAP numbers the document's lines.
2. **hera's test model goes.** Both ALUMIGRAF models quote on `CONFIGURADOR`; `ALUMIGRAF (prueba MCP)`
   (`4525e6e2…`) is deleted by hand once the branch runs, `ALUMIGRAF Configurador` keeps the item.
3. **Part code has a value help.** The `U_CF_ItemCode` column offers SAP's sales items; picking one fills
   `ItemDescription`, `Lengh1` (its `SalesUnitLength`) and `Width1` (its `SalesUnitWidth`). A code SAP does not have
   stays (a new part): the column does not require the value to exist. Staff only (the portal's columns are §5.8's).
4. **A refresh that moves prices writes them and bumps the draft.** A stale configuration (model saved, price list
   or masterdata refilled) is recalculated when read (`liveProject`) and written back; when that changes the draft
   its `updated_at` moves, so an open form's Save is a CONFLICT and its Post a stale command id. The draft view and
   posting bring every configuration of the draft up to date first, as the configurator's read does, so the
   quotation never shows or posts prices older than its configurations. A refresh that moves nothing writes
   nothing.
5. **The configurator page shows no lines** (§5.7 as written): the line's fields are edited on the quotation.
6. **The model builder's preview gets sample lines**: a small grid of `Quantity` and the numeric line fields the
   model reads, preview only, never saved.

Calls made while planning (check these):
- **The write-back's transaction lives with the calculation** (`configurator/config-project.ts` `writeBack`), its
  rules pure in `@confire/db/draft-lines`. §5.5 put it in `drafts.ts`, but the calculation triggers it, and
  configurator/ importing quotations/ would make a folder pair import each other, which the architecture test
  refuses. `drafts.ts` stays the writer of everything else in a draft.
- A posted configuration's lines are frozen into `configuration.tables.lines` at posting, so its read-only page
  still evaluates `lines_<Field>`.
- `commandId` hashes the draft alone: every configuration change that moves the document writes the draft.
- `configs.update` (switch a configuration's model) goes: the line's item names the model (§3.1), and changing it
  is refused (§5.5).
- A line SAP derives fields for, or a field the cached Quotations line schema does not have, is dropped on a
  staff save, never refused.
- The engine's line fields leave out the ones the server writes or SAP derives (`UnitPrice`, `U_CF_CalcPrice`
  and §10.1's derived list): a price never feeds its own calculation.
- A frozen configuration's inputs (`ProjectInputs.tables`) carry its regular lines under `lines`, so a revision
  still shows lines added or removed.
- Duplicating a quotation without the Configurator leaves configured lines and their alternatives out.
- No Configure on a posted quotation: its grid is read-only and its configurations are frozen.
