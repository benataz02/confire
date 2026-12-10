# Configure quotation lines: the line is the configured product

> A portal customer's unposted quotation (the draft) is a request since `2026-12-08-requests-design.md`.

Date: 2026-12-07 · Status: approved by the founder 2026-12-07 (rewritten the same day: staff quote in SAP's create
form, configurations saved apart, prices taken from them) · Amends `2026-12-06-quotations-design.md` (§5.1–§5.3,
§5.5, §5.9–§5.11) on the unmerged `quotations` branch. Big-bang rewrite, no backward compatibility.

## 1. Intent

A quotation works as a standard SAP document. Staff make one in SAP's own create form: it lives in the browser
until Save posts it. On it, the salesperson adds a line with a configurable item (the item a model is linked to)
and configures that line. Several such lines selected together are configured at once as one joint run: one
configuration, one BOM, one routing, n items.

The configuration is saved in Confire's database as it is filled, before the quotation exists. The form takes
each configured line's price from its saved configuration, so what the salesperson sees is what will post.
Posting creates the SAP quotation and links its configurations to it.

Only a portal customer's quotation is stored unposted: the customer's draft, which staff open in the same create
form, filled from it, and post.

The configured block goes completely: a quotation's lines are SAP DocumentLines, in the standard lines grid of
`documents.tsx`, for staff and portal alike. The model loses its item grid; its formulas read the lines' own SAP
fields (`WarehouseCode`, `Width1`, `Lengh1`…).

## 2. Goals, non-goals, anti-goals

**Goals**
- Staff: New quotation is SAP's create form for Quotations (`/Quotations#create`). Its lines grid is the standard
  `documents.tsx` grid; nothing quotation-specific in it but the **Configure** toolbar action.
- A line is a sales item or a configurable item (a model's `pricing.quoteItemCode`).
- Configure on one line or on several lines of the same model's item; with nothing selected, a dialog of the
  models' items.
- The configuration's price (and its alternative-quantity lines) are put on the form's lines from the saved
  configuration, and checked again by the server when posting.
- The order copy keeps today's flow: a configured line becomes a real item named by its `U_CF_ItemCode`.

**Non-goals**
- Staff drafts stored in Confire. A quotation staff abandon before Save is gone (its configurations are
  cleaned up).
- Configuring after posting. To re-quote, Duplicate opens the create form filled from the quotation. *(Superseded by
  `2026-12-08-document-lines-edit-design.md`: a posted quotation's Edit configures its lines.)*
- Several designs (candidates) quoted as alternatives in one configuration.
- Model-declared line fields, a per-line formula, a split basis.
- Keeping models, configurations or drafts in their old shape working.

**Anti-goals**
- A line with no item, or a generic "new item".
- One item linked to two models.
- Anything block-like: lines grouped under a header, rows the grid treats unlike SAP's own.
- A configuration calculated on lines other than the ones the quotation holds.
- A price on the quotation the salesperson did not see.

## 3. Decided with the founder

1. A configurable item is the model's **Quote item code** (`pricing.quoteItemCode`). One item, one model; save
   refuses a quote item another model of the tenant uses.
2. **Configure** in the grid toolbar: nothing selected → a dialog of the models' items, picking one adds that line
   and opens its new configuration; lines selected → they are configured together.
3. A part that already exists in SAP may be a plain line on its own item; a configured line is always on the quote
   item, its part in `U_CF_ItemCode`.
4. **Quantities:** one line configured alone: its Quantity is the main quantity, each other batch an alternative
   line. Several lines: the batches multiply the lines' quantities.
5. **The line owns its fields**, and they are SAP's DocumentLine fields (`Width1`, `Lengh1`, `WarehouseCode`…),
   added as available columns for every SAP document. Nothing is declared in the model.
6. **Portal: the same grid**; its dialog lists published models' items.
7. **No "Add new item"** and no generic new item.
8. **Order copy: today's flow** (`U_CF_ItemCode` → item created or reused, put on the quotation line, copied).
9. **The block goes completely.**
10. **Staff quote in SAP's create form, held in the browser until Save posts it. Only a portal customer's
    quotation is stored unposted.**
11. **A configuration is saved before its quotation exists, belonging to none** until posting links it.
12. **The configurator is its own page**; the unsaved form is kept in the browser's session storage and restored
    on return.
13. **Staff open a portal customer's submitted draft in SAP's create form, filled from it**; Save posts it. Staff
    edits are never stored before posting.
14. **The assistant and MCP fill configurations and propose the SAP quotation**, which the user confirms.
15. **Part code has a value help**: the `U_CF_ItemCode` column offers SAP's sales items; picking one fills
    `ItemDescription`, `Lengh1` (its `SalesUnitLength`) and `Width1` (its `SalesUnitWidth`). A code SAP does not
    have stays (a new part). Staff only.
16. **The model builder's preview gets sample lines**: a small grid of `Quantity` and the numeric line fields the
    model reads, preview only, never saved.
17. **hera's test model goes**: `ALUMIGRAF (prueba MCP)` (`4525e6e2…`) is deleted by hand once the branch runs;
    `ALUMIGRAF Configurador` keeps `CONFIGURADOR`.

## 4. Approaches

Where the price meets the line:
- **1 — The form takes it from the saved configuration (picked).** The configuration answers its lines' prices;
  the form puts them on its lines; posting re-prices from the configuration on the server. Nothing writes a price
  into a stored quotation.
- **2 — The configuration writes into a stored draft.** Needs staff drafts, a server write-back on every
  calculation, freshness marking and line identity. Rejected: more machinery for the same result.

## 5. Design

### 5.1 The engine reads the lines (`packages/config-engine`)

- `TableDefZ` loses the `items` role; `tables` holds `calc` tables only. These go: `itemsTable()`, `ItemsTable`,
  `itemsTableOf`, `ITEM_COL`, `ITEM_NAME_COL`, `QTY_COL`, `REQUIRED_ITEM_COLS`, `PRICE_COL`, `COST_COL`,
  `basisExpr`, `map`, `RESERVED_LINE_FIELDS`, `itemSplit`, `splitWeights`, `typedPrice`, the item-grid rules in
  `check.ts`, `starterModel`'s item group.
- **The lines are the engine's rows**, under the fixed key `lines`: every numeric field gives `lines_<Field>`
  (Σ over the lines), `lines_count` is their number, a field no line has reads 0. `Quantity` is each line's
  pieces; a sole line reads 1 (its quantity is the batch). The engine's line fields leave out `UnitPrice`,
  `U_CF_CalcPrice`, `LineNum` and what SAP derives (`LineTotal`, `VisualOrder`, `LineStatus`,
  `RemainingOpenQuantity`, `Price`, `GrossTotal`, `OpenAmount`): a price never feeds its own calculation.
- `check.ts` validates `lines_<Field>` against the Quotations DocumentLines fields it is given (from `sap_cache`,
  passed by the server and the builder): a field SAP lacks, or one that is not a number, is an issue on save.
  Without them (the builder before metadata loads) any `lines_<Field>` passes. A calc table may not be keyed
  `lines`.
- **The joint cost is split by quantity**: each line's share = its Quantity over the lines' total.
  `shortcut: quantity-weighted only; add a split expression when a model needs to weight by area or time.`
- History mappings name a line field as `table: "lines"`, `param: <Field>`.

### 5.2 Where a quotation lives before SAP

- **Staff: the create form.** `/Quotations#create` is `documents.tsx`'s own create page. Its record is held in
  React state and, while the configurator page is open, in session storage under the form's key (a uuid made with
  the form, also the post's command id). Leaving without Save drops it.
- **Portal: the stored draft** (`quotation.draft`), header and lines with SAP's field names:
  - `DraftLineZ`: `ItemCode` (required), `Quantity` (> 0), optionally `ItemDescription`, `WarehouseCode`,
    `Width1`, `Lengh1`, `U_CF_Config`. A customer writes exactly these (the portal grid's columns are the
    allowlist); no price is ever stored in a draft.
  - The `item`, `new` and `block` kinds, `BlockLine` and `ViewLine` go.
- `configuration.quotation_id` is nullable: null while its staff quotation is unposted. A staff configuration
  with no quotation is visible to the tenant's staff only; one older than 7 days is deleted when another is
  created (`shortcut: no job runner; a scheduled sweep if the table grows`).

### 5.3 The lines grid (`documents.tsx`)

The create form, the posted quotation's page and the portal draft use the same declared lines table:
- **Available columns for every SAP document**, hidden by default as the existing extra ones: `Width1`, `Lengh1`,
  `U_CF_ItemCode` (Part code, §3.15's value help, a value SAP lacks allowed), `U_CF_Config` (read-only),
  `U_CF_CalcPrice` (Calculated price, read-only). A UDF column shows where SAP has the field.
- **Add line** (standard): an empty row; ItemCode's value help is SAP sales items (`cfl.salesItems()`), which
  include the quote items. A row without an item fails validation.
- **Configure** (Quotations create form, Configurator licence):
  - nothing selected → the **model items dialog** (quote item code · model name). Picking one creates the
    configuration with one line (that item, Quantity 1, the item's name), appends the line to the form tagged
    with it, and opens the configurator;
  - one configured line selected → opens its configuration;
  - lines selected, all on the same model's quote item, unconfigured or in at most one configuration → one
    configuration over them (the existing one, joined, or a new one), then opens it;
  - anything else is refused with the reason (a plain item, two models, two configurations, an alternative line).
- Alternative lines show as any SAP alternative line (`LineType`).

### 5.4 Configurations (`configurator/`)

- `configs.create({ modelId, lines })` makes a configuration of that model, with no quotation, over the given
  lines (all on the model's quote item), its extra batches seeded (§5.5), and answers it as `configs.get` does.
  A customer's is `configure` on its draft (§5.8).
- **A configuration keeps a copy of its lines** in `configuration.tables.lines` (their engine fields, in order):
  what it is calculated on. The form is their truth: whenever the form holds a configured line whose fields differ
  from its configuration's copy (on opening the form, on returning from the configurator, on a committed cell
  edit), it sends them with `configs.calculate({ id, lines })`, one call in flight, which empties and
  recalculates in one statement as every input edit does.
- `configs.update` (switch a configuration's model) goes: the line's item names the model.
- **One design per configuration**: `selection` is `{ candidateIdx } | null`; a lone candidate is the pick.
  `ConfigSelection` pairs and `validateSelectionPairs` go.

### 5.5 Prices, quantities and alternatives

- `configuration.batches` holds only the extra quantities. One regular line: absolute quantities; the engine's
  batches are `[Quantity, …extras]`. Several: multipliers; the engine's batches are `[1, …extras]`, each extra `b`
  giving alternative lines at `Quantity × b`. The extras are seeded from the model's `batchDefaults` minus the
  regular batch and duplicates, and reset to that seed when the regular line count crosses one.
- **One pure rule prices the lines** (`@confire/db/draft-lines` `priceLines(lines, configuration)`), used by the
  form to show and by the server to post: for the configuration's regular lines, `U_CF_CalcPrice` = the picked
  design's split unit price at the regular batch, and `UnitPrice` the same unless the user typed over it (a
  `UnitPrice` that differs from the line's previous `U_CF_CalcPrice` is the user's and stays). Its alternative
  lines are replaced, right after its last regular line: each regular line copied per extra batch, that batch's
  price as both prices, `LineType: "dlt_Alternative"`. No pick among several, or not calculated: the calculated
  price and a not-typed `UnitPrice` are removed, and the alternatives.
- The configuration's view answers what the rule needs (its candidates' per-batch outputs, the pick, the
  extras), so the form prices without its own figures. A user's price on an alternative line is lost when the
  alternatives are replaced. `shortcut: alternatives keep no override; match them by line and batch if staff ask.`

### 5.6 Posting (`quotations/post.ts`)

`quotations.post({ commandId, header, lines, quotationId?, dealId?, notify? })` is the create form's Save:
- the server re-prices every configured line with `priceLines` from the configuration as stored (the form's
  copy of the lines is sent first, §5.4, so they agree);
- refused, naming the line: a line on a quote item outside a configuration; a configuration not calculated, or
  with no design picked among several; a configuration of another quotation (staff: one with no quotation;
  a portal draft's post: that draft's);
- `U_CF_Key` = `commandId` (the form's key): a retry finds the document it posted;
- in one transaction after SAP answers: the quotation's Confire side at `quoted` (the portal draft's own row, its
  `draft` null; else a new side), its configurations linked to it, each one's `quotedValue` (its regular lines as
  posted), `quotedCost` (the engine's at the regular batch), its pick, and its lines frozen in `tables.lines`;
  `dealId` links the side to the CRM deal.

`buildQuoteLines`, `quoteBlock`, `sapItemsOf`, `liveBlock`, `postedLines`, `plainLine`, staff drafts' post go.

### 5.7 The configurator page

- *(2026-12-10: one flow in both apps.)* Configure on a document form — staff's create form (a request's included),
  a posted quotation's edit, and the portal's request form — draws the configurator over the form: `?config=<cid>` on
  the form's URL, the form kept in session storage under `?form=<key>` for a reload, mounted beneath the configurator,
  hidden and inert. It opens editing; Save, Cancel, the trail and Back return to the form, focus on Configure, and only
  what the configuration changed moves. Shared in `@confire/ui/configurator`: `Configure.tsx` (the button, the
  product dialog, `useConfigOverlay`, `ConfigOverlay`), `lines.ts` (`configureTarget`, the form store),
  `ConfiguratorPage.tsx` (title, Edit, the Save/Cancel footer, General); `ConfigProcessPage` (staff) and `BlockPage`
  (portal) draw their own sections in it. Staff's `/configurations/$cid` stays for an assistant's link; the portal
  has no route of its own.
- No item grid: the model's parameters, today's form. Batches: the extras, labelled quantities (one line) or
  multipliers. Candidates: pick one. The cost rail's per-line money comes from the configuration's lines.
  Similar configurations fill parameters only.
- Back on the form, the configured lines take the configuration's prices (§5.4, §5.5).

### 5.8 Portal

- The draft page declares its lines as a section `table` (documents.tsx' way) with the portal's columns: `ItemCode`,
  `ItemDescription`, `Quantity`, `Width1`, `Lengh1`, `WarehouseCode`. Add line adds an empty line; `ItemCode`'s value
  help (a `rows` source, searched in the browser) is ordered-before plus published models' quote items
  (`ordered-before.ts` still leaves quote items out of its own list); a model's item is then configured with
  Configure. *(2026-12-10; was an item dialog.)*
- **Configure** exactly as staff's (§5.7), on published models: a new configuration is a **draft**
  (`blocks.create`, `createDraft`): `card_code` the customer's company, `created_by` the seat, no request, no
  quotation — that seat's alone (`writableConfig`; `configVisible` keeps every customer's draft from staff). The
  form tags its lines; the request's Save (`requests.create`, `requests.patch`) links the drafts its lines name in
  the same transaction (`card_code` cleared, `request_id` set) and keeps every configuration's lines copy in step.
  A customer may send `U_CF_Config` only naming one of the request's configurations or its own drafts, on its
  model's quote item. Opening a configuration sends it the form's lines first (`blocks.calculate` with `lines`: a
  no-op when equal). A configuration's write stamps its private request's `updated_at`; the form's Save then guards
  on the newer read when it changed nothing the form writes (`patchInput`), so saving in the configurator never
  makes the request's own Save a conflict. Drafts are swept after 7 days, staff's and the customers' alike.
- Prices hidden on a draft, or indicative where the model allows, as today: indicative ones are `priceLines` on
  read, never stored.
- **Submit validates at the trust boundary**: at least one line; every ItemCode in ordered-before (one read) or a
  published model's quote item in a configuration; quantities > 0; every configuration calculated.
- Staff open a submitted draft in the create form (`/Quotations#create?quotation=<id>`), filled with its header
  and lines and showing its timeline; Save posts it (§5.6 with `quotationId`); Decline stays.

### 5.9 Order copy (`entities/doc-copy.ts`)

Today's flow: `partLines` finds open lines whose `U_CF_ItemCode` holds a code other than their `ItemCode`; the
item is created (or used when it exists), put on the quotation line, and copied. `uncodedNewItems` becomes
**`uncodedConfigured`**: a kept open line tagged `U_CF_Config` with an empty `U_CF_ItemCode` refuses the copy,
naming the line.

### 5.10 Removed

- Staff drafts: the staff side of `createDraft`/`patchDraft`/`deleteDraft`, `duplicateQuotation` (Duplicate now
  opens the create form filled from the quotation, its configurations copied as new ones), the draft page
  (`QuotationPage.tsx`, `save.ts`, `routes/$slug/quotations/new.tsx`, `drafts.$id.tsx`,
  `drafts.$id_.configurations.$cid.tsx`), `quotations.create`/`patch`/`remove`/`duplicate` for staff, and the
  CRM's staff draft (a deal's New quotation opens the create form with `?deal=`).
- The block: `packages/ui/src/quotation/`, `addBlock`/`removeBlock`/`duplicateBlock`, live block building, block
  texts.
- The `new` line kind, `sap_connection.new_item_code`, `sap/new-item.ts`, Settings → SAP's new-item field,
  `NEW_ITEM_*` texts.
- The item grid (§5.1), `ConfigTable`'s item-grid paths, the builder's items table page.

`bun run dead` must stay clean.

### 5.11 Assistant, MCP, projection

- `configs_create` (`configs.create` with `modelId`, `lines`) starts a configuration; in the chat the thread
  becomes its chat. `configs_calculate` takes `lines`; `configs_select` one candidate.
- `post_quotation` takes `{ header, lines }` (configured lines tagged) and is a proposal the user posts (MCP:
  elicited), as today. `quotations_create` and `quotations_patch` go from the tools.
- `model-guide.ts`, `skills.ts` and `extract.ts` describe `lines_<Field>`; `read_request` proposes lines with SAP
  field names.
- `portal/projection.ts` drops the item table and still never sends a `ModelDef`.

### 5.12 Data (one migration, `db:generate`)

- `sap_connection.new_item_code` dropped; `configuration.quotation_id` nullable.
- `CONFIRE_UDFS` gains `U_CF_CalcPrice` on QUT1 (`db_Float`, `st_Price`, "Confire calculated price"), made by
  `ensureUdfs`.
- Staff drafts (`draft` not null, not `from_portal`) are deleted with their configurations, events and files.
- Portal drafts: `item` lines lose `kind`; `new` and `block` lines go, and the blocks' configurations.
- Configurations: `tables.items` dropped, `selection` reset.
- Every model and model version: the `items` table removed from `tables` and from `structure` groups (a group
  left empty goes); a history mapping on it moves to `lines.U_CF_ItemCode` when it named `itemcode`, else goes.
  **ALUMIGRAF's formulas are fixed by hand** (`items_*` → `lines_*`).

This is dev data on an unmerged branch.

### 5.13 Texts and docs

New and changed keys in en, es and eu (Basque: no hyphenated compounds): Configure, the model items dialog, the
refusals of §5.3–§5.9, Part code, Calculated price. CLAUDE.md: the Quotations domain map (staff quote in SAP's
form, portal drafts, configured lines), config-engine (`lines_<Field>`), single writers (configurations with no
quotation; the post linking them), the `U_CF_ItemCode` order-copy rule. The 2026-12-06 spec's sections point here.
Operator docs that mention blocks, staff drafts or the item grid.

## 6. Constraints that bind

- The server is the one source of every figure: the form shows the configuration's prices, the post re-prices.
- Inputs and candidates move in one statement; a configuration's lines are its inputs.
- `assertWritable` / `lockWritable` on every portal draft write and every write to a configuration that has a
  quotation; the portal's fences unchanged.
- SAP writes: `U_CF_Key` on create, `prepareWrite` SAP access, ETag on updates; the assistant proposes, MCP
  elicits.
- No `readAll`; the runtime never reads SAP for lookups (`sap_cache`, the line metadata included).
- `scripts/architecture.test.ts` unchanged.

## 7. Plan order (on the `quotations` branch)

1. Engine: lines as rows, quantity split, `check.ts` against line metadata.
2. Schema, migration, UDF, `draft-lines` (`priceLines`).
3. Configurations: lines copy, `configs.create`, one pick, no quotation.
4. Posting, the portal draft's post, order copy, removals of staff drafts.
5. Models: unique quote item, line fields at save.
6. Staff app: grid columns, the create form with Configure and session storage, configurator page, builder.
7. Portal.
8. Assistant/MCP, texts and docs.

## 8. Left to the builder

- Exact procedure inputs and i18n keys.
- Verify on hera: B1 accepts `Lengh1` / `Width1` on QUT1 as posted.

## 9. Calls made without the founder (check these)

- A typed `UnitPrice` on a configured line survives a new price (it differs from the previous `U_CF_CalcPrice`);
  on an alternative line it does not.
- Alternatives go right after their configuration's last regular line.
- The joint cost is split by quantity only.
- Extra batches reset to the model's defaults when a configuration goes from one line to several, or back.
- Configure with nothing selected appends the line at the end, Quantity 1.
- A staff configuration with no quotation is any staff member's of the tenant to open (not its creator's only),
  and is deleted after 7 days unposted.
- The form sends a configured line's changed fields to its configuration on each committed cell edit.
- Lines need no `LineNum` (the earlier §10.1): staff send whole lines at posting, a customer's `U_CF_Config` is
  checked instead of kept.
- `configs.update` (switch model) goes.
- Order copy refuses a configured line with no Part code.
- Duplicating a posted quotation without the Configurator leaves its configured lines out.
- ALUMIGRAF's formulas are fixed by hand; nothing rewrites formulas.
