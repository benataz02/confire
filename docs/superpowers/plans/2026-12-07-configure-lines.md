# Configure quotation lines — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A quotation's lines are SAP DocumentLines from the draft on; a configuration is a set of those lines on a model's quote item, and it writes its prices and alternative lines back into the draft.

**Architecture:** The engine reads the configuration's draft lines as rows (`lines_<Field>`), split by quantity. Draft lines carry SAP's `LineNum` as their identity; the server merges each save by it and keeps the fields it owns. The calculation (`configurator/config-project.ts`) writes the prices and alternatives into the draft in the same transaction as the candidates, through pure rules in `@confire/db/draft-lines`. The staff and portal draft pages use the standard `EditGrid` lines with a **Configure** toolbar action.

**Tech Stack:** Bun, TypeScript, zod, drizzle (Postgres), oRPC v2 (load the `orpc` skill before touching procedures), TanStack Query (load `tanstack-query` before client mutations), UI5 Web Components for React.

**Spec:** `docs/superpowers/specs/2026-12-07-configure-lines-design.md` (read §10 first: it overrides §5 where they differ). Amends `2026-12-06-quotations-design.md`.

## Global Constraints

- Big-bang: no backward compatibility, no old shapes kept working (spec §2).
- Type-check is the gate, per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for every project a task touches (`packages/{config-engine,db,ui}`, `apps/{server,app,portal}`). Tests run from the root: `bun test <path>`. After a schema change: `bun run db:test`. Postgres must be up (the user starts it; Docker may be denied to you).
- Never run `bun run dev`, `confire-wt dev/new` or a second Vite. Never `sed -i` under `src` while the user's dev stack runs.
- Single writers: `quotation.draft` only in `quotations/drafts.ts` and `configurator/config-project.ts` `writeBack` (spec §10 calls). Every draft or configuration write: `assertWritable` then `lockWritable` in the transaction.
- Inputs and candidates move in one statement: a write that changes a configuration's regular lines empties its `candidates`, `selection`, `calculatedAt` in the same transaction.
- The server is the one source of every figure; the browser never sends a price the server trusts for a configured line.
- No `readAll`; the runtime reads the Quotations line schema from `sap_cache` (`entry(tenantId, "schema", "Quotations")`), never SAP, except where a task says so.
- `scripts/architecture.test.ts` unchanged: no new folder pair importing each other (configurator/ must not import quotations/).
- Texts in en, es and eu (Basque: no hyphenated compounds). Comments say why; a known limit gets `// shortcut: <limit>, <when to upgrade>`.
- Imports use explicit `.ts`; `import type` for types.
- Server-owned line fields: `U_CF_Config`, `U_CF_CalcPrice`, `LineType` (and `UnitPrice` for a customer). Derived, dropped on save: `LineTotal`, `VisualOrder`, `LineStatus`, `RemainingOpenQuantity`, `Price`, `GrossTotal`, `OpenAmount`. Engine line fields: every numeric field of a regular line except `LineNum`, `UnitPrice`, `U_CF_CalcPrice` and the derived ones.
- Portal line fields (the customers' allowlist, spec §5.8): `ItemCode`, `ItemDescription`, `Quantity`, `Width1`, `Lengh1`, `WarehouseCode` (plus `LineNum`, echoed).

## Review Focus

1. A staff draft form open while a configuration's write-back moved prices: its Save is a CONFLICT and its Post a stale command id, never a silent overwrite of the written prices. (Task 4, `drafts.test.ts` "a write-back bumps the draft".)
2. A `UnitPrice` typed over a configured regular line survives a recalculation that moves `U_CF_CalcPrice`; a price typed on an alternative line does not. (Task 2, `draft-lines.test.ts`.)
3. A customer's save cannot set `UnitPrice`, `U_CF_Config`, `LineType` or a field outside the portal list, and its configured line keeps its tag across that save. (Task 8, `portal-quotations.test.ts`.)
4. Deleting the last regular line of a configuration deletes it and its alternatives; going from two lines to one resets the extra batches and recalculates. (Task 4, `drafts.test.ts`.)
5. Posting refuses a quote-item line outside a configuration, an uncalculated configuration and one with no design picked among several, naming the line; the posted body has no `LineNum` and keeps the alternatives. (Task 5, `post.test.ts`.)

---

### Task 1: The engine reads the lines

**Files:**
- Modify: `packages/config-engine/src/model.ts`, `src/tables.ts`, `src/money.ts`, `src/check.ts`, `src/propagate.ts`, `src/index.ts`
- Modify tests: `packages/config-engine/test/{fixture,tables,money,check,propagate}.test.ts` and `test/fixture.ts`
- Modify: `scripts/seed-demo.ts`, `apps/server/test/harness.ts` (drop `itemsTable()` from `TEST_MODEL`, `TEST_ITEMS` goes)

**Interfaces:**
- Produces (exported from `@confire/config-engine`):
  - `LINES = "lines"` — the fixed row key in `TableRows`.
  - `type LineRow = Record<string, Val>` — one line's SAP fields.
  - `type LineFields = ReadonlyMap<string, { type: "string" | "number" | "boolean"; label: string }>` — the Quotations DocumentLines fields.
  - `linesRead(model: ModelDef): string[]` — the `<Field>` of every `lines_<Field>` identifier any expression names (`count` excluded), sorted.
  - `lineAggregates(rows: LineRow[], fields: Iterable<string>): Record<string, number>` — `lines_count` plus Σ of each field (a non-number reads 0); a sole row's `Quantity` reads 1.
  - `lineSplit(rows: LineRow[], batchQty: number, totals: { cost: number; price: number }): LineShare[]`, `type LineShare = { index: number; quantity: number; cost: number; price: number }` — weight = row quantity (sole row: 1), `quantity` = weight × batchQty, shares by `splitShares` (kept).
  - `pairMoney(outputs: Outputs, batchQty: number, rows: LineRow[]): PairMoney` with `PairLine = { index: number; quantity: number; cost: number; unitPrice: number }`; `value` = Σ round2(unitPrice × quantity); `cost` = outputs.unitCost × batchQty.
  - `costBreakdown(candidates: Candidate[], pick: number | null, batches: number[], rows: LineRow[]): CostBreakdown[]` — `items` renamed `lines: (RowMoney | null)[]`, `RowMoney` loses `typed`.
  - `checkModel(model, knownTables?, tenant?, lineFields?: LineFields): Issue[]`.
  - `historyFields(model, lineFields?: LineFields)` — parameters plus `lines.<Field>` for every line field.
- Removed: `itemsTable`, `ItemsTable`, `itemsTableOf`, `ITEM_COL`, `ITEM_NAME_COL`, `QTY_COL`, `REQUIRED_ITEM_COLS`, `PRICE_COL`, `COST_COL`, `RESERVED_LINE_FIELDS`, `itemSplit`, `splitWeights`, `typedPrice`, `ItemLine`, `TableDefZ`'s `items` arm (`basisExpr`, `map`). `TableDefZ` is one object with `role: z.literal("calc")`. `starterModel` seeds `tables: []` and one section with no groups.

- [ ] **Step 1: Write the failing tests** (`test/tables.test.ts`, `test/money.test.ts`, `test/check.test.ts`)

```ts
test("lineAggregates sums each field, counts the lines", () => {
  expect(lineAggregates([{ Quantity: 4, Lengh1: 100 }, { Quantity: 2, Lengh1: 50 }], ["Lengh1", "Quantity"]))
    .toEqual({ lines_count: 2, lines_Lengh1: 150, lines_Quantity: 6 });
});
test("a sole line's Quantity reads 1: the batch is its quantity", () => {
  expect(lineAggregates([{ Quantity: 50, Lengh1: 120 }], ["Quantity", "Lengh1"]))
    .toEqual({ lines_count: 1, lines_Quantity: 1, lines_Lengh1: 120 });
});
test("a field no line has reads 0", () => expect(lineAggregates([{ Quantity: 1 }], ["Width1"]).lines_Width1).toBe(0));
test("lineSplit divides by quantity", () => {
  expect(lineSplit([{ Quantity: 3 }, { Quantity: 1 }], 10, { cost: 100, price: 200 })).toEqual([
    { index: 0, quantity: 30, cost: 75, price: 150 }, { index: 1, quantity: 10, cost: 25, price: 50 }]);
});
test("a sole line ships the batch", () => expect(lineSplit([{ Quantity: 50 }], 50, { cost: 10, price: 20 })[0]!.quantity).toBe(50));
test("pairMoney's value is the lines' rounded totals", () => { /* outputs.unitPrice 1/3, batch 3, two lines Quantity 1 and 2 → value === Σ round2(unitPrice*quantity) */ });
test("checkModel takes lines_<Field> SAP has as a number", () => {
  const m = { ...model, computed: [{ key: "len", expr: "IF(lines_count == 1, lines_Lengh1, 0)" }] };
  expect(checkModel(m, [], undefined, new Map([["Lengh1", { type: "number", label: "Length" }]]))).toEqual([]);
});
test("checkModel refuses a line field SAP lacks or that is not a number", () => {
  const f = new Map([["ItemCode", { type: "string" as const, label: "Item" }]]);
  expect(checkModel({ ...model, computed: [{ key: "a", expr: "lines_Foo" }] }, [], undefined, f).map((i) => i.path)).toContain("computed[0].expr");
  expect(checkModel({ ...model, computed: [{ key: "a", expr: "lines_ItemCode" }] }, [], undefined, f).map((i) => i.path)).toContain("computed[0].expr");
});
test("without line fields every lines_<Field> passes (the builder before metadata loads)", () => { /* lineFields undefined → [] */ });
test("a calc table may not be keyed `lines`", () => { /* tables: [{ key: "lines", role: "calc", ... }] → issue at tables[0].key */ });
test("a history mapping names a line field", () => { /* { table: "lines", param: "U_CF_ItemCode" } with the field in lineFields → no issue; table "items" → issue */ });
test("items_count is an unknown name now", () => { /* computed expr items_count → issue */ });
```

- [ ] **Step 2: Run them to see them fail**

Run: `bun test packages/config-engine`
Expected: FAIL (`lineAggregates` not exported, items-grid tests still present).

- [ ] **Step 3: Implement** — remove the items arm everywhere it is read (`tables.ts` `evalTableRows`' sole rule, `propagate.ts` `missingInputs`' items rules, `check.ts` item-grid rules and `holdsItems`), add the functions above. `tableAggregates(model, rows, scopeVars, lookups)` adds `lineAggregates(rows[LINES] ?? [], linesRead(model))`. `check.ts` admits `lines_count` always and `lines_<F>` when `lineFields` is undefined or holds F as a number; one issue per bad name, at the expression's path, message `SAP's quotation lines have no number field '<F>'.` Port the old item-grid tests to lines or delete them; the fixtures lose `itemsTable()`.

- [ ] **Step 4: Run tests and type-check**

Run: `bun test packages/config-engine && bunx tsc -p packages/config-engine/tsconfig.json --noEmit`
Expected: PASS, no type errors. (`apps/*` break until later tasks.)

- [ ] **Step 5: Commit** — `feat(config-engine): the lines are the engine's rows, split by quantity`

---

### Task 2: Draft lines are DocumentLines (schema, rules, migration, UDF)

**Files:**
- Modify: `packages/db/src/schema/quotation.ts`, `packages/db/src/schema/configurator.ts`, `packages/db/src/schema/sap.ts` (drop `newItemCode`), `packages/db/package.json` (export `./draft-lines`)
- Create: `packages/db/src/draft-lines.ts`, `packages/db/src/draft-lines.test.ts`
- Modify: `packages/db/src/schema/quotation.test.ts`
- Create: `packages/db/drizzle/0044_*.sql` (+ snapshot, journal) via `bun run db:generate`
- Modify: `apps/server/src/sap/agent-pairing.ts` (`CONFIRE_UDFS`), `apps/server/src/configurator/config-quote.ts` (`CALC_PRICE_UDF`)

**Interfaces:**
- Produces (`@confire/db`):
  - `DraftLineZ` — `z.object({ LineNum: int ≥ 0, ItemCode: trimmed 1–50, Quantity: > 0, ItemDescription?: ≤100, UnitPrice?: ≥ 0, LineType?: "dlt_Regular" | "dlt_Alternative", WarehouseCode?: ≤8, U_CF_Config?: uuid, U_CF_ItemCode?: ≤50, U_CF_CalcPrice?: number }).catchall(string ≤254 | number | boolean | null)`; `DraftLineInputZ` = the same with `LineNum` optional. `type DraftLine`, `type DraftLineInput`.
  - `type ConfigPick = { candidateIdx: number }`; `configuration.selection` is `jsonb<ConfigPick>` nullable. `ConfigSelection`, `BlockLine`, `ViewLine` removed.
  - `@confire/db/draft-lines` (pure):
    - `SERVER_LINE_FIELDS`, `DERIVED_LINE_FIELDS`, `PORTAL_LINE_FIELDS` (sets, values in Global Constraints).
    - `regularOf(lines: DraftLine[], configId: string): DraftLine[]` — tagged, not alternative, in order.
    - `engineRows(lines: DraftLine[]): LineRow[]` — each line's engine fields (Global Constraints).
    - `engineBatches(regular: DraftLine[], extras: number[]): number[]` — one line: `[its Quantity, ...extras]`; several: `[1, ...extras]`; none: `extras`.
    - `seedExtras(defaults: number[], regularBatch: number): number[]` — defaults minus the regular batch, deduped, ascending.
    - `linesChanged(before: DraftLine[], after: DraftLine[], configId: string): boolean` — the configuration's regular lines' `LineNum` + engine rows differ.
    - `mergeSent(stored: DraftLine[], sent: DraftLineInput[], allowed: (field: string) => boolean): DraftLine[]` — sent order; a sent `LineNum` matching a stored line keeps the stored server-owned fields; a new line (no or unknown `LineNum`) gets max(all stored LineNums)+1 upward and no server-owned field; fields failing `allowed` or derived are dropped.
    - `withWriteBack(lines: DraftLine[], c: { id: string; candidates: ConfigCandidate[]; selection: ConfigPick | null; batches: number[] }): DraftLine[]` — spec §5.5: pick = selection, else 0 when one candidate, else none. With a pick: each regular line `U_CF_CalcPrice` = its unit price at `engineBatches[0]` (`pairMoney` on the stored `perBatch` outputs), `UnitPrice` the same unless the line's `UnitPrice` is set and differs from its previous `U_CF_CalcPrice`; its alternative lines replaced, right after its last regular line, batch by batch, each regular line copied with `Quantity` (one line: the extra itself; several: line Quantity × extra), that batch's unit price as both prices, `LineType: "dlt_Alternative"`, fresh LineNums. Without a pick (or no candidates): `U_CF_CalcPrice` removed, a not-overwritten `UnitPrice` removed, alternatives removed.
  - `CALC_PRICE_UDF = "U_CF_CalcPrice"` in `config-quote.ts`; `CONFIRE_UDFS` gains `{ TableName: "QUT1", Name: "CF_CalcPrice", Type: "db_Float", SubType: "st_Price", Description: "Confire calculated price" }`.

- [ ] **Step 1: Write the failing tests** (`packages/db/src/draft-lines.test.ts`)

```ts
const cand = (unitPrice: number, batches: number[]) => ({ assignment: {}, perBatch: batches.map((batchQty) => ({ batchQty, outputs: { unitPrice, unitCost: unitPrice / 2 } as Outputs })) });
test("one line: the batch is its quantity, extras are alternatives at those quantities", () => {
  const lines = [{ LineNum: 0, ItemCode: "CFG", Quantity: 50, U_CF_Config: C }];
  const out = withWriteBack(lines, { id: C, candidates: [cand(2, [50, 10, 100])], selection: null, batches: [10, 100] });
  expect(out.map((l) => [l.Quantity, l.UnitPrice, l.U_CF_CalcPrice, l.LineType ?? "dlt_Regular"])).toEqual([
    [50, 2, 2, "dlt_Regular"], [10, 2, 2, "dlt_Alternative"], [100, 2, 2, "dlt_Alternative"]]);
});
test("several lines: extras multiply each line's quantity", () => { /* Quantity 3 and 1, batches [5] → alternatives 15 and 5 */ });
test("a typed UnitPrice survives, U_CF_CalcPrice moves", () => {
  const typed = [{ LineNum: 0, ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 99, U_CF_CalcPrice: 80 }];
  const [l] = withWriteBack(typed, { id: C, candidates: [cand(70, [5])], selection: null, batches: [] });
  expect([l!.UnitPrice, l!.U_CF_CalcPrice]).toEqual([99, 70]);
});
test("a price typed on an alternative is replaced", () => { /* alternative UnitPrice 1 → back to the batch's price */ });
test("several candidates and no pick clear the prices and the alternatives", () => { /* two candidates, selection null → no U_CF_CalcPrice, no UnitPrice (not typed), no alternative */ });
test("alternatives go right after the configuration's last regular line", () => { /* [cfgLine, plain, cfgLine2, plain2] → alternatives between cfgLine2 and plain2 */ });
test("mergeSent keeps the server's fields by LineNum and numbers new lines", () => {
  const stored = [{ LineNum: 4, ItemCode: "CFG", Quantity: 1, U_CF_Config: C, U_CF_CalcPrice: 10 }];
  const out = mergeSent(stored, [{ LineNum: 4, ItemCode: "CFG", Quantity: 2, U_CF_Config: OTHER }, { ItemCode: "A", Quantity: 1, LineTotal: 9 }], () => true);
  expect(out).toEqual([{ LineNum: 4, ItemCode: "CFG", Quantity: 2, U_CF_Config: C, U_CF_CalcPrice: 10 }, { LineNum: 5, ItemCode: "A", Quantity: 1 }]);
});
test("mergeSent drops what `allowed` refuses", () => { /* allowed = PORTAL_LINE_FIELDS.has → UnitPrice, Lengh2 dropped; stored UnitPrice kept for a known LineNum */ });
test("linesChanged ignores prices, sees a field or a deleted line", () => { /* UnitPrice change → false; Lengh1 change → true; one line removed → true */ });
test("seedExtras drops the regular batch and duplicates", () => expect(seedExtras([1, 10, 10, 100], 10)).toEqual([1, 100]));
```

Plus in `schema/quotation.test.ts`: `DraftLineZ` refuses an empty `ItemCode` and `Quantity: 0`, keeps `Lengh1: 12`; `DraftLineInputZ` takes a line without `LineNum`.

- [ ] **Step 2: Run to fail** — `bun test packages/db` → FAIL (module missing).

- [ ] **Step 3: Implement** the schema changes and `draft-lines.ts` (imports `pairMoney`, `type LineRow`, `type Outputs` from `@confire/config-engine`).

- [ ] **Step 4: Generate the migration** — `bun run db:generate` (drops `sap_connection.new_item_code`), then append these data statements to the generated SQL, in this order:
  1. `DELETE FROM configuration c USING quotation q WHERE q.id = c.quotation_id AND q.draft IS NOT NULL;` (a draft's configurations were all blocks)
  2. Drafts' lines: keep `kind = 'item'` lines, drop `kind`, add `LineNum` = ordinality − 1:
     `UPDATE quotation SET draft = jsonb_set(draft, '{lines}', coalesce((SELECT jsonb_agg((l - 'kind') || jsonb_build_object('LineNum', n - 1) ORDER BY n) FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY x(l, n) WHERE l->>'kind' = 'item'), '[]'::jsonb)) WHERE draft IS NOT NULL;`
  3. `UPDATE configuration SET tables = tables - 'items', selection = NULL;`
  4. For `config_model.definition` and `config_model_version.definition`: remove `structure` group params naming an items table's key (a group left empty goes), remove the items tables from `tables`, and rewrite a history mapping on the items table to `{ "table": "lines", "param": "U_CF_ItemCode" }` when its param was `itemcode`, else drop it. Write it as one `UPDATE … SET definition = …` per table using `jsonb_array_elements` / `jsonb_agg`, keys read from `definition->'tables'` where `role = 'items'`.
  Run `bun run db:test`. Apply to dev only after asking the user (it deletes dev drafts' blocks): `bun run db:push`, then the data statements once through `@confire/db`'s `db.execute(sql.raw(...))`.

- [ ] **Step 5: Verify** — `bun test packages/db && bunx tsc -p packages/db/tsconfig.json --noEmit` → PASS. A migration test in `packages/db/src/migration-0044.test.ts` that inserts a draft with `item`/`new`/`block` lines and a model with an items table into `confire_test`, runs step 4's data SQL (read from the migration file) and asserts the item line got `LineNum: 0` and no `kind`, the `new`/`block` lines and the block's configuration are gone, and the model has no items table or group param.

- [ ] **Step 6: Commit** — `feat(db): draft lines are SAP DocumentLines numbered by LineNum; migration 0044`

---

### Task 3: The configuration calculates on its lines and writes them back

**Files:**
- Modify: `apps/server/src/configurator/config-project.ts`, `config-view.ts`, `config-patch.ts`, `config-quote.ts`, `similarity.ts`, `router.ts`
- Modify: `apps/server/src/lifecycle/lifecycle.ts` (`inputsOf`, `blockInputs`)
- Modify: `apps/server/test/harness.ts`: `makeBlock` → `makeConfiguration(tenantId, quotationId, modelId, o: Partial<configuration insert> & { lines?: number[] }): Promise<{ configId: string }>`, which tags the given LineNums of the draft with the new id
- Tests: `apps/server/src/configurator/{configurator,config-process,config-patch,similarity}.test.ts`

**Interfaces:**
- Consumes: Task 1's engine API; Task 2's `@confire/db/draft-lines`.
- Produces:
  - `engineInputs(c: { id: string; tables: TableRows; batches: number[] }, draft: QuotationDraft | null): { tables: TableRows; batches: number[]; lines: DraftLine[] }` (`config-project.ts`) — draft present: `tables.lines` = `engineRows(regularOf(draft.lines, c.id))`, batches = `engineBatches(regular, c.batches)`; posted (no draft): `c.tables.lines` as frozen, batches `[...]` from the frozen lines the same way.
  - `writeBack(tx: Tx, tenantId: string, configId: string): Promise<boolean>` (`config-project.ts`) — reads the configuration and its quotation `FOR UPDATE` in `tx`, writes `withWriteBack` when it changes the draft, stamps `quotation.updated_at` then, answers whether it wrote.
  - `projectRow` also selects `quotation.draft`; `recalculate` enumerates and prices over `engineInputs`, writes candidates and calls `writeBack` in the same transaction; on staff's turn `quotation.updated_at` moves only when `writeBack` wrote (spec §10.4).
  - `missingOf` loses `batches_required`.
  - `configs.select` input `{ configId: uuid, candidateIdx: int ≥ 0 | null }`: refuses an index outside the candidates (`SELECTION_MISMATCH`), writes `selection` and calls `writeBack` in one transaction under `lockWritable`.
  - `configs.update` (model switch) removed.
  - `configs.calculate`'s `batches` are the extra quantities; `tables` takes calc tables only (`lines` refused: `patchProblems`); `defaultQuantities` goes.
  - `configs.similar` input `lines?: Entries[]` (one probe per regular line, keys `lines.<Field>`) replaces `items`.
  - `config-view` `composeView` adds `lineCount: number`, `batches: number[]` (engine batches; `project.batches` stays the extras), `lines: Pick<DraftLine, "LineNum" | "ItemCode" | "U_CF_ItemCode" | "ItemDescription" | "Quantity">[]` (its regular lines, for the cost rail), `selection: { pick: number | null; total: number }`, `costs` from `costBreakdown(candidates, pick, engineBatches, rows)`.
  - `inputsOf(c, draft: QuotationDraft | null): ProjectInputs` — `tables: { ...c.tables, lines: regular rows }`.
  - `config-quote.ts` keeps `DEDUP_UDF`, `CONFIG_UDF`, `CALC_PRICE_UDF`, and `pickOf(c: { selection: ConfigPick | null; candidates: ConfigCandidate[] }): number | null`; everything else in it goes.

- [ ] **Step 1: Write the failing tests** (`configurator.test.ts`, against `confire_test`, using the harness with `TEST_MODEL`, quote item `CFG`, and a draft holding `{ LineNum: 0, ItemCode: "CFG", Quantity: 5, U_CF_Config: <configId> }`)

```ts
test("a calculation writes its prices into the draft and moves updated_at", async () => {
  // calculateProject → draft line has U_CF_CalcPrice and UnitPrice equal, > 0; quotation.updated_at later than before
});
test("a refresh that moves nothing writes nothing", async () => { /* calculateProject twice (second not stale) → updated_at unchanged */ });
test("extras become alternative lines", async () => { /* batches [10] → a second line, LineType dlt_Alternative, Quantity 10 */ });
test("select picks one design and writes it back", async () => { /* two candidates: no prices until select({candidateIdx: 1}); then candidate 1's price */ });
test("select refuses an index the calculation does not have", async () => { /* candidateIdx: 9 → BAD_REQUEST */ });
test("a formula reads lines_Quantity and lines_count", async () => { /* model computed `n = lines_count` → form value 1 */ });
test("similar matches one probe per line", async () => { /* history mapping lines.U_CF_ItemCode, probe [{ 'lines.U_CF_ItemCode': 'P1' }] → result item 0 */ });
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/configurator` → FAIL.

- [ ] **Step 3: Implement** the interfaces above; port the existing configurator tests off the items grid (`TEST_ITEMS` goes; tests put lines in the draft instead).

- [ ] **Step 4: Verify** — `bun test apps/server/src/configurator` → PASS.

- [ ] **Step 5: Commit** — `feat(configurator): calculate on the configuration's lines and write its prices back`

---

### Task 4: `drafts.ts` — the line rules and Configure

**Files:**
- Modify: `apps/server/src/quotations/drafts.ts`, `apps/server/src/quotations/router.ts`
- Tests: `apps/server/src/quotations/drafts.test.ts`, `router.test.ts`
- Modify: `apps/server/src/platform/i18n/{en,es,eu}.ts`

**Interfaces:**
- Consumes: Task 2 (`mergeSent`, `regularOf`, `linesChanged`, `seedExtras`, `engineBatches`, `withWriteBack`), Task 3 (`calculateProject`, `writeBack`).
- Produces:
  - `patchDraft(tenantId, id, actor, { header?, lines?: DraftLineInput[], expectUpdatedAt })` — lines merged with `mergeSent` (`allowed`: staff = the cached Quotations DocumentLines schema's field names, every scalar when the schema is not cached; customer = `PORTAL_LINE_FIELDS`). In the same transaction: a line whose (kept) `U_CF_Config` names a configuration and whose `ItemCode` is no longer that model's quote item → `CONFIGURED_ITEM_CHANGED` naming the line (position + 1); a configuration left without regular lines is deleted with its alternatives; one whose regular lines changed (`linesChanged`) has its calculation emptied, its prices cleared (`withWriteBack` with no candidates), and its extras reset to `seedExtras(model.batchDefaults, …)` when its regular count crossed one. After commit, `calculateProject` on each changed configuration; answers the quotation's `updatedAt` as it ends.
  - `configure(tenantId, id, actor, { expectUpdatedAt: Date; lines?: number[]; modelId?: string }): Promise<{ configId: string; updatedAt: Date }>` — exactly one of `lines` (LineNums) / `modelId`. `modelId`: the model (a customer: published only), its quote item's SAP name read like `partnerOf` (4 s, none when SAP is slow), a line appended `{ LineNum: next, ItemCode: quoteItemCode, ItemDescription?: name, Quantity: 1 }` in a new configuration. `lines`: every LineNum in the draft, regular, all on one model's quote item (`modelOfItem`), in at most one configuration → reuse it, else a new one. Refusals (text keys): `CONFIGURE_NOT_CONFIGURABLE` (a line on a plain item, named), `CONFIGURE_TWO_MODELS`, `CONFIGURE_TWO_CONFIGURATIONS`, `CONFIGURE_ALTERNATIVE`. New configuration: `name` = model name, `batches` = `seedExtras(model.batchDefaults, engineBatches(regular, [])[0])`. Tags the lines, empties the calculation and clears its prices in the same transaction; `expectUpdatedAt` mismatch → CONFLICT `DRAFT_STALE`.
  - `modelOfItem(tenantId: string, itemCode: string, o?: { published?: boolean }): Promise<{ id: string; name: string; definition: ModelDef } | null>` — one SQL read on `definition->'pricing'->>'quoteItemCode'`, case-blind.
  - `createDraft(tenantId, actor, { cardCode?, cardName?, modelId? }, via?)` — `modelId` creates the draft and configures in one transaction; answers `{ id, configId? }`.
  - `duplicateQuotation` copies each configuration under a new id and re-tags its lines; `{ blocks: false }` (no Configurator) leaves tagged lines out.
  - Removed: `addBlock`, `removeBlock`, `duplicateBlock` and their procedures.
  - `quotations.configure` procedure: `configuratorProcedure.use(readsQuotations)`, input `{ id: uuid, expectUpdatedAt: coerce.date, lines?: int[] ≥ 0 (max 500), modelId?: uuid }` refined to exactly one; `quotations.create` input `modelId?: uuid` replaces `block` (Configurator required when given).

- [ ] **Step 1: Write the failing tests** (`drafts.test.ts`)

```ts
test("configure with a model appends its line in a new configuration", async () => { /* configure({modelId}) → draft line ItemCode CFG, Quantity 1, U_CF_Config = configId; configuration.batches = seedExtras([100, 500], 1) = [100, 500] */ });
test("configure joins selected lines into their one configuration", async () => { /* lines 0 (configured X) and 1 (CFG, untagged) → both tagged X; X's calculation empty */ });
test("configure refuses a plain item, two models, two configurations", async () => { /* each → BAD_REQUEST with the line named */ });
test("a save that changes a configured line recalculates and writes back", async () => { /* patch Lengh1 on the line → response updatedAt; draft line has U_CF_CalcPrice */ });
test("a write-back bumps the draft: the old form's save is a CONFLICT", async () => { /* read updatedAt, configs.calculate a param, patch with the old expectUpdatedAt → CONFLICT */ });
test("deleting the last regular line deletes the configuration and its alternatives", async () => {});
test("two lines to one resets the extras and recalculates", async () => { /* batches were multipliers; after delete → seedExtras(defaults, remaining Quantity) */ });
test("changing a configured line's ItemCode is refused", async () => { /* ItemCode "A" on the tagged line → CONFIGURED_ITEM_CHANGED */ });
test("a staff save cannot re-tag a line or set U_CF_CalcPrice", async () => { /* sent U_CF_Config other / U_CF_CalcPrice 1 → stored values kept */ });
test("derived fields are dropped", async () => { /* sent LineTotal 9 → not stored */ });
test("duplicate re-tags the copied lines", async () => { /* copy's lines carry the copy's configuration id */ });
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/quotations/drafts.test.ts` → FAIL.

- [ ] **Step 3: Implement**; add the new text keys in en/es/eu (`CONFIGURE_*`, `CONFIGURED_ITEM_CHANGED`); remove block texts no longer used.

- [ ] **Step 4: Verify** — `bun test apps/server/src/quotations/drafts.test.ts apps/server/src/quotations/router.test.ts` → PASS.

- [ ] **Step 5: Commit** — `feat(quotations): lines merged by LineNum, Configure, recalculation on save`

---

### Task 5: Post as stored, the view, the order copy

**Files:**
- Modify: `apps/server/src/quotations/post.ts`, `view.ts`, `apps/server/src/entities/doc-copy.ts`, `entities/entity-write.ts`, `apps/server/src/portal/ordered-before.ts`, `apps/app/src/routes/$slug/settings.tsx`
- Delete: `apps/server/src/sap/new-item.ts` (and its Settings → SAP field, `NEW_ITEM_*` texts)
- Tests: `apps/server/src/quotations/post.test.ts`, `entities/` copy tests (`grep -l uncodedNewItems apps/server/src`), `portal/ordered-before.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - `quotationCommandId({ tenantId, quotationId, draft })` — the draft alone.
  - Posting (`postQuotation`): first `calculateProject` on every configuration of the draft (spec §10.4), then load and compare `commandId`. Body: header as today, `DocumentLines` = draft lines without `LineNum`, in order. Refusals, naming the line (position + 1): `QUOTE_ITEM_NOT_CONFIGURED` (a line on any model's quote item without `U_CF_Config`), `QUOTE_NEEDS_CALCULATION`, `QUOTE_NEEDS_SELECTION` (several candidates, no pick). Currency: the tenant's when any line is configured and the header has none. `enterQuoted` stores per configuration `quotedValue` = Σ round2(UnitPrice × Quantity) of its regular lines, `quotedCost` = picked candidate's `unitCost × engineBatches[0]`, `selection` = its pick, `tables.lines` = its regular engine rows (frozen).
  - `quotationView`: a draft refreshes its configurations first (`liveProject` per configuration, the actor's side) and reads the draft again; `lines` = the stored lines each with `LineTotal` (UnitPrice × Quantity, or null). A customer's read strips `UnitPrice`, `U_CF_CalcPrice`, `LineTotal` except on lines of a configuration whose model is `portalPricing: "indicative"`. A posted one: SAP's `DocumentLines` as SAP returns them. `QuotationView.lines: (DraftLine & { LineTotal: number | null })[] | Record<string, unknown>[]`.
  - `uncodedConfigured(sources: SourceDocument[], kept?: CopyLine[]): string[]` replaces `uncodedNewItems`: kept open lines with a `U_CF_Config` and an empty `U_CF_ItemCode`, as `"<line>: <description>"`; `planCopy` refuses with `CONFIGURED_NO_PART_CODE`.
  - Removed: `buildQuoteLines`, `quoteBlock`, `sapItemsOf`, `liveBlock`, `postedLines`, `plainLine`, `newItemCodeOf`.

- [ ] **Step 1: Write the failing tests** (`post.test.ts`, mock agent)

```ts
test("posts the lines as stored, alternatives included, without LineNum", async () => { /* agent store's created quotation: DocumentLines equal draft lines minus LineNum; one dlt_Alternative */ });
test("refuses a quote-item line outside a configuration, naming it", async () => { /* line 2 ItemCode CFG untagged → message contains "2" */ });
test("refuses an uncalculated configuration and one with no pick among several", async () => {});
test("quoted value is the regular lines' totals, cost the engine's", async () => { /* configuration.quotedValue === Σ round2(UnitPrice*Quantity) of regular lines */ });
test("a stale configuration is refreshed before posting: the old commandId is stale", async () => { /* bump model.updatedAt so prices move → post with the form's commandId → CONFLICT STATE_CHANGED */ });
test("the order copy refuses a configured line with no Part code", async () => { /* planCopy over a quotation line U_CF_Config set, U_CF_ItemCode "" → CONFIGURED_NO_PART_CODE */ });
test("a customer reads no price on a draft's lines unless the model is indicative", async () => {});
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/quotations/post.test.ts` → FAIL.

- [ ] **Step 3: Implement.** `ordered-before.ts` keeps leaving quote items out, without the new item.

- [ ] **Step 4: Verify** — `bun test apps/server && bunx tsc -p apps/server/tsconfig.json --noEmit` → the quotations, configurator, entities and portal suites pass except the portal tests Task 8 rewrites (list them in the commit body); no type errors outside `portal/` and `assistant/`.

- [ ] **Step 5: Commit** — `feat(quotations): post the draft's lines as stored; order copy needs a configured line's Part code`

---

### Task 6: Models: quote item uniqueness and line fields at save

**Files:**
- Modify: `apps/server/src/models/router.ts`, `apps/server/src/models/models.test.ts`
- Modify: `apps/app/src/features/model-builder/draftScope.tsx` (pass line fields to `checkModel`)

**Interfaces:**
- Produces:
  - `lineFieldsOf(tenantId: string): Promise<LineFields | undefined>` (`models/router.ts`) — the Quotations schema's DocumentLines fields from `sap_cache` (stale is fine), else one `entitySchema` read through the agent; undefined when neither answers (`// shortcut: a save with SAP down checks no line field; refuse instead if that ever lets a typo through`).
  - Save/create gate: an issue at `pricing.quoteItemCode` when another model of the tenant has the same code (case-blind): `MODEL_QUOTE_ITEM_TAKEN` (`'<code>' is already the quote item of model '<name>'.`), plus `checkModel(…, lineFields)`.
  - Builder: `draftScope` passes `useFieldConstraints("Quotations")`'s `DocumentLines` fields as `LineFields` (undefined while loading).

- [ ] **Step 1: Failing tests** (`models.test.ts`): saving a second model with quote item `cfg` when one has `CFG` → issue path `pricing.quoteItemCode`; a model whose computed reads `lines_Lengh1` saves with a cached schema that has `Lengh1` (seedCache `schema`/`Quotations`), and `lines_Nope` is refused.
- [ ] **Step 2: Run to fail** — `bun test apps/server/src/models` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/server/src/models` → PASS.
- [ ] **Step 5: Commit** — `feat(models): one model per quote item; formulas checked against SAP's line fields`

---

### Task 7: Staff app — the standard lines grid, Configure, the configurator page, the builder

**Files:**
- Modify: `packages/ui/src/types.ts` (`ListColumn.cflMustExist?: false`), `packages/ui/src/list-report/EditGrid.tsx` (`asField` passes `mustExist`, `validateCflCells` skips such columns), `packages/ui/src/object-page/{ObjectPage.tsx,useObjectRecord.ts}` (prop `ownsLines`)
- Modify: `apps/app/src/features/docs/documents.tsx`, `features/docs/quotations/{quotations.tsx,QuotationPage.tsx,save.ts,save.test.ts}`, quotation i18n parts (en/es/eu)
- Delete: `packages/ui/src/quotation/` (`QuotationLines.tsx`, `lines.ts`, `lines.test.ts`)
- Modify: `apps/app/src/features/configurator/{ConfigProcessPage.tsx,CostRail.tsx,useConfigProcess.ts,runView.ts,PriceAnalysis.tsx}`, `packages/ui/src/configurator/{ConfiguratorForm.tsx,ConfigTable.tsx,formHelpers.ts,patch.ts}` (item-grid paths out)
- Modify: model builder — `features/model-builder/{TablePage.tsx,table.ts,structureOps.ts,ParamsTab.tsx,starterModel.ts,visualTestModel.ts,PreviewOverlay.tsx}`
- Modify: `apps/app/src/features/assistant/cards/CandidatesCard.tsx` (one pick)
- Modify: `apps/server/src/configurator/router.ts` `configs.models` answers `quoteItemCode` too

**Interfaces:**
- Consumes: `quotations.configure`, `quotations.get` (lines as DraftLine + LineTotal), `configs.select({ configId, candidateIdx })`, `configs.models` → `{ id, name, description, quoteItemCode }[]`, config view's `lineCount`, `batches`, `lines`, `costs[].lines`.
- Produces:
  - `documentFeature` lines columns gain, hidden by default: `Width1`, `Lengh1`, `U_CF_ItemCode` (label "Part code"; `cflConfig: cfl.salesItems({ columns: [ItemCode, ItemName, hidden SalesUnitLength, hidden SalesUnitWidth] })`, `cflMustExist: false`, `onRowSelect` → `{ ItemDescription: ItemName, Lengh1: SalesUnitLength, Width1: SalesUnitWidth }`), `U_CF_Config` (readonly), `U_CF_CalcPrice` (readonly, label "Calculated price").
  - The draft page uses `documentFeature`'s own `lines` section (table `DocumentLines`); the record's `DocumentLines` = `v.lines`; `ObjectPage ownsLines` makes the grid editable on a draft; `validate` refuses a line with no `ItemCode` (`QUOTATION_LINE_NO_ITEM`, section `lines`); `patchInput` sends `lines: formData.DocumentLines` when it is not the baseline's.
  - `templates.tableActions.lines(sel)` → `<Configure>`: shown with the Configurator licence on a draft; disabled while `dirty` (tooltip `QUOTATION_SAVE_FIRST`). Nothing selected → the models dialog (`quoteItemCode · name`) → `configure({ modelId })`; one configured line → navigate to its configuration; lines on one model's quote item in ≤ 1 configuration → `configure({ lines })`; else an `errorBox` with the reason (`CONFIGURE_*`, app-side texts). On success: invalidate `orpc.quotations.key()`, navigate to `/$slug/quotations/drafts/$id/configurations/$cid`.
  - Configurator page: no item grid; the batches control labelled quantities (`lineCount === 1`) or multipliers; candidates pick one (`configs.select`); the cost rail reads `costs[].lines` labelled by `lines` (Part code, else ItemCode, and description); similar configurations fill parameters only.
  - Builder: the items table page, its structure placement and `itemsTable` uses go; `PreviewOverlay` holds `tables.lines` (default `[{ Quantity: 1 }]`) edited in an `EditGrid` with `Quantity` and `linesRead(draft)`'s fields, labels from the Quotations line metadata, `noExport`.

- [ ] **Step 1: Failing tests** — `save.test.ts`: `patchInput` sends `lines` from `DocumentLines` only when changed and keeps `LineNum`; `packages/ui` EditGrid test (or `objectView.test.ts`): `validateCflCells` leaves a `cflMustExist: false` column's unknown code unmarked.
- [ ] **Step 2: Run to fail** — `bun test apps/app packages/ui` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/app packages/ui && bunx tsc -p packages/ui/tsconfig.json --noEmit && bunx tsc -p apps/app/tsconfig.json --noEmit && bun --cwd apps/app build` → PASS. Then the headless probe (memory: playwright-core + cached chromium, test-tenant login) against the user's running stack only if it is up: new draft → Configure → models dialog → configurator opens; back on the draft, the line shows `CFG`; a price appears after the configuration calculates.
- [ ] **Step 5: Commit** — `feat(app): quotation lines on the standard grid, Configure, configurator without the item grid`

---

### Task 8: Portal

**Files:**
- Modify: `apps/server/src/portal/orpc/quotations.ts`, `apps/server/src/portal/projection.ts`, `portal/orpc/router.ts` (wire `configure`)
- Modify: `apps/portal/src/features/quotations/{QuotationPage.tsx,BlockPage.tsx,OrderedBeforeDialog.tsx,quotation.ts,quotation.test.ts}`, portal i18n parts (en/es/eu)
- Tests: `apps/server/src/portal/{portal-quotations,projection}.test.ts`

**Interfaces:**
- Consumes: `patchDraft` (external), `configure`, `quotationView`, `PORTAL_LINE_FIELDS`.
- Produces:
  - Portal `quotations.patch` lines through `patchDraft` (the allowlist is `PORTAL_LINE_FIELDS`); portal `quotations.configure` (`configuratorWrites`, published models only); `addBlock`/`removeBlock` gone; `models` answers `quoteItemCode`.
  - `submitDraft`: at least one line; every `ItemCode` in ordered-before (one read) or a published model's quote item on a line with `U_CF_Config`; every configuration calculated. Refusals `QUOTE_EMPTY`, `QUOTE_ITEM_NOT_ORDERED`, `QUOTE_BLOCK_NOT_CALCULATED` (renamed `QUOTE_CONFIG_NOT_CALCULATED`).
  - `projection.ts`: no item table; never a `ModelDef`.
  - Portal draft page: `EditGrid` with the portal columns (`ItemCode` read-only), `fixedRows` plus its own Add line opening the item dialog, which lists ordered-before and the published models' quote items; Configure with the same rules as staff (published models). The configuration page (`BlockPage.tsx`) loses its item grid.

- [ ] **Step 1: Failing tests** (`portal-quotations.test.ts`)

```ts
test("a customer's save keeps its line's configuration and drops what it may not write", async () => {
  // stored [{LineNum:0, ItemCode:"CFG", Quantity:1, U_CF_Config: C}]; customer patches [{LineNum:0, ItemCode:"CFG", Quantity:3, UnitPrice:1, U_CF_Config: OTHER, Lengh2: 4}]
  // → stored line Quantity 3, U_CF_Config C, no UnitPrice from the customer, no Lengh2
});
test("submit refuses a quote item outside a configuration and an item never ordered", async () => {});
test("configure offers published models only", async () => { /* unpublished modelId → NOT_FOUND */ });
```

- [ ] **Step 2: Run to fail** — `bun test apps/server/src/portal` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** — `bun test apps/server/src/portal apps/portal && bunx tsc -p apps/portal/tsconfig.json --noEmit && bun --cwd apps/portal build` → PASS.
- [ ] **Step 5: Commit** — `feat(portal): quotation lines on the standard grid, Configure on published models`

---

### Task 9: Assistant and MCP, removals, texts and docs

**Files:**
- Modify: `apps/server/src/assistant/{tools.ts,router.ts,pages.ts,model-guide.ts,skills.ts,extract.ts,chat-eval.ts}` and their tests (`assistant-tools`, `assistant-extract`, `mcp`, `model-guide`, `pages`)
- Modify: `apps/app/src/features/assistant/cards/{data.ts,registry.tsx,PostQuotationCard.tsx}` where they read blocks
- Modify: `CLAUDE.md`, `docs/superpowers/specs/2026-12-06-quotations-design.md` (§5.2, §5.3, §5.11 point to the new spec), `docs/*.md` that mention blocks or the item grid (`grep -ril "block\|item grid\|items grid" docs/*.md`)

**Interfaces:**
- Produces:
  - `quotations_create` takes `modelId` (no `block`); with it, the chat becomes the configuration's (`startQuotation`).
  - New tool `quotations_configure` (`quotations.configure`): in the staff tool set and `MCP_TOOL_NAMES`, hint `ADDS`, Configurator-gated (add it to `CONFIGURATOR_TOOLS` explicitly).
  - `configs_select` takes `{ configId, candidateIdx }`.
  - `model-guide.ts`, `skills.ts`: `lines_<Field>` (SAP's line field names, `lines_count`, quantity split) instead of the item grid; `extract.ts`'s `read_request` proposes lines with SAP field names (`U_CF_ItemCode`, `ItemDescription`, `Quantity`, `Lengh1`, `Width1`), applied with `quotations_patch`.
  - CLAUDE.md: Quotations domain map (configured lines, write-back), config-engine (no items table; `lines_<Field>`), the single-writer rows (`drafts.ts`: lines, `configure`; `config-project.ts` `writeBack`), the order-copy rule on `U_CF_ItemCode`, `packages/ui/src/quotation/` gone from the UI list.

- [ ] **Step 1: Failing tests** — `assistant-tools.test.ts`: `MCP_TOOL_NAMES` contains `quotations_configure` and a member without the Configurator does not get it; `mcp.test.ts` tool list matches.
- [ ] **Step 2: Run to fail** — `bun test apps/server/src/assistant` → FAIL.
- [ ] **Step 3: Implement**, then the docs and texts.
- [ ] **Step 4: Verify the whole branch**

Run: `bun test && bun run dead` and `bunx tsc -p <p>/tsconfig.json --noEmit` for `packages/{b1,config-engine,db,ui}` and `apps/{server,app,portal,admin}`
Expected: all pass (record any failure that was failing on `6375723` before this work, with its output); `dead` exits 0.

- [ ] **Step 5: Commit** — `feat(assistant): Configure as a tool; docs for configured lines`

---

### Task 10: hera's data (with the user, once the branch runs on dev)

Not code. Ask the user before each write.

- [ ] Delete model `ALUMIGRAF (prueba MCP)` (`4525e6e2-5291-4d2f-bf55-0dece950ba40`) — spec §10.2.
- [ ] Fix `ALUMIGRAF Configurador` (`6f22d1ee-…`) in the builder or through `model_edit`: every `items_count` → `lines_count`, `items_salesLength` → `lines_Lengh1`, `items_salesWidth` → `lines_Width1`, `items_quantity` → `lines_Quantity`. They are in: `fresadoFormas` x/y, `laserFormas` x/y, visual `layout` pieceWidth/pieceLength, computed `piezasPorUnidad`, parameters `piezasFormato` and `punzGolpesPieza` defaults. Its `almacen` parameter fed only the gone `whsCode` column: ask whether to delete it.
- [ ] `ensureUdfs` makes `U_CF_CalcPrice` on hera's QUT1 at the next agent answer; confirm with `b1_schema Quotations DocumentLines`.
- [ ] Post one ALUMIGRAF draft with one configured line and one extra batch; read it back: `Lengh1`/`Width1` kept, the alternative line there, `U_CF_CalcPrice` set.
