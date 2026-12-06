import { z } from "zod";
import { toolDefinition, type AnyServerTool } from "@tanstack/ai";
import { visualsFor, type ModelDef, type VisualIO } from "@confire/config-engine";
import type { SaveZ } from "../masterdata/router.ts";
import { TENANT_HEADER } from "../platform/tenant.ts";
import { callCtxOf, type CtxOf } from "./tools.ts";

// The model guide (spec 2026-12-02-model-guide-design.md §1): what a configuration model can hold and
// how the engine reads it, by topic, so one call costs little context. One copy: the model skill
// points here, and the same tool answers in the chat and over MCP. Every claim is the engine's;
// model-guide.test.ts holds the lists to the engine's and runs the worked example through it. The
// examples are the guide's own: no workspace's model, masterdata, field, code or filter is quoted.

const WORKFLOW = `# How you work on a model

Read before you plan or ask
- The model (model_get), always the masterdata (masterdata_list — a list you would create may exist), SAP's price lists and items (b1_read on PriceLists and Items; b1_find for another set), the other models (configs_models). Ask only what nothing settles, one question at a time.
- Read this guide's topic for every part you will touch before you plan it.
- A model that can be saved needs \`pricing.priceList\` (a B1 PriceListNo) and \`pricing.quoteItemCode\` (the generic SAP item a quotation line is posted on when a part has no item of its own): read them from SAP and let the admin pick. It also needs its one items grid (topic tables). What the admin leaves for later stays empty — never a placeholder or a made-up code.

Plan, confirm, apply, explain
1. Plan in plain words and short lines: each field (label, type, control, options, default, when it shows, when it is required), the computed values, each rule and its message, the tables and the items grid's extra columns, the BOM and routing, how the price is built, and the masterdata you will create, from what.
2. Confirm. In Confire's chat: ask_user "Build it like this?" with the plan in \`detail\`, then stop; the admin's answer is their next message. Over MCP (the admin's own Claude or ChatGPT): show the plan in the conversation and wait for the admin's yes.
3. Apply: the masterdata first (a model names it), then the model, in one patch or a few. A refusal names every problem with its path: fix them all and send again.
   - In the chat you save nothing: model_edit and model_restore lay unsaved edits on the builder and the admin's Save stores them; masterdata_propose shows a card the admin creates with a click, and your turn ends there.
   - Over MCP, model_edit, model_restore and masterdata_propose save — each only after the admin accepts it in their client, which shows exactly what will be saved. A model change is a new version; the builder's Versions tab restores an earlier one. A model edit must leave the model with no problem at all (model_get lists them): fix the ones already there in the same patch.
4. Explain what you defined and where it sits in the builder (the Settings, Parameters, Rules, Outputs and History tabs), and any problem left that needs the admin. Never say something was saved unless the tool's answer says so.

The patch (model_edit)
- \`parameters\`, \`computed\`, \`tables\` and \`visuals\` go per item: \`upsert\` whole items (matched by \`key\`), \`remove\` keys, \`order\` (every key) when the sequence changes.
- Every other part goes whole: \`structure\`, \`constraints\`, \`bom\`, \`routing\`, \`pricing\`, \`history\`, \`batchDefaults\`, \`name\`, \`description\`, \`instructions\`; null removes an optional one (\`description\`, \`instructions\`, \`history\`).
- A parameter exists only while a group places it: whenever you add, move or remove one, send \`structure\` whole (topic structure).
- Keys are identifiers (letters, digits and _, not starting with a digit), stable and in English; labels, titles, messages and option labels are in the admin's language.
- \`instructions\` is free text for the assistant that configures this model: how to read a request for it, which field to pick when. \`description\` is the builder's subtitle.

What you never do
- Delete a model or a masterdata, publish a model to the portal, duplicate a model.
- Write a visual's code: a Confire developer writes visual kinds. You may place a kind this workspace has (topic visuals).
- Invent a value: item codes, price lists, operations and a masterdata's rows come from SAP, the admin or their files.
- Write a function the formula language does not have (topic formulas).`;

const PARAMETERS = `# Parameters

A parameter is a field the user fills: \`{ key, label, type, ui, ... }\` in \`parameters\`.

\`type\`: \`string\`, \`number\` or \`boolean\`. A multicombo's \`type\` is its options' type (usually string); its value is the list of picked keys.

\`ui\` — the control:
- \`input\`: a free number or text.
- \`textarea\`: free text over several lines.
- \`dropdown\`: a plain list showing every option. Over a query masterdata of more than 200 rows it becomes a value help anyway.
- \`select\`: over a query masterdata, a value help — a dialog searching the cached rows, its columns shown; over a manual list or a table, a plain list like dropdown. Use it for big SAP lists: items, materials.
- \`radio\`: one button per option, all seen at once; for two to five options.
- \`checkbox\`: a boolean.
- \`multicombo\`: several options at once; the value is the list of picked keys. Formulas read it only with HAS, ISBLANK and SELECTED (topic formulas). It drives which groups show: \`visibleWhen: HAS(finish, "anodised")\`.
- \`slider\`: over a range domain (min to max by step, the figure shown beside it), or over a short options list — one stop per option, in order (2, 4, 8 passes).

\`domain\`: \`{ kind: "range", min, max, step? }\` or \`{ kind: "options", ref }\` (topic options). No domain: a free value.

Required
- \`mandatory: true\`: the quote waits for it (an asterisk; the configured product lists it as missing).
- \`requiredWhen: "<formula>"\`: required only while it holds; one that cannot evaluate yet requires nothing yet.
- A default that fills the field counts as an answer. A hidden field is never required.

\`visibleWhen: "<formula>"\`: the field shows while it is true; one that cannot evaluate yet shows. A hidden field is null: its entry and its default are ignored, every formula and rule reads it as unset, it is never required, never billed (\`priceExpr\`) and never a candidate dimension. Hiding a group or section hides every field in it (topic structure).

\`defaultExpr\`: fills the field until the user types a value, and follows what it reads — a sheet length defaulting to \`format_length\` changes when another format is picked. One that cannot evaluate (a field it reads is unset) leaves the field empty; it never errors. It must not read the field itself: that never evaluates, and the field never gets a default. A multicombo's default is no formula: it is the keys to preselect, comma-separated (\`digital\` or \`digital, screen\`), unquoted.

\`readonly: true\`: shown, never typed over — a figure a default sets from other fields (a price read off the picked material).

\`excludeFromDomains: true\`: every visible field with options (or a boolean) left unpicked is a dimension of the candidates — the calculation prices each of its options (topic pricing). This takes the field out: left empty it stays empty. Set it on every options or boolean field that only carries a value (a price unit, a warehouse, an optional extra, a method that has a default the user rarely changes). A combination table refuses a field that has it. A free number or text (no options) is never a dimension and needs none.

\`unit\`: shown beside the value (mm, min, m²). \`help\`: an info tip beside the label, and what the assistant reads when it configures — say how to pick ("over 3 mm thick: router").

\`priceExpr\`: a cost per finished unit for the field's current value, added to the unit cost as "other" (topic pricing): \`IF(protectiveFilm, partArea * 1.5, 0)\`. Only a visible field bills; one that cannot evaluate adds nothing.

Computed values (\`computed: [{ key, expr, param? }]\`): a value derived from others, never entered, read by every formula like a parameter. \`param\` is the parameter the builder draws it under (and deletes it with). One may read another; a cycle is refused. One that cannot evaluate is unset, and so is everything reading it.

A parameter exists only while a group in \`structure\` places it (topic structure). Its key, a computed value's, a table's and a visual's share one namespace with the values the engine derives (\`<param>_<column>\`, \`<table>_<column>\`, \`<visual>_<output>\`): a collision is refused.`;

const OPTIONS = `# Options: where a field's choices come from

\`domain: { kind: "options", ref }\`, the ref one of:
- \`{ source: "manual", options: [{ value, label? }] }\`: a few fixed choices written in the model. \`value\` is what is stored and what formulas compare (\`printing == "digital"\`); \`label\` is what the user sees (absent: the value). A number option is a number (\`{ "value": 4 }\`), not "4".
- \`{ source: "table", table: "<masterdata name>" }\`: a masterdata table maintained in Confire — many choices, or choices carrying figures (a format's length and width, a speed per option).
- \`{ source: "query", table: "<masterdata name>" }\`: a masterdata query cached from SAP or Beas — items, materials, warehouses, operations: what SAP holds.

The masterdata's first column is the key (the value stored), its second the label. Every column of the picked row — the key and hidden ones included — is a value formulas read as \`<param>_<column>\`: a \`material\` over a query with columns ItemCode, ItemName and PurchaseUnitHeight gives \`material_ItemCode\`, \`material_ItemName\` and \`material_PurchaseUnitHeight\`. They are unset until a row is picked, and for a value no longer in the masterdata.
- \`columns: ["ItemName", ...]\`: what the picker shows beside the key; absent, every column. It never limits what formulas read.
- \`where: { col, values }\`: only the rows whose \`col\` is one of \`values\` (compared as text). One masterdata serves several fields: one operations catalogue, each field its own group of operations (\`where: { col: "OpGroup", values: ["CUT"] }\`).
- \`valueCol\`, \`labelCol\`: only on old models; leave them out.

A query of more than 200 rows is partial: the form holds only its start, so a field over it is picked through the value help, never offered whole and never a candidate dimension. Never list such a masterdata's rows in a plan or a rule: let the user pick.

A boolean needs no domain: Yes or No.

In a calculation table or the items grid an options column takes the same \`ref\`; its picked row is read in that row as \`<column>_<source column>\` (topic tables).`;

const MASTERDATA = `# Masterdata

A masterdata is a named list the workspace shares; models name it (a field's or column's \`ref.table\`, a LOOKUP, \`history.table\`, \`pricing.operationTable\`). Two kinds:
- table — kept in Confire: \`{ name, kind: "table", columns: [{ key, label, type }], rows: [[...], ...] }\`, one cell per column in each row, in order; \`type\` string, number or boolean. For the shop's own figures: formats and their sizes, speeds per option, steps of a price.
- query — cached from SAP: \`{ name, kind: "query", query: { target, query: { entitySet, filter?, orderby? }, columns, labels?, hidden?, syncMinutes? } }\`. For what SAP holds: items, materials, warehouses, Beas operations and resources. Confire keeps its rows in a cache; a configured product never calls SAP for them.

A query's fields
- \`target\`: \`b1\` (SAP Business One) or \`beas\`.
- \`entitySet\`: the set to read (Items, Warehouses, OperationsCatalog…); masterdata_entities lists them.
- \`columns\`: the fields read; the first is the key, the second the label. What is stored is what SAP answered to a test read.
- \`filter\`: OData with SAP's typed values — masterdata_fields gives each field's kind and the values a filter compares it with. B1: text and enum members in single quotes (\`ItemsGroupCode eq 120 and SalesItem eq 'tYES'\`, \`ItemType eq 'itItems'\`), the functions \`startswith(ItemCode, 'SHT-')\` and \`contains(ItemName, 'steel')\`, \`and\`, \`or\`, \`not\`. Beas: only \`<field> <operator> <value>\` — eq, ne, gt, ge, lt, le, and like, startwith, endwith written between field and value; no functions, no \`in\` and no date; booleans bare \`true\`/\`false\`.
- \`orderby\`: a field, \`desc\` for descending (\`ItemCode\`, \`OperationId desc\`). Always give one: Beas reads in pages only with an order.
- \`labels\`: \`{ column: header }\` for the value help. \`hidden\`: columns the value help does not show — still read, still \`<param>_<column>\`.
- \`syncMinutes\`: minutes after which a read refreshes the cache in the background; absent, the admin refreshes it on its page.

The operations catalogue (\`pricing.operationTable\`): a Beas OperationsCatalog query whose columns include OperationId (first), Description, ResourceId, SetupTime, ProductionTime, QuantityPer and CostRate — the figures a linked routing line reads (topic pricing) — plus whatever splits it per field (a group column for \`where\`). Hide the figures from the value help; give it a \`syncMinutes\` so the times follow Beas.

How you make one
1. masterdata_list: it may exist. A field over an existing one needs nothing new.
2. A query: masterdata_entities (the set; b1_find or beas_schema search them by name), masterdata_fields (its fields and the values a filter compares; b1_schema or beas_schema add keys and references), a few rows with b1_read or beas_read when a filter's values are unknown (the item groups, a code's spelling), then masterdata_queryPage — the columns SAP answers and the first rows. Propose only a query that answered.
3. masterdata_propose: no \`id\` creates one; an \`id\` replaces that masterdata whole. A rename is carried into every model naming it. A name cannot contain \`"\`.
4. A rows file the admin dropped may become a table's rows.
Never delete one: the admin does, on its page, once no model names it.`;

const FORMULAS = `# The formula language

One expression, the same language everywhere: defaults, visibility, requiredWhen, priceExpr, computed values, rules, table columns, the items grid's basis, visual inputs, BOM and routing lines.

Literals: numbers (\`12\`, \`0.5\`), text in double quotes (\`"digital"\`; \`\\"\` for a quote inside, \`\\\\\` for a backslash), \`true\`, \`false\`, \`null\`.

Operators, loosest first: \`c ? a : b\`; \`||\`; \`&&\`; \`==\` \`!=\` \`<\` \`<=\` \`>\` \`>=\`; \`+\` \`-\`; \`*\` \`/\` \`%\`; then \`!\` and unary \`-\`. Parentheses group.
- \`==\` and \`!=\` compare numbers, text and booleans exactly: text is case-sensitive and the type counts (\`"4" == 4\` is false). Compare an option with its value, never its label.
- Arithmetic and \`<\` \`<=\` \`>\` \`>=\` take numbers only; \`+\` never joins text (CONCAT does). Dividing by zero is an error.
- \`&&\`, \`||\`, \`!\`, a \`? :\` and an IF's condition take booleans only: write \`holes > 0\`, not \`holes\`.

Functions — exactly these twelve:
- IF(condition, then, else).
- MIN(a, b, ...), MAX(a, b, ...): numbers, one or more.
- ROUND(n, digits): \`ROUND(1.256, 2)\` is 1.26; digits left out, a whole number.
- CEIL(n), FLOOR(n), ABS(n).
- CONCAT(a, b, ...): text; numbers and booleans as written; an empty or null value adds nothing; a multicombo cannot be joined.
- ISBLANK(field): true when it is unset, null, "" or an empty list. SELECTED(field): the opposite.
- HAS(field, "key"): whether a multicombo holds that key; unset or empty, false. On any other field it is an error.
- LOOKUP("Masterdata", "keyColumn", key, "valueColumn"): one cell of a masterdata row, the masterdata and columns named in string literals. No such row is an error. A field that picks the row reads it better as \`<param>_<column>\`.
Nothing else is a function: any other name followed by ( is refused.

Unset values
A field nobody filled (and no default fills) is unset. ISBLANK, SELECTED and HAS read it as empty; any other read makes the formula undecidable, and an undecidable formula leaves its value unset: a default does not fill, a computed value stays unset, a visibility shows, a requiredWhen requires nothing, a rule waits. That never breaks the form.
In the BOM, the routing and the price it is different: every formula of a line that applies, and every priced figure, must evaluate — an unset value, a division by zero, HAS on a single-value field or a missing LOOKUP row there fails the whole calculation. Guard: \`IF(SELECTED(x), ..., 0)\`, or a line \`condition\`.

What a formula reads
- every parameter and computed value, by key;
- \`<param>_<column>\`: the picked row's columns (topic options);
- \`<table>_count\` and \`<table>_<number column>\`: a table's rows and each number column's sum over every row (topic tables);
- \`<visual>_<output>\`: a placed visual's outputs (topic visuals);
- in a table column's formula: the row's own earlier columns, and \`<column>_<source column>\` of a pick in that row;
- in BOM and routing lines only: \`qty\`, the batch quantity being priced;
- in a Beas-linked routing line's setup, run and rate only: \`beasSetup\`, \`beasRun\`, \`beasRate\` (topic pricing).
Any other name is refused by the save gate ("unknown identifier").`;

const STRUCTURE = `# Structure: where everything is drawn

\`structure: { sections: [{ key, title, visibleWhen?, groups: [{ key, title, visibleWhen?, params: [keys] }] }] }\` — the form's sections in order, each with its groups (titled blocks), each listing what it draws, in order: parameter, table and visual keys.
- A parameter exists only while a group places it: one placed in no group is dropped whenever a patch is laid over the model (model_edit, a save), with the computed values drawn under it. Place each key once.
- A computed value is not placed: it is drawn under its \`param\`.
- A table or visual key in a group draws it there (a table across the form, a visual beside the group's fields). A group draws one visual at most. A table placed nowhere is not drawn.
- \`visibleWhen\` on a section or group hides everything in it, exactly as each field's own would (hidden fields are null), and its tables' rows count for nothing (\`<table>_count\` and sums 0).
- The items grid is always shown: no \`visibleWhen\` on its group or on its section (refused). Put rules on the fields beside it, or give the grid a group of its own.
- Section keys are unique; a group's key is unique within its section. Keys are identifiers.
- model_edit sends \`structure\` whole: all of it, every time you add, move or remove a field.`;

const TABLES = `# Tables

\`tables: [...]\`, each \`{ key, title, role, columns }\`, placed in a group like a field (topic structure).

Calculation tables (\`role: "calc"\`, \`minRows?\`, \`maxRows?\`): rows the user fills — holes, cut-outs, colours, repeated operations. Formulas outside the table read \`<table>_count\` (its rows) and \`<table>_<column>\` (a number column's sum over every row). That is the whole interface: no formula outside the table reads one row.

The items grid (\`role: "items"\`, exactly one per model: save refuses a model without it): the parts quoted, one quotation line per row, and nothing else — a configured product with no row whose quantity is above 0 cannot be quoted. The rows share the configured product's one BOM and routing; the total cost and price are split over them.
- Fixed columns: \`itemcode\` and \`itemname\` (string) and \`quantity\` (number), required on every row. \`unitcost\` and \`unitprice\` are the grid's own columns (the split's figures): never a column key of yours.
- One row: its quantity reads 1 and the grid hides it — the batch quantity being priced is the quantity. Several rows: a row's quantity is how many of that part one unit of the batch holds; its line's quantity is that × the batch quantity.
- \`basisExpr\`: what cost and price are divided in proportion to, evaluated per row (its columns in scope) and weighted by its quantity: \`"1"\` splits by quantity alone, \`length * width\` by area.
- \`map: { column: "DocumentLine field" }\`: a column's value sent to its quotation line: \`itemname\` → ItemDescription, a length → Lengh1 (SAP's own spelling), a width → Width1, a warehouse → WarehouseCode, a text → FreeText. Never ItemCode, Quantity, UnitPrice or LineNum: Confire fills them from the split.
- A row whose \`itemcode\` is an SAP item is quoted as that item. Any other code is a part with no item yet: its line is posted on \`pricing.quoteItemCode\`, with the code in the field \`itemcode\` maps to — keep \`itemcode\` → U_CF_ItemCode in the map.

Columns: \`{ key, label, type, unit?, required?, cell }\`, \`cell\` one of:
- \`{ kind: "input" }\`: typed per row; an empty cell reads as 0, "" or false.
- \`{ kind: "options", ref }\`: picked, with the refs a parameter takes (topic options). An empty cell over a manual list or a table reads as its first option; over a query it reads as 0 or "" until picked.
- \`{ kind: "formula", expr }\`: computed per row from the model's values and the row's earlier columns, in declaration order (a later column is unknown to it). A value the user types over it is kept as an override; clearing the cell hands it back to the formula. One that cannot evaluate leaves the cell empty.
- A pick's row is read in its row as \`<column>_<source column>\`: \`itemcode_ItemName\`, \`itemcode_SalesUnitLength\` — empty until picked, so a column formula over a query pick is empty until then.
- \`required: true\`: every row needs a value before the quote (code, name and quantity always do).
- Column keys are identifiers, unique in the table; \`count\` is taken (\`<table>_count\`). A row's cells shadow model values of the same name.

Sums, not rows: \`items_length\` is every row's length added up. A formula meaning "the part's length" holds for one row only — \`IF(items_count == 1, items_length, null)\`, or a rule \`items_count == 1\` — or is written per row, in a column of the grid. The same goes for a calculation table's formula reading \`items_<column>\`.`;

const RULES = `# Rules (\`constraints\`)

Expression rules: \`{ kind: "expr", when?, assert, message }\`. While \`when\` holds (absent: always), \`assert\` must be true; \`message\` (required, in the admin's language) is what the user is told. A rule that cannot evaluate yet waits.
- Every field it reads filled: false is a conflict — the message shows on those fields, and no candidate is priced while it stands.
- One field it reads still open, with options: each option that would make it false is removed from that field, the message saying why. Two open: an option goes when no option of the other could make it hold. More than two: nothing is removed; it is checked once they are filled.
- \`when\` says the case, \`assert\` what must hold: \`when: HAS(printing, "screen")\`, \`assert: colours <= 4\`.

Combination tables: \`{ kind: "table", params: [two or more keys], rows: [[values, in params' order], ...], mode: "allow" | "forbid" }\`.
- \`allow\`: only the listed combinations are possible; an option in no row still possible is removed, and a filled combination not listed is a conflict.
- \`forbid\`: the listed combinations are impossible; with one field left open, the option completing a listed row is removed, and a filled listed combination is a conflict.
- Every field needs options (or is a boolean), and none may have \`excludeFromDomains\` (refused). Values are the options' values, typed: numbers as numbers.

A removed option is greyed with the rule's message (gone, in a multicombo); a candidate never holds one.`;

const PRICING = `# BOM, routing and price

Every figure is per finished unit, priced at each batch quantity (\`batchDefaults\`, e.g. [1, 10, 100], or the quantities the client asks).

BOM lines (\`bom\`): \`{ itemCode, qty, condition?, desc? }\`, every one a formula.
- \`itemCode\`: the SAP item consumed — a literal (\`"INK-UV"\`) or a field holding the code (\`material\`, \`material_ItemCode\`). Its price is read from \`pricing.priceList\`; an item the list does not price costs 0 and is flagged on the configured product, never an error.
- \`qty\`: per finished unit, in the item's unit — sheets per piece, \`ROUND(1 / piecesPerSheet, 4)\`. Never per batch: the batch multiplies it. \`qty\` (the batch quantity) is in scope for what depends on the batch: a fixed 0.5 l per batch is \`0.5 / qty\`.
- \`condition\`: the line counts only while true. \`desc\`: the line's text (\`material_ItemName\`, \`"UV ink"\`).

Routing lines (\`routing\`): \`{ setupMin, runMinPerUnit, ratePerHour, condition?, resource?, desc?, operationId? }\`.
- \`setupMin\`: minutes per batch; \`runMinPerUnit\`: minutes per unit; \`ratePerHour\`: cost per hour — formulas. \`resource\` and \`desc\`: plain text, not formulas.
- Linked to a Beas operation: \`operationId\` is a formula giving its OperationId — a literal (\`"CUT-LASER"\`) or a field picking one from the operations catalogue (\`machiningOp\`). Its setup, run and rate may then read the catalogue's current figures: \`beasSetup\` (SetupTime, minutes), \`beasRun\` (ProductionTime ÷ QuantityPer, minutes per unit) and \`beasRate\` (CostRate, per hour) — so the line follows Beas: \`setupMin: "beasSetup"\`, \`runMinPerUnit: "beasRun * cutLength / 1000"\`. An empty resource or desc takes the catalogue's. It needs \`pricing.operationTable\` (topic masterdata); an operation the catalogue lacks counts 0 and is flagged. Its \`condition\` cannot read the figures.

The price, exactly as computed:
- materials per unit = Σ over the BOM lines that apply: qty × the item's price
- operations per unit = Σ over the routing lines that apply: (setupMin ÷ batch quantity + runMinPerUnit) ÷ 60 × ratePerHour
- other per unit = Σ over the visible fields: priceExpr
- unit cost = materials + operations + other
- unit price = unit cost ÷ (1 − margin ÷ 100); batch total = unit price × batch quantity.
\`pricing.margin\` is a share of the price, in percent, from 0 to under 100: a margin of 20 on a cost of 80 prices 100 — not 96, it is no markup. A configured product may override it.

\`pricing\`
- \`priceList\`: the B1 price list (its PriceListNo) BOM items are priced from — required.
- \`quoteItemCode\`: the generic SAP item a line is posted on when its part has no SAP item — required.
- \`operationTable\`: the operations catalogue query, by name — required once a routing line is linked.
- \`margin\`.
\`batchDefaults\`: the quantities priced by default, whole numbers above 0.

Candidates: every visible field with options (or a boolean) that is unpicked and has no \`excludeFromDomains\` is a dimension — the calculation prices every possible combination of their options, at most 200, and the user compares them side by side. A field over a partial query (more than 200 rows) never is. Leave open only what is worth comparing (two cutting methods); give the rest a default or \`excludeFromDomains\`.

In the BOM, the routing and the price an error fails the whole calculation (topic formulas): guard what may be unset.`;

const VISUALS = `# Visuals

A visual is a drawing with its own calculation — a sheet layout, a nesting — written by a Confire developer for a workspace. A model places one: \`visuals: [{ key, kind, title?, inputs: { <input>: "<formula>" } }]\`, its key in a group's \`params\` (one per group, drawn beside the group's fields). Every declared input takes a formula over the model's values (never the visual's own outputs). Its outputs are values every formula reads as \`<visual key>_<output>\`: a visual \`layout\` with an output \`pieces\` gives \`layout_pieces\`. While an input is unset or of the wrong type the outputs are unset, and a visual never fails the calculation. One placed in no group still computes.`;

const HISTORY = `# Similar past quotes (\`history\`)

\`history: { table, mappings, display }\` — the configured product lists the most similar rows of a masterdata query, so the user can reuse a past price or choice.
- \`table\`: the masterdata query of past cases (past quotation lines, the items sold).
- \`mappings: [{ param, table?, column, match, weight? }]\`: a field — or, with \`table: "items"\`, an items grid column that is not a formula — compared with the query's \`column\`. \`match\`: \`exact\` (the same value, ignoring case and outer spaces), \`contains\` (the row's value contains the field's), \`closeness\` (numbers only: nearer scores higher, over the column's range). \`weight\` (default 1): how much it counts.
- A row's score: Σ weight × match over the mappings whose field is filled, ÷ their weights. An items-grid mapping matches a past row against each grid row and keeps the best.
- \`display\`: the query's columns shown for each similar row.`;

const PITFALLS = `# Mistakes to avoid

Each: the mistake — what it does — the fix.

- A key renamed while formulas still name it — the save gate refuses: "unknown identifier". — Rename it everywhere it is read (defaults, visibility, rules, computed values, table columns, visual inputs, BOM, routing) in the same patch.
- A field named like a derived value: \`material_density\` beside \`material\` over a masterdata with a \`density\` column, or \`holes_count\` beside a table \`holes\` — refused ("collides", "already taken"). — Another key.
- A BOM quantity per batch — the material is multiplied by the batch twice. — \`qty\` per finished unit.
- The margin read as a markup — the price is off: a margin of 25 on a cost of 75 prices 100, not 93.75. — The margin is a share of the price.
- A default that reads its own field (\`setup\` defaulting to \`colours * setup\`) — it never evaluates; the field stays empty, with no error. — Read another field or a computed value.
- HAS on a single-value field (\`HAS(method, "laser")\` on a dropdown) — once the field is picked, the form stays silent but a BOM or routing line, or a priced figure, with it fails the whole calculation ("HAS expects a multi-value parameter"). — \`method == "laser"\`; HAS only on a multicombo.
- An option compared with its label, or in other capitals (\`printing == "Digital print"\` when the value is \`digital\`) — never true, silently. — Compare with the value exactly as written.
- A field with options or a boolean that only carries a value, with neither a default nor \`excludeFromDomains\` — the candidates multiply (every option priced, capped at 200). — \`excludeFromDomains\`, or a default.
- A multicombo with neither a default nor \`excludeFromDomains\` — left empty it becomes a candidate dimension one option at a time, and HAS on it then fails the calculation. — A default (its keys), or \`excludeFromDomains\`.
- \`excludeFromDomains\` on a field a combination table names — refused. — Remove one or the other.
- An items-grid sum read as the part's value (\`items_length\` with several rows) — the parts' lengths added up. — \`IF(items_count == 1, items_length, null)\`, a rule \`items_count == 1\`, or a column formula per row.
- A query pick in a table read before it is picked (\`itemcode_SalesUnitLength\`) — empty until picked; in a line formula, a failed calculation. — Guard it, or write the figure per row.
- A line formula reading a field that may be unset or hidden — the calculation fails. — \`IF(SELECTED(x), ..., 0)\`, or a \`condition\` on the line.
- A number option written as text (\`"4"\`) compared with a number — never equal. — Numbers as numbers, in options, rules and rows.
- Routing figures in the wrong unit — setup is minutes per batch, run minutes per unit, the rate per hour; Beas' run time is per its QuantityPer, which \`beasRun\` already divides.
- \`visibleWhen\` on the items grid's group or section — refused. — Put it on the other fields or groups.
- A field added without placing it in \`structure\` — dropped. — Send \`structure\` whole with it placed.
- A rule with an empty message — refused. — Say what the user is told.
- A placeholder for what the admin has not decided (\`quoteItemCode: "TODO"\`, a made-up item code) — it saves and quotes wrong. — Leave it empty and say so.`;

// --- The worked example: data, so the example the AI reads is the one the tests run ---------------

type Save = z.infer<typeof SaveZ>;
/** A masterdata of the example as masterdata_propose takes it; a query with a few rows as its cache
 *  could hold them, which the example's tests resolve against. */
export type ExampleMasterdata = Save & { sample?: Record<string, string | number>[] };

export const EXAMPLE_MASTERDATA: ExampleMasterdata[] = [
  {
    name: "SalesItems", kind: "query",
    query: {
      target: "b1", query: { entitySet: "Items", filter: "ItemsGroupCode eq 120 and SalesItem eq 'tYES'", orderby: "ItemCode" },
      columns: ["ItemCode", "ItemName", "SalesUnitLength", "SalesUnitWidth"],
      labels: { ItemCode: "Item", ItemName: "Description", SalesUnitLength: "Length", SalesUnitWidth: "Width" },
      hidden: ["SalesUnitLength", "SalesUnitWidth"], syncMinutes: 240,
    },
    sample: [
      { ItemCode: "PNL-0001", ItemName: "Door sign 300 × 200", SalesUnitLength: 300, SalesUnitWidth: 200 },
      { ItemCode: "PNL-0002", ItemName: "Machine plate 120 × 80", SalesUnitLength: 120, SalesUnitWidth: 80 },
    ],
  },
  {
    name: "SheetMaterials", kind: "query",
    query: {
      target: "b1", query: { entitySet: "Items", filter: "startswith(ItemCode, 'SHT-') and InventoryItem eq 'tYES'", orderby: "ItemCode" },
      columns: ["ItemCode", "ItemName", "PurchaseUnitHeight"],
      labels: { ItemCode: "Item", ItemName: "Material", PurchaseUnitHeight: "Thickness" },
      hidden: ["PurchaseUnitHeight"], syncMinutes: 240,
    },
    sample: [
      { ItemCode: "SHT-AL3", ItemName: "Aluminium sheet 3 mm", PurchaseUnitHeight: 3 },
      { ItemCode: "SHT-ACM4", ItemName: "Composite panel 4 mm", PurchaseUnitHeight: 4 },
    ],
  },
  {
    name: "SheetFormats", kind: "table",
    columns: [
      { key: "code", label: "Format", type: "string" }, { key: "label", label: "Name", type: "string" },
      { key: "length", label: "Length (mm)", type: "number" }, { key: "width", label: "Width (mm)", type: "number" },
    ],
    rows: [["STD", "Standard 2000 × 1000", 2000, 1000], ["HALF", "Half 1000 × 1000", 1000, 1000]],
  },
  {
    name: "PrintPasses", kind: "table",
    columns: [{ key: "passes", label: "Passes", type: "number" }, { key: "label", label: "Name", type: "string" }, { key: "speed", label: "m²/h", type: "number" }],
    rows: [[2, "2 (draft)", 24], [4, "4 (standard)", 12], [8, "8 (fine)", 6]],
  },
  {
    name: "Operations", kind: "query",
    query: {
      target: "beas", query: { entitySet: "OperationsCatalog", orderby: "OperationId" },
      columns: ["OperationId", "Description", "ResourceId", "SetupTime", "ProductionTime", "QuantityPer", "CostRate", "OpGroup"],
      hidden: ["SetupTime", "ProductionTime", "QuantityPer", "CostRate", "OpGroup"], syncMinutes: 60,
    },
    sample: [
      { OperationId: "CUT-LASER", Description: "Laser cutting", ResourceId: "LASER", SetupTime: 15, ProductionTime: 0.8, QuantityPer: 1, CostRate: 90, OpGroup: "CUT" },
      { OperationId: "CUT-ROUTER", Description: "Router cutting", ResourceId: "ROUTER", SetupTime: 20, ProductionTime: 1.5, QuantityPer: 1, CostRate: 60, OpGroup: "CUT" },
      { OperationId: "PRT-SCREEN", Description: "Screen printing", ResourceId: "SCREEN", SetupTime: 30, ProductionTime: 0.5, QuantityPer: 1, CostRate: 50, OpGroup: "PRINT" },
    ],
  },
];

const CUT = { col: "OpGroup", values: ["CUT"] };
const PRINT = { col: "OpGroup", values: ["PRINT"] };

export const EXAMPLE_MODEL: ModelDef = {
  name: "Printed panel",
  description: "A part cut from a sheet, printed and machined.",
  instructions: "Start from the items grid: one row per part — its item when the part is in the list, else the drawing's part number, and its length and width (typed when the part is not in SAP). Pick the material by type and thickness; the alloy does not matter. Digital printing unless the client asks for screen printing. Leave the cutting open unless the client names one: the candidates compare both.",
  parameters: [
    { key: "material", label: "Material", type: "string", ui: "select", mandatory: true, help: "By type and thickness, e.g. aluminium 3 mm.",
      domain: { kind: "options", ref: { source: "query", table: "SheetMaterials", columns: ["ItemName"] } } },
    { key: "protectiveFilm", label: "Protective film", type: "boolean", ui: "checkbox", defaultExpr: "false", excludeFromDomains: true,
      priceExpr: "IF(protectiveFilm, partArea * 1.5, 0)" },
    { key: "format", label: "Sheet format", type: "string", ui: "dropdown", defaultExpr: "\"STD\"", excludeFromDomains: true,
      domain: { kind: "options", ref: { source: "table", table: "SheetFormats" } } },
    { key: "sheetLength", label: "Sheet length", type: "number", ui: "input", unit: "mm", mandatory: true, defaultExpr: "format_length" },
    { key: "sheetWidth", label: "Sheet width", type: "number", ui: "input", unit: "mm", mandatory: true, defaultExpr: "format_width" },
    { key: "printing", label: "Printing", type: "string", ui: "multicombo", mandatory: true, defaultExpr: "digital",
      domain: { kind: "options", ref: { source: "manual", options: [{ value: "digital", label: "Digital print" }, { value: "screen", label: "Screen print" }] } } },
    { key: "passes", label: "Passes", type: "number", ui: "slider", defaultExpr: "4",
      domain: { kind: "options", ref: { source: "table", table: "PrintPasses", columns: ["label"] } } },
    { key: "printOp", label: "Screen process", type: "string", ui: "dropdown", defaultExpr: "\"PRT-SCREEN\"", excludeFromDomains: true,
      domain: { kind: "options", ref: { source: "query", table: "Operations", where: PRINT, columns: ["Description"] } } },
    { key: "colours", label: "Colours", type: "number", ui: "slider", defaultExpr: "1", domain: { kind: "range", min: 1, max: 6, step: 1 } },
    { key: "machiningOp", label: "Cutting", type: "string", ui: "radio", help: "Laser for fine contours; router over 3 mm. Leave it open to compare both.",
      domain: { kind: "options", ref: { source: "query", table: "Operations", where: CUT, columns: ["Description"] } } },
  ],
  computed: [
    { key: "partLength", expr: "IF(items_count == 1, items_length, null)", param: "sheetWidth" },
    { key: "partWidth", expr: "IF(items_count == 1, items_width, null)", param: "sheetWidth" },
    { key: "partArea", expr: "ROUND(partLength * partWidth / 1000000, 4)", param: "sheetWidth" },
    { key: "piecesPerSheet", expr: "MAX(1, FLOOR(sheetLength / (partLength + 5)) * FLOOR(sheetWidth / (partWidth + 5)))", param: "sheetWidth" },
    { key: "cutPerPiece", expr: "2 * (partLength + partWidth) + cutouts_cutLength", param: "machiningOp" },
  ],
  tables: [
    {
      key: "items", title: "Parts", role: "items", basisExpr: "length * width",
      map: { itemcode: "U_CF_ItemCode", itemname: "ItemDescription", length: "Lengh1", width: "Width1" },
      columns: [
        { key: "itemcode", label: "Item", type: "string", cell: { kind: "options", ref: { source: "query", table: "SalesItems" } } },
        { key: "itemname", label: "Description", type: "string", cell: { kind: "formula", expr: "itemcode_ItemName" } },
        { key: "quantity", label: "Quantity", type: "number", cell: { kind: "input" } },
        { key: "length", label: "Length", type: "number", unit: "mm", cell: { kind: "formula", expr: "itemcode_SalesUnitLength" } },
        { key: "width", label: "Width", type: "number", unit: "mm", cell: { kind: "formula", expr: "itemcode_SalesUnitWidth" } },
      ],
    },
    {
      key: "cutouts", title: "Cut-outs", role: "calc", maxRows: 20,
      columns: [
        { key: "shape", label: "Shape", type: "string", cell: { kind: "options", ref: { source: "manual", options: [{ value: "round", label: "Round" }, { value: "square", label: "Square" }] } } },
        { key: "size", label: "Diameter or side", type: "number", unit: "mm", cell: { kind: "input" } },
        { key: "holes", label: "How many", type: "number", cell: { kind: "input" } },
        { key: "cutLength", label: "Cut length", type: "number", unit: "mm", cell: { kind: "formula", expr: "ROUND(IF(shape == \"round\", 3.1416 * size, 4 * size) * holes, 0)" } },
      ],
    },
  ],
  structure: {
    sections: [
      { key: "part", title: "Part", groups: [
        { key: "parts", title: "Parts", params: ["items"] },
        { key: "holes", title: "Cut-outs", params: ["cutouts"] },
      ] },
      { key: "sheet", title: "Material and format", groups: [
        { key: "stock", title: "Material", params: ["material", "protectiveFilm"] },
        { key: "size", title: "Format", params: ["format", "sheetLength", "sheetWidth"] },
      ] },
      { key: "print", title: "Printing", groups: [
        { key: "method", title: "Method", params: ["printing"] },
        { key: "digital", title: "Digital print", params: ["passes"], visibleWhen: "HAS(printing, \"digital\")" },
        { key: "screen", title: "Screen print", params: ["printOp", "colours"], visibleWhen: "HAS(printing, \"screen\")" },
      ] },
      { key: "machining", title: "Machining", groups: [{ key: "cutting", title: "Cutting", params: ["machiningOp"] }] },
    ],
  },
  constraints: [
    { kind: "expr", assert: "items_count == 1", message: "One part per configured product: its size sets the cutting and the sheet use." },
    { kind: "expr", assert: "partLength <= sheetLength && partWidth <= sheetWidth", message: "The part does not fit on the sheet: pick a bigger format or type the sheet's size." },
    { kind: "expr", when: "HAS(printing, \"screen\")", assert: "colours <= 4", message: "Screen printing takes at most 4 colours." },
  ],
  bom: [
    { itemCode: "material", desc: "material_ItemName", qty: "ROUND(1 / piecesPerSheet, 4)" },
    { itemCode: "\"INK-UV\"", desc: "\"UV ink\"", qty: "ROUND(partArea * 0.012, 4)", condition: "HAS(printing, \"digital\")" },
  ],
  routing: [
    { operationId: "machiningOp", setupMin: "beasSetup", runMinPerUnit: "ROUND(beasRun * cutPerPiece / 1000, 2)", ratePerHour: "beasRate" },
    { resource: "PRINTER", desc: "Digital print", condition: "HAS(printing, \"digital\")", setupMin: "10", runMinPerUnit: "ROUND(partArea / passes_speed * 60, 2)", ratePerHour: "45" },
    { operationId: "printOp", condition: "HAS(printing, \"screen\")", setupMin: "beasSetup * colours", runMinPerUnit: "beasRun * colours", ratePerHour: "beasRate" },
  ],
  history: { table: "SalesItems", mappings: [{ param: "itemcode", table: "items", column: "ItemCode", match: "exact", weight: 1 }], display: ["ItemCode", "ItemName"] },
  pricing: { margin: 30, priceList: 1, quoteItemCode: "PANEL-CFG", operationTable: "Operations" },
  batchDefaults: [1, 10, 100],
};

const j = (v: unknown) => JSON.stringify(v);

/** The example part by part: each part's JSON as model_edit or masterdata_propose takes it, and why. */
function exampleText(): string {
  const m = EXAMPLE_MODEL;
  const md = (name: string) => {
    const { sample, ...save } = EXAMPLE_MASTERDATA.find((x) => x.name === name)!;
    return sample ? j(save) + "\nA row as its cache holds it: " + j(sample[0]) : j(save);
  };
  const p = (key: string, why: string) => "- " + why + "\n  " + j(m.parameters.find((x) => x.key === key));
  const c = (key: string) => j(m.computed.find((x) => x.key === key));
  const t = (key: string) => j(m.tables!.find((x) => x.key === key));
  const RULES = [
    "Keeps the part's size, a sum over the rows, one part's:",
    "With both sizes known it is checked; with one still open it waits:",
    "Only while screen printing is picked:",
  ];
  return [
    "# Worked example: a printed panel",
    "A model of this guide's own, for its patterns: a part cut from a sheet, printed and machined. Its names, codes and figures are made up — a real model's come from the admin and SAP. Each part is JSON as model_edit (or masterdata_propose) takes it.",
    "## Masterdata",
    "SalesItems — the SAP items a part may be; the items grid picks from it. A B1 filter with typed values and an order; the size columns hidden from the value help and still read in the grid (`itemcode_SalesUnitLength`).\n" + md("SalesItems"),
    "SheetMaterials — the materials, from SAP; `material` picks one, and its hidden thickness is still `material_PurchaseUnitHeight`.\n" + md("SheetMaterials"),
    "SheetFormats — a table kept in Confire: the formats and their sizes, read as `format_length` and `format_width`.\n" + md("SheetFormats"),
    "PrintPasses — a small table a slider steps through, each step with its speed (`passes_speed`).\n" + md("PrintPasses"),
    "Operations — Beas' operations catalogue: one masterdata for every operation field (each keeps its group with `where`) and the routing's `pricing.operationTable`; its figures hidden, refreshed hourly.\n" + md("Operations"),
    "## Settings",
    j({ name: m.name, description: m.description, instructions: m.instructions }) + "\n`instructions` tells the assistant that configures it how to read a request.",
    "pricing " + j(m.pricing) + " — a 30% share of the price; the price list and the quote item are SAP's; the operations catalogue by name.\nbatchDefaults " + j(m.batchDefaults),
    "## Fields",
    p("material", "A big SAP list: a value help (`select`) showing the name; mandatory; `help` says how to pick."),
    p("protectiveFilm", "A boolean with a default and `excludeFromDomains`, so it is no candidate dimension; `priceExpr` bills it per unit while ticked."),
    p("format", "A table's row, defaulted; it only carries its sizes, so `excludeFromDomains`."),
    p("sheetLength", "A default reading the picked format's column: it follows the format until the user types another size."),
    p("sheetWidth", "The same, for the width."),
    p("printing", "A multicombo: its default is the keys, comma-separated, unquoted. It shows the printing groups (structure) and gates lines with HAS."),
    p("passes", "A slider over a small table, one stop per row, defaulted to a row's key (a number)."),
    p("printOp", "An operation of the catalogue's PRINT group (`where`), defaulted; it only carries the operation, so `excludeFromDomains`."),
    p("colours", "A slider over a range."),
    p("machiningOp", "Left open on purpose — no default, no `excludeFromDomains`: the candidates price laser and router side by side. `where` keeps the CUT group."),
    "## Computed values",
    c("partLength") + "\n" + c("partWidth") + "\nThe part's size from the items grid. `items_length` is a sum over the rows, so it is read only for one row (a rule below keeps it to one).",
    c("partArea") + "\n" + c("piecesPerSheet") + "\n" + c("cutPerPiece") + "\nIn m², pieces per sheet with a 5 mm gap, and the length cut per piece with the cut-outs' total.",
    "## Tables",
    "The items grid: the item picked from SalesItems, its name and size read off the pick (typed over for a part not in SAP), the split by area, the line fields mapped — `itemcode` to U_CF_ItemCode, so a part with no SAP item is quoted on the quote item with its code.\n" + t("items"),
    "A calculation table: the user lists the cut-outs; each row's cut length is a formula over the row; the model reads only the sum `cutouts_cutLength`.\n" + t("cutouts"),
    "## Structure",
    "The items grid in a group of its own (never hidden); the printing groups shown by the multicombo; every field placed once.\n" + j(m.structure),
    "## Rules",
    ...m.constraints.map((r, i) => RULES[i] + "\n" + j(r)),
    "## BOM",
    "The picked material, in sheets per piece, its text from the pick:\n" + j(m.bom[0]),
    "A literal item, only while digital printing is picked:\n" + j(m.bom[1]),
    "## Routing",
    "Linked to the picked Beas operation: setup and rate as Beas keeps them, the run scaled by the length cut:\n" + j(m.routing[0]),
    "A line of the shop's own figures, only while digital printing is picked:\n" + j(m.routing[1]),
    "Linked to the picked screen-print operation, its times per colour:\n" + j(m.routing[2]),
    "## Similar quotes",
    "Past items with the same item code as a row of the grid:\n" + j(m.history),
  ].join("\n\n");
}

/** The guide's topics, in the order the index lists them. */
export const TOPICS = ["workflow", "parameters", "options", "masterdata", "formulas", "structure", "tables", "rules", "pricing", "visuals", "history", "pitfalls", "example"] as const;
export type Topic = (typeof TOPICS)[number];

const ABOUT: Record<Topic, string> = {
  workflow: "how you work: read first, plan, confirm, apply, explain — in the chat and over MCP; the patch; what you never do",
  parameters: "a field's type, control (ui), required, visibility, default, readonly, excludeFromDomains, unit, help, priceExpr; computed values",
  options: "where choices come from (manual, table, query), key and label, <param>_<column>, columns, where, big lists",
  masterdata: "tables and queries, SAP filters with typed values, labels, hidden, sync, the operations catalogue, how to create one",
  formulas: "literals, operators, the twelve functions, unset values, what each formula can read",
  structure: "sections and groups, placing fields, tables and visuals, hiding a group or section",
  tables: "calculation tables and the items grid: columns, picks in a row, overrides, sums, the split, quotation line fields",
  rules: "expression rules and combination tables: what they remove, when they check",
  pricing: "BOM, routing, Beas-linked lines, the price formula, margin, price list, batch quantities, candidates",
  visuals: "drawings with a calculation: placing a kind this workspace has, inputs and outputs",
  history: "similar past quotes: the query, mappings, display",
  pitfalls: "the usual mistakes, each with what it does and the fix",
  example: "one whole worked model with its masterdata, annotated part by part"
};

const STATIC: Partial<Record<Topic, string>> = {
  workflow: WORKFLOW, parameters: PARAMETERS, options: OPTIONS, masterdata: MASTERDATA, formulas: FORMULAS,
  structure: STRUCTURE, tables: TABLES, rules: RULES, pricing: PRICING, history: HISTORY, pitfalls: PITFALLS,
};

const io = (x: VisualIO) => Object.entries(x).map(([k, v]) => k + " (" + v.type + ", " + v.label + ")").join(", ");

/** The visuals topic: what a visual is, then the kinds this workspace (by slug) may place. */
function visualsText(tenant: string): string {
  const kinds = visualsFor(tenant);
  return [
    VISUALS, "",
    "The kinds this workspace may place:",
    ...(kinds.length
      ? kinds.map((v) => "- `" + v.kind + "` — " + v.label + ". Inputs: " + io(v.inputs) + ". Outputs: " + io(v.outputs) + ".")
      : ["None: this workspace has no visual kind, so a model here has no `visuals`."]),
  ].join("\n");
}

/** One topic's text for a workspace (its slug picks the visual kinds); no topic: the index and the
 *  workflow. */
export function modelGuide(topic: Topic | undefined, tenant: string): string {
  if (topic === "visuals") return visualsText(tenant);
  if (topic === "example") return exampleText();
  if (topic) return STATIC[topic]!;
  return ["# The model guide", "", "Topics — call model_guide with one:", ...TOPICS.map((t) => "- " + t + ": " + ABOUT[t]), "", WORKFLOW].join("\n");
}

/** `model_guide`: documentation, so every staff user may read it; it reaches no procedure. */
export const modelGuideTool = (ctx: CtxOf): AnyServerTool => toolDefinition({
  name: "model_guide",
  description: "The guide to configuration models: everything a model can hold and how Confire computes it — parameters, options, masterdata, formulas, structure, tables, rules, BOM, routing and price, visuals, similar quotes, the usual mistakes and a whole worked example. Without a topic: the topics and how to work on a model. Before you plan or change a part of a model, read its topic.",
  inputSchema: z.object({ topic: z.enum(TOPICS).optional().describe("The topic to read; left out, the index") }),
}).server(async ({ topic }, toolCall) => modelGuide(topic, callCtxOf(ctx, toolCall).headers.get(TENANT_HEADER) ?? "")) as AnyServerTool;
