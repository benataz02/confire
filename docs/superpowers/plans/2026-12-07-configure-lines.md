# Configure quotation lines — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff quote in SAP's create form; a configured line is a SAP DocumentLine on a model's quote item whose price the form takes from its saved configuration; only portal drafts are stored unposted.

**Architecture:** The engine reads a configuration's lines as rows (`lines_<Field>`), split by quantity. A configuration keeps a copy of its lines (`configuration.tables.lines`), sent by whoever holds them (the staff form, a portal draft's save), and exists with no quotation until posting links it. One pure rule, `priceLines` in `@confire/db/draft-lines`, puts a configuration's prices and alternative lines on lines: the form runs it to show, the server to post.

**Tech Stack:** Bun, TypeScript, zod, drizzle (Postgres), oRPC v2 (load the `orpc` skill before touching procedures), TanStack Query (load `tanstack-query` before client mutations), UI5 Web Components for React.

**Spec:** `docs/superpowers/specs/2026-12-07-configure-lines-design.md`. Amends `2026-12-06-quotations-design.md`.

## Global Constraints

- Big-bang: no backward compatibility, no old shapes kept working.
- Type-check is the gate, per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for every project a task touches (`packages/{config-engine,db,ui}`, `apps/{server,app,portal}`). Tests run from the root: `bun test <path>`. After a schema change: `bun run db:test`. Postgres must be up (the user starts it).
- Never run `bun run dev`, `confire-wt dev/new` or a second Vite. Never `sed -i` under `src` while the user's dev stack runs.
- Inputs and candidates move in one statement: a write that changes a configuration's lines or batches empties its `candidates`, `selection`, `calculatedAt` in the same UPDATE.
- The server is the one source of every figure: the form shows `priceLines` over the configuration's view; posting re-prices with `priceLines` over the stored configuration and ignores the sent `U_CF_CalcPrice`.
- `assertWritable` / `lockWritable` on every portal draft write and every write to a configuration that has a quotation. A configuration with no quotation: tenant staff only, never a customer.
- No `readAll`; the runtime reads the Quotations line schema from `sap_cache` (`entry(tenantId, "schema", "Quotations")`).
- `scripts/architecture.test.ts` unchanged (configurator/ must not import quotations/).
- Texts in en, es and eu (Basque: no hyphenated compounds). Comments say why; a known limit gets `// shortcut: <limit>, <when to upgrade>`. Imports use explicit `.ts`, `import type` for types.
- Engine line fields: every numeric field of a regular line except `LineNum`, `UnitPrice`, `U_CF_CalcPrice`, `LineTotal`, `VisualOrder`, `LineStatus`, `RemainingOpenQuantity`, `Price`, `GrossTotal`, `OpenAmount`.
- Portal line fields (the customers' allowlist): `ItemCode`, `ItemDescription`, `Quantity`, `Width1`, `Lengh1`, `WarehouseCode`, plus `U_CF_Config` checked.

## Review Focus

1. A staff form with a configured line whose Quantity is edited: the price shown and the price posted are the configuration's at the new quantity, never the old one. (Task 3 `configurator.test.ts` "lines sent recalculate"; Task 4 `post.test.ts` "re-prices from the stored configuration".)
2. A `UnitPrice` typed over a configured regular line survives a price change; a price typed on an alternative line does not. (Task 2 `draft-lines.test.ts`.)
3. A customer's save cannot set a price, a field outside the portal list, or a `U_CF_Config` naming another quotation's configuration. (Task 7 `portal-quotations.test.ts`.)
4. A staff post cannot use a configuration of another quotation, and a retried post with the same `commandId` makes no second SAP document. (Task 4 `post.test.ts`.)
5. Posting refuses a quote-item line outside a configuration, an uncalculated configuration and one with no design picked among several, naming the line. (Task 4 `post.test.ts`.)

---

### Task 1: The engine reads the lines

**Files:**
- Modify: `packages/config-engine/src/{model,tables,money,check,propagate,index}.ts`
- Modify tests: `packages/config-engine/test/{fixture.ts,tables,money,check,propagate}.test.ts`
- Modify: `scripts/seed-demo.ts`, `apps/server/test/harness.ts` (`TEST_MODEL` without `itemsTable()`; `TEST_ITEMS` goes)

**Interfaces:**
- Produces (exported from `@confire/config-engine`):
  - `LINES = "lines"`; `type LineRow = Record<string, Val>`.
  - `type LineFields = ReadonlyMap<string, { type: "string" | "number" | "boolean"; label: string }>`.
  - `linesRead(model: ModelDef): string[]` — the `<Field>` of every `lines_<Field>` any expression names (`count` excluded), sorted.
  - `lineAggregates(rows: LineRow[], fields: Iterable<string>): Record<string, number>` — `lines_count` plus Σ of each field (a non-number reads 0); a sole row's `Quantity` reads 1.
  - `lineSplit(rows: LineRow[], batchQty: number, totals: { cost: number; price: number }): LineShare[]`, `type LineShare = { index: number; quantity: number; cost: number; price: number }` — weight = the row's quantity (a sole row: 1), `quantity` = weight × batchQty, shares by `splitShares` (kept).
  - `pairMoney(outputs: Pick<Outputs, "unitPrice" | "unitCost">, batchQty: number, rows: LineRow[]): PairMoney`, `PairLine = { index: number; quantity: number; cost: number; unitPrice: number }`; `value` = Σ round2(unitPrice × quantity); `cost` = unitCost × batchQty.
  - `costBreakdown(candidates: Candidate[], pick: number | null, batches: number[], rows: LineRow[]): CostBreakdown[]` — `items` renamed `lines: (RowMoney | null)[]`; `RowMoney` loses `typed`.
  - `checkModel(model, knownTables?, tenant?, lineFields?: LineFields): Issue[]`; `historyFields(model, lineFields?)` — parameters plus `lines.<Field>`.
- Removed: `itemsTable`, `ItemsTable`, `itemsTableOf`, `ITEM_COL`, `ITEM_NAME_COL`, `QTY_COL`, `REQUIRED_ITEM_COLS`, `PRICE_COL`, `COST_COL`, `RESERVED_LINE_FIELDS`, `itemSplit`, `splitWeights`, `typedPrice`, `ItemLine`, `TableDefZ`'s items arm. `TableDefZ` is one object with `role: z.literal("calc")`. `starterModel` seeds `tables: []` and a section with no groups.

- [ ] **Step 1: Write the failing tests**

```ts
test("lineAggregates sums each field, counts the lines", () => {
  expect(lineAggregates([{ Quantity: 4, Lengh1: 100 }, { Quantity: 2, Lengh1: 50 }], ["Lengh1", "Quantity"]))
    .toEqual({ lines_count: 2, lines_Lengh1: 150, lines_Quantity: 6 });
});
test("a sole line's Quantity reads 1", () => {
  expect(lineAggregates([{ Quantity: 50, Lengh1: 120 }], ["Quantity", "Lengh1"])).toEqual({ lines_count: 1, lines_Quantity: 1, lines_Lengh1: 120 });
});
test("a field no line has reads 0", () => expect(lineAggregates([{ Quantity: 1 }], ["Width1"]).lines_Width1).toBe(0));
test("lineSplit divides by quantity", () => {
  expect(lineSplit([{ Quantity: 3 }, { Quantity: 1 }], 10, { cost: 100, price: 200 })).toEqual([
    { index: 0, quantity: 30, cost: 75, price: 150 }, { index: 1, quantity: 10, cost: 25, price: 50 }]);
});
test("a sole line ships the batch", () => expect(lineSplit([{ Quantity: 50 }], 50, { cost: 10, price: 20 })[0]!.quantity).toBe(50));
test("pairMoney's value is the lines' rounded totals", () => {
  const pm = pairMoney({ unitPrice: 1 / 3, unitCost: 0.1 }, 3, [{ Quantity: 1 }, { Quantity: 2 }]);
  expect(pm.value).toBe(pm.lines.reduce((a, l) => a + Math.round(l.unitPrice * l.quantity * 100) / 100, 0));
});
test("checkModel takes a numeric line field SAP has", () => {
  const m = { ...model, computed: [{ key: "len", expr: "IF(lines_count == 1, lines_Lengh1, 0)" }] };
  expect(checkModel(m, [], undefined, new Map([["Lengh1", { type: "number", label: "Length" }]]))).toEqual([]);
});
test("checkModel refuses a line field SAP lacks or that is not a number", () => {
  const f = new Map([["ItemCode", { type: "string" as const, label: "Item" }]]);
  for (const expr of ["lines_Foo", "lines_ItemCode"])
    expect(checkModel({ ...model, computed: [{ key: "a", expr }] }, [], undefined, f).map((i) => i.path)).toContain("computed[0].expr");
});
test("without line fields any lines_<Field> passes", () => { /* lineFields undefined → [] */ });
test("a calc table may not be keyed lines", () => { /* tables[0].key "lines" → issue at tables[0].key */ });
test("a history mapping names a line field", () => { /* { table: "lines", param: "U_CF_ItemCode" } in lineFields → no issue; table "items" → issue */ });
test("items_count is unknown now", () => { /* computed items_count → issue */ });
```

- [ ] **Step 2: Run to fail** — `bun test packages/config-engine` → FAIL.
- [ ] **Step 3: Implement** — remove the items arm everywhere it is read (`evalTableRows`' sole rule, `missingInputs`' items rules, `check.ts`' item-grid rules and `holdsItems`); `tableAggregates` adds `lineAggregates(rows[LINES] ?? [], linesRead(model))`; `check.ts` admits `lines_count` always and `lines_<F>` when `lineFields` is undefined or holds F as a number, issue message `SAP's quotation lines have no number field '<F>'.` Port or delete the old item-grid tests.
- [ ] **Step 4: Verify** — `bun test packages/config-engine && bunx tsc -p packages/config-engine/tsconfig.json --noEmit` → PASS.
- [ ] **Step 5: Commit** — `feat(config-engine): the lines are the engine's rows, split by quantity`

---

### Task 2: Schema, migration, UDF, `priceLines`

**Files:**
- Modify: `packages/db/src/schema/{quotation,configurator,sap}.ts`, `packages/db/src/schema/quotation.test.ts`, `packages/db/package.json` (export `./draft-lines`)
- Create: `packages/db/src/draft-lines.ts`, `packages/db/src/draft-lines.test.ts`, `packages/db/src/migration-0044.test.ts`
- Create: `packages/db/drizzle/0044_*.sql` (+ snapshot, journal) via `bun run db:generate`
- Modify: `apps/server/src/sap/agent-pairing.ts` (`CONFIRE_UDFS`), `apps/server/src/configurator/config-quote.ts` (`CALC_PRICE_UDF`)

**Interfaces:**
- Produces (`@confire/db`):
  - `DraftLineZ` (a portal draft's stored line, strict): `{ ItemCode: trimmed 1–50, Quantity: > 0, ItemDescription?: ≤100, WarehouseCode?: ≤8, Width1?: ≥ 0, Lengh1?: ≥ 0, U_CF_Config?: uuid }`. `type DraftLine`. `BlockLine`, `ViewLine` removed.
  - `type DocLine = Record<string, unknown> & { ItemCode: string; Quantity: number; UnitPrice?: number; U_CF_CalcPrice?: number; U_CF_Config?: string; LineType?: string }` — a form or SAP line.
  - `configuration.quotationId` nullable; `type ConfigPick = { candidateIdx: number }`, `configuration.selection: ConfigPick | null`. `ConfigSelection` removed.
  - `@confire/db/draft-lines` (pure):
    - `PORTAL_LINE_FIELDS: ReadonlySet<string>`, `ENGINE_EXCLUDED: ReadonlySet<string>`.
    - `regularOf<L extends DocLine>(lines: L[], configId: string): L[]` — tagged, not alternative, in order.
    - `engineRows(lines: DocLine[]): LineRow[]` — each line's engine fields.
    - `engineBatches(rows: LineRow[], extras: number[]): number[]` — one row: `[its Quantity, ...extras]`; several: `[1, ...extras]`; none: `extras`.
    - `seedExtras(defaults: number[], regularBatch: number): number[]` — minus the regular batch, deduped, ascending.
    - `type PricedConfig = { id: string; candidates: { perBatch: { batchQty: number; unitPrice: number; unitCost: number }[] }[]; pick: number | null; batches: number[] }` (the view's shape; the server maps stored candidates' `outputs` into it).
    - `priceLines<L extends DocLine>(lines: L[], c: PricedConfig): L[]` — spec §5.5: pick = `c.pick` else 0 when one candidate; with one, regular lines get `U_CF_CalcPrice` = unit price at `engineBatches[0]` (`pairMoney`) and `UnitPrice` the same unless set and ≠ the line's previous `U_CF_CalcPrice`; the configuration's alternative lines replaced right after its last regular line, batch by batch, each regular line copied with `Quantity` (one line: the extra; several: line Quantity × extra), that batch's unit price as both prices, `LineType: "dlt_Alternative"`. Without a pick: `U_CF_CalcPrice` and a not-typed `UnitPrice` removed, alternatives removed.
  - `CALC_PRICE_UDF = "U_CF_CalcPrice"`; `CONFIRE_UDFS` gains `{ TableName: "QUT1", Name: "CF_CalcPrice", Type: "db_Float", SubType: "st_Price", Description: "Confire calculated price" }`.

- [ ] **Step 1: Write the failing tests** (`draft-lines.test.ts`)

```ts
const cand = (unitPrice: number, batches: number[]) => ({ perBatch: batches.map((batchQty) => ({ batchQty, unitPrice, unitCost: unitPrice / 2 })) });
test("one line: its quantity is the batch, extras are alternatives at those quantities", () => {
  const out = priceLines([{ ItemCode: "CFG", Quantity: 50, U_CF_Config: C }], { id: C, candidates: [cand(2, [50, 10, 100])], pick: null, batches: [10, 100] });
  expect(out.map((l) => [l.Quantity, l.UnitPrice, l.U_CF_CalcPrice, l.LineType ?? "dlt_Regular"])).toEqual([
    [50, 2, 2, "dlt_Regular"], [10, 2, 2, "dlt_Alternative"], [100, 2, 2, "dlt_Alternative"]]);
});
test("several lines: extras multiply each line's quantity", () => { /* Quantity 3 and 1, batches [5] → alternatives 15 and 5 */ });
test("a typed UnitPrice survives, U_CF_CalcPrice moves", () => {
  const [l] = priceLines([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 99, U_CF_CalcPrice: 80 }], { id: C, candidates: [cand(70, [5])], pick: null, batches: [] });
  expect([l!.UnitPrice, l!.U_CF_CalcPrice]).toEqual([99, 70]);
});
test("a price typed on an alternative is replaced", () => {});
test("several candidates and no pick clear the prices and the alternatives", () => {});
test("alternatives go right after the configuration's last regular line", () => { /* [cfg, plain, cfg2, plain2] → alternatives between cfg2 and plain2 */ });
test("other lines are untouched", () => { /* a plain line with UnitPrice 7 keeps it */ });
test("seedExtras drops the regular batch and duplicates", () => expect(seedExtras([1, 10, 10, 100], 10)).toEqual([1, 100]));
```

Plus `quotation.test.ts`: `DraftLineZ` refuses an empty `ItemCode`, `Quantity: 0` and `UnitPrice`; keeps `Lengh1: 12`.

- [ ] **Step 2: Run to fail** — `bun test packages/db` → FAIL.
- [ ] **Step 3: Implement** the schema and `draft-lines.ts` (imports `lineSplit`/`pairMoney`, `type LineRow` from `@confire/config-engine`, already a dependency).
- [ ] **Step 4: Generate the migration** — `bun run db:generate` (drops `sap_connection.new_item_code`, makes `configuration.quotation_id` nullable), then append, in order:
  1. `DELETE FROM quotation WHERE draft IS NOT NULL AND NOT from_portal;` (staff drafts; configurations, events, files cascade)
  2. `DELETE FROM configuration c USING quotation q WHERE q.id = c.quotation_id AND q.draft IS NOT NULL;` (a portal draft's configurations were all blocks)
  3. `UPDATE quotation SET draft = jsonb_set(draft, '{lines}', coalesce((SELECT jsonb_agg(l - 'kind' ORDER BY n) FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY x(l, n) WHERE l->>'kind' = 'item'), '[]'::jsonb)) WHERE draft IS NOT NULL;` (an item line's `UnitPrice` is dropped too: `- 'UnitPrice'`)
  4. `UPDATE configuration SET tables = tables - 'items', selection = NULL;`
  5. `config_model.definition` and `config_model_version.definition`: the items tables' keys removed from structure groups' `params` (a group left empty goes), the items tables removed from `tables`, a history mapping on an items table rewritten to `{ "table": "lines", "param": "U_CF_ItemCode" }` when its param was `itemcode`, else dropped — one `UPDATE … SET definition = …` per table with `jsonb_array_elements`/`jsonb_agg`, the keys read from `definition->'tables'` where `role = 'items'`.
  Run `bun run db:test`. Dev: ask the user first (it deletes dev staff drafts), then `bun run db:push` and the appended statements once through `@confire/db`'s `db.execute(sql.raw(...))`.
- [ ] **Step 5: Verify** — `migration-0044.test.ts` seeds `confire_test` with a staff draft, a portal draft holding `item`/`new`/`block` lines and its block's configuration, a model with an items table and a history mapping, runs the appended SQL read from the migration file, and asserts: the staff draft is gone; the portal draft has one line with no `kind`/`UnitPrice`; the block's configuration is gone; the model has no items table, no `items` group param, and the mapping is `lines.U_CF_ItemCode`. `bun test packages/db && bunx tsc -p packages/db/tsconfig.json --noEmit` → PASS.
- [ ] **Step 6: Commit** — `feat(db): portal draft lines are DocumentLines; priceLines; migration 0044`

---

### Task 3: Configurations on their lines, with or without a quotation

**Files:**
- Modify: `apps/server/src/configurator/{config-project,config-view,config-patch,config-quote,similarity,router}.ts`
- Modify: `apps/server/src/lifecycle/lifecycle.ts` (`inputsOf`, `blockInputs` read `tables.lines` as stored: no change of shape)
- Modify: `apps/server/test/harness.ts`: `makeBlock` → `makeConfiguration(tenantId, modelId, o: Partial<configuration insert> & { quotationId?: string; lines?: LineRow[] }): Promise<{ configId: string }>` (lines into `tables.lines`)
- Tests: `apps/server/src/configurator/{configurator,config-process,config-patch,similarity}.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 2 (`engineRows`, `engineBatches`, `seedExtras`).
- Produces:
  - Engine inputs everywhere (`liveProject`, `recalculate`, `keepsCandidates`, `liveEngine`, `composeView`): `tables` as stored (its `lines` included), batches = `engineBatches(tables.lines, configuration.batches)`.
  - `configs.create` (`configuratorProcedure` + Read on Quotations): input `{ modelId: uuid, lines?: DocLine[] (max 500) }` → a configuration with no quotation, `name` = the model's name, `tables.lines` = `engineRows(lines)` (none: one line `{ ItemCode: quoteItemCode, Quantity: 1 }`), `batches` = `seedExtras(model.batchDefaults, engineBatches(rows, [])[0])`; refuses a line not on the model's quote item (`CONFIGURE_NOT_CONFIGURABLE`, the line named). Answers `{ configId, line: { ItemCode, ItemDescription?, Quantity } }` (the line to append when none was sent; its description the item's SAP name read like `drafts.ts`' `partnerOf`, 4 s, none when slow) plus the view. Deletes the tenant's configurations with no quotation older than 7 days.
  - `configs.calculate` takes `lines?: DocLine[]`: replaces `tables.lines`; when the regular count crosses one, `batches` reset to the seed in the same write. `batches` are the extras; `tables` takes calc tables only (`lines` there refused by `patchProblems`); `defaultQuantities` goes.
  - `configs.select` input `{ configId: uuid, candidateIdx: int ≥ 0 | null }`; refuses an index outside the candidates (`SELECTION_MISMATCH`).
  - `configs.update` removed; `configs.models` answers `quoteItemCode` too; `configs.similar` takes `lines?: Entries[]` (one probe per line, keys `lines.<Field>`).
  - Fence: `visible()` and `writableBlock` accept a configuration with no quotation for the tenant's staff (left join; `assertWritable` only when it has one); `liveProject` treats it as writable by staff, never by a customer; `recalculate`'s `stillWritable` clause applies only when it has a quotation.
  - View (`composeView`): `project.batches` (extras), `batches` (engine batches), `lineCount`, `lines` (the copy, for the cost rail), `selection: { pick: number | null; total: number }`, `priced: PricedConfig` (what the form hands to `priceLines`), `costs` from `costBreakdown(candidates, pick, batches, tables.lines)`.
  - `config-quote.ts` keeps `DEDUP_UDF`, `CONFIG_UDF`, `CALC_PRICE_UDF`, `pickOf(c): number | null`, `pricedOf(c: ConfigurationRow): PricedConfig`; the rest goes.

- [ ] **Step 1: Write the failing tests** (`configurator.test.ts`, `TEST_MODEL` quote item `CFG`)

```ts
test("create makes a configuration with no quotation over its line", async () => { /* configs.create({ modelId }) → quotation_id null, tables.lines [{ItemCode:"CFG",Quantity:1}], batches seedExtras([100,500],1) */ });
test("create refuses a line on another item", async () => { /* lines [{ItemCode:"X",Quantity:1}] → BAD_REQUEST naming line 1 */ });
test("lines sent recalculate: a new quantity is a new regular batch", async () => { /* calculate({id, lines:[{ItemCode:"CFG",Quantity:7}]}) → view.batches[0] === 7, priced candidates at 7 */ });
test("two lines to one resets the extras", async () => {});
test("select picks one design", async () => { /* two candidates → priced.pick null; select({candidateIdx:1}) → 1 */ });
test("a customer never reads a configuration with no quotation", async () => { /* portal blocks.get on it → NOT_FOUND */ });
test("an unposted configuration older than 7 days goes when another is created", async () => {});
test("a formula reads lines_count", async () => { /* computed n = lines_count → form value 1 */ });
test("similar matches one probe per line", async () => {});
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/configurator` → FAIL.
- [ ] **Step 3: Implement**; port the existing configurator tests off the items grid.
- [ ] **Step 4: Verify** — `bun test apps/server/src/configurator` → PASS.
- [ ] **Step 5: Commit** — `feat(configurator): configurations on their lines, made before their quotation`

---

### Task 4: Posting from the form, the portal draft's post, order copy, staff drafts gone

**Files:**
- Modify: `apps/server/src/quotations/{post,view,drafts,router}.ts`, `apps/server/src/lifecycle/lifecycle.ts` (`adoptPosted` gains `also?: (tx: Tx, id: string) => Promise<void>`), `apps/server/src/crm/deals.ts` (`newDealQuotation` goes), its router
- Modify: `apps/server/src/entities/{doc-copy,entity-write}.ts`, `apps/server/src/portal/ordered-before.ts`
- Delete: `apps/server/src/sap/new-item.ts`
- Tests: `apps/server/src/quotations/{post,drafts,router}.test.ts`, the copy tests (`grep -l uncodedNewItems apps/server/src`), `portal/ordered-before.test.ts`, `crm` deal tests
- Modify: `apps/server/src/platform/i18n/{en,es,eu}.ts`

**Interfaces:**
- Consumes: Task 2 (`priceLines`, `regularOf`, `engineRows`), Task 3 (`pricedOf`, `calculateProject`).
- Produces:
  - `quotations.post` input `{ commandId: string (1–64), header: QuotationHeaderZ, lines: DocLine[] (1–500), quotationId?: uuid, dealId?: uuid, notify?: boolean }` → `{ docEntry, docNum, mail }`. `postQuotation(tenantId, userId, input)`:
    1. SAP access (`canWrite` Quotations); `quotationId` → a portal draft `assertWritable` for staff.
    2. Configurations named by the lines' `U_CF_Config`: each this tenant's, with no quotation (or `quotationId`'s); its `tables.lines` equal to `engineRows(regularOf(lines, id))` (else `QUOTE_CONFIG_STALE`, naming it: the form sends its lines first); calculated (`QUOTE_NEEDS_CALCULATION`); a pick when several (`QUOTE_NEEDS_SELECTION`).
    3. A line on any model's quote item without `U_CF_Config` → `QUOTE_ITEM_NOT_CONFIGURED` (position + 1).
    4. Lines re-priced: `priceLines` per configuration with `pricedOf`; body = header (minus CardName) + those lines; the tenant's currency when a line is configured and the header has none.
    5. `oneWriter(commandId)` → `foundByKey(commandId)` else `prepareWrite` + `postWrite` with `U_CF_Key = commandId`.
    6. The side: `quotationId`'s row through `enterFixed(quoted)` (draft null), else `adoptPosted(…, also)`; in that transaction every named configuration gets `quotationId`, `quotedValue` (its regular lines' Σ round2(UnitPrice × Quantity)), `quotedCost` (the pick's `unitCost × engineBatches[0]`), `selection` = its pick; `dealId` → `linkQuotation`.
  - `quotations.duplicate({ docEntry })` → `{ header, lines }`: the SAP quotation's header (new dates) and lines, each configuration copied as a new one with no quotation and its lines re-tagged; without the Configurator, configured lines left out.
  - Staff's `quotations.get` serves a portal draft (to fill the create form): `{ id, header, lines, step, moves, onPortal, updatedAt }`; staff read a posted one on SAP's page. `quotationView` keeps its posted path for the portal, its lines SAP's as returned (no grouping). A customer's draft read gets `priceLines` prices only on lines of an indicative model's configuration, else none.
  - `uncodedConfigured(sources, kept?): string[]` replaces `uncodedNewItems`; `planCopy` refuses with `CONFIGURED_NO_PART_CODE`.
  - Removed: staff `createDraft`/`patchDraft`/`deleteDraft` paths, `duplicateQuotation`, `addBlock`/`removeBlock`/`duplicateBlock`, `quotations.create`/`patch`/`remove`/`addBlock`/`removeBlock`/`duplicateBlock` for staff, `quotationCommandId`/`currentCommandId`, `buildPayload`'s block expansion, `liveBlock`, `postedLines`, `newItemCodeOf`, `newDealQuotation`.

- [ ] **Step 1: Write the failing tests** (`post.test.ts`, mock agent)

```ts
test("posts the form's lines re-priced from the stored configuration", async () => {
  // configuration over [{CFG, Quantity 5}], calculated; post lines with UnitPrice 1 and U_CF_CalcPrice 1 (stale, not typed: equal)
  // → the created document's line UnitPrice and U_CF_CalcPrice are the configuration's, its alternatives present, configuration.quotation_id set
});
test("a typed UnitPrice posts as typed", async () => { /* UnitPrice 99 ≠ sent U_CF_CalcPrice → 99 */ });
test("refuses a configuration of another quotation", async () => {});
test("refuses lines that differ from the configuration's copy", async () => { /* Quantity 6 vs copy 5 → QUOTE_CONFIG_STALE */ });
test("refuses a quote-item line outside a configuration, naming it", async () => {});
test("refuses an uncalculated configuration and one with no pick among several", async () => {});
test("a retry with the same commandId adopts the first document", async () => { /* two posts → one created document */ });
test("a portal draft posts onto its own row", async () => { /* quotationId → that row quoted, draft null */ });
test("dealId links the new side to the deal", async () => {});
test("the order copy refuses a configured line with no Part code", async () => {});
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/quotations` → FAIL.
- [ ] **Step 3: Implement.** `ordered-before.ts` keeps leaving quote items out, without the new item.
- [ ] **Step 4: Verify** — `bun test apps/server/src/quotations apps/server/src/entities apps/server/src/crm && bunx tsc -p apps/server/tsconfig.json --noEmit` → PASS outside `portal/` and `assistant/` (Tasks 7–8); list what still fails there in the commit body.
- [ ] **Step 5: Commit** — `feat(quotations): staff post from SAP's create form; configurations linked at posting`

---

### Task 5: Models: one model per quote item, line fields at save

**Files:**
- Modify: `apps/server/src/models/router.ts`, `apps/server/src/models/models.test.ts`, `apps/app/src/features/model-builder/draftScope.tsx`

**Interfaces:**
- Produces:
  - `lineFieldsOf(tenantId: string): Promise<LineFields | undefined>` (`models/router.ts`) — the Quotations schema's DocumentLines fields from `sap_cache` (stale is fine), else one `entitySchema` read through the agent, else undefined (`// shortcut: a save with SAP down checks no line field; refuse instead if a typo ever gets through`).
  - The save/create gate: `MODEL_QUOTE_ITEM_TAKEN` at `pricing.quoteItemCode` when another model of the tenant has the code (case-blind): `'<code>' is already the quote item of model '<name>'.`; `checkModel(…, lineFields)`.
  - Builder: `draftScope` passes `useFieldConstraints("Quotations")`'s `DocumentLines` fields as `LineFields`.

- [ ] **Step 1: Failing tests** (`models.test.ts`): a second model with `cfg` when one has `CFG` → issue at `pricing.quoteItemCode`; `lines_Lengh1` saves with a cached schema holding `Lengh1` (`seedCache(…, "schema", "Quotations", …)`), `lines_Nope` is refused.
- [ ] **Step 2: Run to fail** — `bun test apps/server/src/models` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/server/src/models` → PASS.
- [ ] **Step 5: Commit** — `feat(models): one model per quote item; formulas checked against SAP's line fields`

---

### Task 6: Staff app — the create form with Configure, the configurator page, the builder

**Files:**
- Modify: `packages/ui/src/types.ts` (`ListColumn.cflMustExist?: false`), `packages/ui/src/list-report/EditGrid.tsx` (`asField` passes `mustExist`; `validateCflCells` skips such columns)
- Modify: `apps/app/src/features/docs/documents.tsx` (columns), `apps/app/src/routes/$slug/$entity.tsx` (Quotations' `#create` renders `QuotationCreate`)
- Create: `apps/app/src/features/docs/quotations/QuotationCreate.tsx`, `features/docs/quotations/form.ts` (pure: session storage, line sync), `form.test.ts`
- Modify: `features/docs/quotations/quotations.tsx` (the feature: Configure as `templates.tableActions.lines`; the draft page's actions go), quotation i18n parts (en/es/eu)
- Delete: `features/docs/quotations/{QuotationPage.tsx,save.ts,save.test.ts}`, `routes/$slug/quotations/{new,drafts.$id,drafts.$id_.configurations.$cid}.tsx`, `packages/ui/src/quotation/`
- Create: `apps/app/src/routes/$slug/configurations.$cid.tsx`
- Modify: `apps/app/src/routes/$slug/quotations/index.tsx` (a portal draft's row opens `/Quotations#create?quotation=<id>`; New opens `/Quotations#create`), `routes/$slug/index.tsx` (the home tile), `routes/$slug/crm/deals/$id.tsx` (New quotation → `/Quotations#create?deal=<id>&CardCode=…`)
- Modify: `apps/app/src/features/configurator/{ConfigProcessPage,CostRail,useConfigProcess,runView,PriceAnalysis}.tsx|ts`, `packages/ui/src/configurator/{ConfiguratorForm,ConfigTable,formHelpers,patch}.ts|tsx` (item-grid paths out)
- Modify: model builder `features/model-builder/{TablePage,table,structureOps,ParamsTab,starterModel,visualTestModel,PreviewOverlay}.ts|tsx`
- Modify: `apps/app/src/features/assistant/cards/{CandidatesCard,PostQuotationCard,data,registry}.ts|tsx`

**Interfaces:**
- Consumes: `configs.create`, `configs.calculate({ id, lines })`, `configs.get`, `configs.select`, `configs.models` (`quoteItemCode`), `quotations.post`, `quotations.get` (portal draft), `quotations.duplicate`, `priceLines`/`regularOf`/`engineRows` from `@confire/db/draft-lines`.
- Produces:
  - `documentFeature` lines columns gain, hidden by default: `Width1`, `Lengh1`, `U_CF_ItemCode` (label Part code; `cflConfig: cfl.salesItems({ columns: [ItemCode, ItemName, hidden SalesUnitLength, hidden SalesUnitWidth] })`, `cflMustExist: false`, `onRowSelect` → `{ ItemDescription: ItemName, Lengh1: SalesUnitLength, Width1: SalesUnitWidth }`), `U_CF_Config` (readonly), `U_CF_CalcPrice` (readonly, label Calculated price).
  - `form.ts` (pure): `formKey(search): string` (the `?form=` key, else a new uuid); `saveForm(key, record)` / `loadForm(key): Row | null` (sessionStorage `confire.quotation.<key>`); `staleConfigs(lines: DocLine[], views: Map<string, { lines: LineRow[] }>): string[]` — configuration ids whose copy differs from `engineRows(regularOf(lines, id))`.
  - `QuotationCreate`: `ObjectPage isNew` over the Quotations feature. Seed, first match: `loadForm(key)`; `?quotation=` → `quotations.get` (a portal draft: header, lines, its timeline section, Decline); `?from=<docEntry>` → `quotations.duplicate`; else `createDefaults` + `?CardCode`. For every configuration on the lines: its view (`configs.get`); when `staleConfigs` names it, `configs.calculate({ id, lines: regular lines })` (one in flight per configuration, the last edit wins); every view answered → `update(lines → priceLines(lines, view.priced))`. Save → `quotations.post({ commandId: key, header, lines, quotationId?, dealId?, notify })`, then navigate to `/Quotations/<DocEntry>`; the form's session entry is removed.
  - `Configure` (`templates.tableActions.lines(sel)`), Configurator licence: nothing selected → the models dialog (`quoteItemCode · name`) → `configs.create({ modelId })` → append its `line` tagged `U_CF_Config`; one configured line → open it; lines on one model's quote item in ≤ 1 configuration → `configs.calculate` (joining) or `configs.create({ modelId, lines })`, then tag them; else an `errorBox` with the reason (`CONFIGURE_*`). Opening: `saveForm(key, formData)`, navigate to `/configurations/$cid?form=<key>` with `ignoreBlocker: true`.
  - `/configurations/$cid`: `ConfigProcessPage` (no item grid; batches labelled quantities when `lineCount === 1`, else multipliers; one pick via `configs.select`; the cost rail from `costs[].lines` labelled by `lines`); its breadcrumb returns to `/Quotations#create?form=<key>` when `?form` is set, else to the quotation it belongs to.
  - Builder: the items table page, its structure placement and `itemsTable` uses go; `PreviewOverlay` holds `tables.lines` (default `[{ Quantity: 1 }]`) in an `EditGrid` of `Quantity` and `linesRead(draft)`'s fields, labels from the Quotations line metadata, `noExport`.

- [ ] **Step 1: Failing tests** — `form.test.ts`: `loadForm(saveForm(k, r))` round-trips; `staleConfigs` names a configuration whose line Quantity differs and not one whose only change is `UnitPrice`. `packages/ui` EditGrid test: `validateCflCells` leaves a `cflMustExist: false` column's unknown code unmarked.
- [ ] **Step 2: Run to fail** — `bun test apps/app packages/ui` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/app packages/ui && bunx tsc -p packages/ui/tsconfig.json --noEmit && bunx tsc -p apps/app/tsconfig.json --noEmit && bun --cwd apps/app build` → PASS. If the user's stack is up, the headless probe (playwright-core + cached chromium, test-tenant login): `/Quotations#create` → Configure → models dialog → configurator → back: the form is restored, the line shows `CFG` and a price once calculated; Save posts against the mock or asks the user before hitting hera.
- [ ] **Step 5: Commit** — `feat(app): quotations in SAP's create form with Configure; configurator without the item grid`

---

### Task 7: Portal

**Files:**
- Modify: `apps/server/src/portal/orpc/quotations.ts`, `portal/projection.ts`, `portal/orpc/router.ts`, `apps/server/src/quotations/drafts.ts` (the portal's draft writes only)
- Modify: `apps/portal/src/features/quotations/{QuotationPage,BlockPage,OrderedBeforeDialog,quotation}.ts|tsx`, `quotation.test.ts`, portal i18n parts (en/es/eu)
- Tests: `apps/server/src/portal/{portal-quotations,projection}.test.ts`

**Interfaces:**
- Consumes: `DraftLineZ`, `PORTAL_LINE_FIELDS`, `priceLines`, `seedExtras`, `engineRows`.
- Produces:
  - `patchDraft` (customer): lines parsed with `DraftLineZ`; a `U_CF_Config` must name a configuration of this draft and sit on its model's quote item (`CONFIGURED_ITEM_CHANGED` / `PATCH_NOT_EDITABLE`); in the same transaction, each configuration whose regular lines changed gets `tables.lines` = `engineRows(regular)` with its calculation emptied (extras reset when the count crosses one), and one left without lines is deleted.
  - `quotations.configure` (portal, `configuratorWrites`): `{ id, expectUpdatedAt, lines?: int[] (positions), modelId?: uuid }`, published models only, rules as staff's; answers `{ configId, updatedAt }`.
  - `submitDraft`: at least one line; every `ItemCode` in ordered-before (one read) or a published model's quote item on a line with `U_CF_Config`; every configuration calculated (`QUOTE_CONFIG_NOT_CALCULATED`).
  - Removed: portal `addBlock`/`removeBlock`; `projection.ts`' item table handling (never a `ModelDef`).
  - Portal draft page: `EditGrid` with the portal columns (`ItemCode` read-only), `fixedRows`, its own Add line opening the item dialog (ordered-before plus the published models' quote items); Configure as staff's on the stored draft (disabled while dirty); the configuration page loses its item grid.

- [ ] **Step 1: Failing tests** (`portal-quotations.test.ts`)

```ts
test("a customer's save keeps its configured line and drops what it may not write", async () => {
  // patch [{ ItemCode: "CFG", Quantity: 3, U_CF_Config: C, UnitPrice: 1 }] → PATCH_NOT_EDITABLE (UnitPrice); without UnitPrice → stored, C's tables.lines Quantity 3, calculation empty
});
test("a customer cannot name another quotation's configuration", async () => {});
test("submit refuses a quote item outside a configuration and an item never ordered", async () => {});
test("configure offers published models only", async () => {});
test("an indicative model's lines read priced, another's not", async () => {});
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/portal` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/server/src/portal apps/portal && bunx tsc -p apps/portal/tsconfig.json --noEmit && bun --cwd apps/portal build` → PASS.
- [ ] **Step 5: Commit** — `feat(portal): quotation lines on the standard grid, Configure on published models`

---

### Task 8: Assistant and MCP, texts and docs

**Files:**
- Modify: `apps/server/src/assistant/{tools,router,pages,auto,actions,model-guide,skills,extract,chat-eval}.ts` and their tests (`assistant-tools`, `assistant-extract`, `mcp`, `model-guide`, `pages`, `assistant-route`)
- Modify: `CLAUDE.md`, `docs/superpowers/specs/2026-12-06-quotations-design.md` (§5.1–§5.3, §5.5, §5.9–§5.11 point to the new spec), operator docs (`grep -ril "block\|draft\|item grid\|items grid" docs/*.md`)

**Interfaces:**
- Produces:
  - Tools: `configs_create` (`configs.create`; in the chat the thread becomes the configuration's, as `startQuotation` does today) replaces `quotations_create`'s block path; `configs_calculate` takes `lines`; `configs_select` takes `{ configId, candidateIdx }`; `post_quotation` takes `{ header, lines }` and answers a proposal `{ op: "post_quotation", commandId, header, lines, title, message }` the user posts (`quotations.post`; MCP: elicited); `quotations_create` and `quotations_patch` removed from the tool sets and `MCP_TOOL_NAMES`; `configs_create` is `ADDS` and Configurator-gated (the `configs_` prefix already is).
  - `model-guide.ts`, `skills.ts`: `lines_<Field>` (SAP's line field names, `lines_count`, quantity split) instead of the item grid; the quoting skill: configure, then propose the quotation. `extract.ts`' `read_request` proposes lines with SAP field names (`U_CF_ItemCode`, `ItemDescription`, `Quantity`, `Lengh1`, `Width1`).
  - CLAUDE.md: Quotations domain map (staff quote in SAP's create form; portal drafts stored; configured lines; prices from the configuration, re-priced at posting), config-engine (no items table; `lines_<Field>`), single writers (`drafts.ts`: portal drafts; `post.ts`: links configurations at posting), the `U_CF_ItemCode` order-copy rule, `packages/ui/src/quotation/` gone.

- [ ] **Step 1: Failing tests** — `assistant-tools.test.ts`: `MCP_TOOL_NAMES` has `configs_create`, not `quotations_create`/`quotations_patch`; `post_quotation` with `{ header, lines }` answers a proposal and writes nothing.
- [ ] **Step 2: Run to fail** — `bun test apps/server/src/assistant` → FAIL.
- [ ] **Step 3: Implement**, then the docs and texts.
- [ ] **Step 4: Verify the branch** — `bun test && bun run dead`, and `bunx tsc -p <p>/tsconfig.json --noEmit` for `packages/{b1,config-engine,db,ui}`, `apps/{server,app,portal,admin}`. Expected: all pass (a failure that already failed on `6375723` is reported with its output); `dead` exits 0.
- [ ] **Step 5: Commit** — `feat(assistant): configure, then propose the quotation; docs for configured lines`

---

### Task 9: hera's data (with the user, once the branch runs on dev)

Not code. Ask the user before each write.

- [ ] Delete model `ALUMIGRAF (prueba MCP)` (`4525e6e2-5291-4d2f-bf55-0dece950ba40`).
- [ ] Fix `ALUMIGRAF Configurador` (`6f22d1ee-…`): `items_count` → `lines_count`, `items_salesLength` → `lines_Lengh1`, `items_salesWidth` → `lines_Width1`, `items_quantity` → `lines_Quantity`, in `fresadoFormas` x/y, `laserFormas` x/y, visual `layout` pieceWidth/pieceLength, computed `piezasPorUnidad`, parameters `piezasFormato` and `punzGolpesPieza` defaults. Its `almacen` parameter fed only the gone `whsCode` column: ask whether to delete it.
- [ ] Confirm `U_CF_CalcPrice` on hera's QUT1 after `ensureUdfs` (`b1_schema Quotations DocumentLines`).
- [ ] Post one ALUMIGRAF quotation with one configured line and one extra batch; read it back: `Lengh1`/`Width1` kept, the alternative line there, `U_CF_CalcPrice` set.
