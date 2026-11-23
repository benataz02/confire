# Configurations → Quotation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quote 1…n configurations of one customer into one SAP quotation from the Configurations list, each quotation line tagged with its configuration, and SAP progress followed per line.

**Architecture:** A QUT1 UDF `U_CF_Config` names each line's configuration; `config_project.b1DocEntry` stays as the project's pointer to its quotation. One per-line document walk (`lineChain` in `doc-chain.ts`, following `BaseType`/`BaseEntry`/`BaseLine`) replaces `documentChain` and `furthestSteps` and serves progress, the timeline and Copy to's step. `quoteDraft`/`createQuote` take `projectIds`; the app gets a *Picked* column, *Copy to → Quotation*, and one quote route `/configs/quote?ids=`.

**Tech Stack:** Bun, oRPC v2 beta, Drizzle/Postgres, SAP B1 Service Layer through the agent (mock agent in tests), React + UI5 Web Components, TanStack Router/Query.

**Spec:** `docs/superpowers/specs/2026-11-16-configs-to-quotation-design.md`

## Global Constraints

- Line UDF: `{ TableName: "QUT1", Name: "CF_Config", Type: "db_Alpha", Size: 36, Description: "Confire configuration" }`; constant `CONFIG_UDF = "U_CF_Config"` exported from `apps/server/src/config-quote.ts`.
- Ownership rule (one function, `lineOwners`, in `doc-chain.ts`): a quotation line belongs to project P if `U_CF_Config === P.id`; if `U_CF_Config` is empty/null it belongs to every project the caller says names that quotation; a tag naming a project not in that list belongs to nobody.
- `projectIds: z.array(z.uuid()).min(1).max(20)` on `configs.quoteDraft` and `configs.createQuote`; `projectId` is removed from both.
- n > 1: every project is internal (`portalCardCode` null), `status === "draft"`, has no quotation in the connected company (`!quotationIn(p, companyDb)`), and all share one non-empty `customer.cardCode`.
- Effective selection: stored `selection` if non-empty, else (exactly one candidate) `candidates[0].perBatch.map(b => ({ candidateIdx: 0, batchQty: b.batchQty }))`, else `[]`.
- Server type gate per project: `bunx tsc -p apps/server/tsconfig.json --noEmit`, `bunx tsc -p apps/app/tsconfig.json --noEmit`, `bunx tsc -p packages/ui/tsconfig.json --noEmit`; tests `bun test` from the repo root (the root bunfig preload — never from `apps/server` with `.env` exported); `bun run db:test` first if `confire_test` is missing.
- Imports carry explicit `.ts` extensions; `import type` for types. Keep existing `// ponytail:` and verified-B1 comments; add `// ponytail: unverified (spec §16)` where stated below.
- Do not run a second Vite or `bun run dev` (the user runs dev); do not touch dev DB singletons.
- No commits unless the user asked for them at execution time; the commit steps below are where a commit belongs if they did.

## Review Focus

1. **A quotation holding a sibling's tagged lines after that sibling re-quoted elsewhere** — old quotation's B-tagged lines must credit nobody when only A names it. Test in Task 1.
2. **Re-quote of one member of a merged quotation** — the sibling's lines must survive the PATCH (`{ LineNum }` kept) and the sibling must stay `quoted`. Test in Task 4.
3. **Retry after a partial merged post** (quotation created, one project's transition done, the call died) — a second call must reuse the quotation (`U_CF_Key`) and transition the rest, not post twice. Test in Task 4.
4. **Copy to with a stale list** — a row picked/draft in the list but quoted or recalculated meanwhile: the server refuses (STATE_CHANGED / BAD_REQUEST naming the project), the quote page shows the error. Test in Task 4 (server refusal of a quoted project in n > 1).
5. **Legacy quotation (untagged lines) on a project's timeline and progress** — must still show its chain and advance. Test in Task 1 (walk) and covered end-to-end by existing `document-mail`/`portal-projects` tests in Task 2.

---

### Task 1: The per-line walk (`lineChain`)

**Files:**
- Modify: `apps/server/src/doc-chain.ts` (replace `documentChain`, `furthestSteps`, `linkedChain`, `flattenChain`'s per-document crediting; keep `quotationsBehind`, `baseClause`, `chainQuery`, types)
- Test: `apps/server/test/doc-chain.test.ts` (rewrite the `furthestSteps` tests onto `lineChain`)

**Interfaces:**
- Produces:
  - `export type QuotationOwners = { docEntry: number; projects: string[] }`
  - `export function lineOwners(tag: unknown, projects: string[]): string[]` — the ownership rule.
  - `export async function lineChain(b1: Pick<B1Transport, "crossJoin">, quotations: QuotationOwners[]): Promise<Map<string, Map<number, ChainDoc[]>>>` — projectId → quotation docEntry → the documents descending from that project's lines of that quotation (orders, deliveries, invoices; deduped by (entity, docEntry); oldest hop first, each hop `DocDate desc` as today).
  - `export function furthestOf(docs: ChainDoc[]): FurthestStep | null` — the latest document of the highest step (`SAP_STEPS` order; ties → later `docDate`); `at` = `docDate.slice(0, 10)`.
  - `FurthestStep`, `ChainDoc`, `ChainEntity`, `quotationsBehind` unchanged.
- `chainQuery`'s line `select` becomes `["BaseType", "BaseEntry", "BaseLine", "LineNum"]`.

- [ ] **Step 1: Rewrite the tests**

Replace the test file's `doc` helper so lines carry `LineNum`, `BaseLine` and (on quotations) `U_CF_Config`, and the store has `Quotations`. Tests (names and assertions):

```ts
// Quotation 1: lines 0 (tag "A"), 1 (tag "B"). Order 10 copies only line 0 (BaseType 23, BaseEntry 1, BaseLine 0).
// Delivery 20 copies order 10 line 0; invoice 30 copies delivery 20 line 0.
// Quotation 2: lines 0,1 untagged (legacy), named by "C". Order 11 copies its line 1. Invoice 31 from order 11 (17).
// Quotation 3: line 0 tagged "B", but only "A" names it. Order 12 copies it.
// Order 19 bases on quotation 99 (never asked for).
test("lineChain: only the project whose lines were copied gets the documents", async () => {
  const r = await lineChain(fake(), [{ docEntry: 1, projects: ["A", "B"] }, { docEntry: 2, projects: ["C"] }, { docEntry: 3, projects: ["A"] }]);
  expect(r.get("A")!.get(1)!.map((d) => `${d.entity}:${d.docEntry}`)).toEqual(["Orders:10", "DeliveryNotes:20", "Invoices:30"]);
  expect(r.get("B")?.get(1) ?? []).toEqual([]);
  expect(r.get("C")!.get(2)!.map((d) => `${d.entity}:${d.docEntry}`)).toEqual(["Orders:11", "Invoices:31"]);
  expect(r.get("A")?.get(3) ?? []).toEqual([]); // B's tag on a quotation only A names: nobody's
  expect(r.get("B")?.get(3)).toBeUndefined();
});
test("furthestOf: highest step, then latest date", () => {
  // invoiced beats a later delivery; of two orders, the later
});
test("lineChain: no quotations, no SAP call", async () => { /* calls === 0, size 0 */ });
test("lineChain: DocEntry is per document type — an unrelated delivery 10 never follows order 10", async () => { /* keep the existing case, with lines */ });
test("lineChain: 4 crossjoins for one chunk (quotation lines, orders, deliveries, invoices)", async () => { /* calls === 4 */ });
```

The `fake` keeps ignoring `$filter` (pairs every document of the lead entity with each of its lines), so attribution — not the filter — must keep strangers out.

- [ ] **Step 2: Run, verify they fail**

Run: `bun test apps/server/test/doc-chain.test.ts`
Expected: FAIL — `lineChain` / `furthestOf` not exported.

- [ ] **Step 3: Implement**

Per chunk of `CHUNK` (25) quotations:
1. `$crossjoin(Quotations, Quotations/DocumentLines)`, filter `Quotations/DocEntry eq Quotations/DocumentLines/DocEntry and (Quotations/DocEntry eq a or …)`, lines select `DocEntry, LineNum, U_CF_Config`, `$top` `PAIRS`. Credit key `23:<docEntry>:<LineNum>` → set of `"<projectId>|<quotation>"` from `lineOwners(tag, projects)`. Only quotations in the chunk count (the fake ignores the filter).
2. Each hop (`Orders` from 23; `DeliveryNotes` from 17; `Invoices` from 17 and 15): a pair's line is credited with the owners of `<BaseType>:<BaseEntry>:<BaseLine>`; its own key `<hopType>:<docEntry>:<LineNum>` carries them (hop types: Orders 17, DeliveryNotes 15, Invoices 13 — Invoices is never a base). A document is in an owner's chain if any of its lines is credited to it. Filter clauses use the previous hop's credited docEntries (`baseClause`), skipped when empty.
3. Build `Map<projectId, Map<quotation, ChainDoc[]>>` from the credited documents (`ChainDoc` from the pair's header fields, as `flattenChain` does now).

Rewrite the file's header comment: `b1DocEntry` is the project's way back to its quotation; `U_CF_Config` on the quotation's lines says whose each line is; the walk follows `BaseLine` from there. Keep the verified-400s block. Delete `documentChain`, `furthestSteps`, `linkedChain`, `Linked`, and `flattenChain` if nothing else uses it.

- [ ] **Step 4: Run, verify pass**

Run: `bun test apps/server/test/doc-chain.test.ts` → PASS. (`tsc` fails in callers until Task 2 — expected.)

- [ ] **Step 5: Commit** — `feat(doc-chain): follow a project's own quotation lines`

---

### Task 2: Callers on the per-line walk

**Files:**
- Modify: `apps/server/src/project-timeline.ts` (`projectDocuments`, `advanceSapSteps`)
- Modify: `apps/server/src/entity-write.ts` (`stepAfterCopy`)
- Test: existing `apps/server/test/document-mail.test.ts`, `portal-projects.test.ts`, `portal-notify.test.ts`, `company-switch.test.ts` must stay green; `apps/server/test/mock-agent.ts` gains line numbering.

**Interfaces:**
- Consumes: `lineChain`, `furthestOf`, `QuotationOwners` (Task 1).
- `advanceSapSteps(tenantId, fence, userId?)` signature unchanged.

- [ ] **Step 1: Mock agent numbers lines as B1 does**

In `mock-agent.ts` `/create`: a document's `DocumentLines` get `LineNum` = index when absent. In `/update`: an added line without `LineNum` gets `max(LineNum) + 1` of the lines kept. Run `bun test apps/server/test/document-mail.test.ts apps/server/test/portal-projects.test.ts` → still PASS (baseline before the switch).

- [ ] **Step 2: Switch the callers**

- `advanceSapSteps`: group the `open` rows by `docEntry` → `QuotationOwners[]` (`projects` = the ids with that `b1DocEntry`); `lineChain`; per project `furthestOf(result.get(id)?.get(docEntry) ?? [])` → `advanceStep` as now.
- `projectDocuments`: one `lineChain(b1, entries.map((docEntry) => ({ docEntry, projects: [projectId] })))` — the project's `quoted` events name these quotations, so untagged lines are its own; each quotation's `chain` = `result.get(projectId)?.get(docEntry) ?? []`, then `.filter(mine)` as now. Keep the per-quotation header read. Update the ponytail comment (now one walk per open, not three crossjoins per quotation).
- `stepAfterCopy`: keep the `STEP_OF`/`companyDb` guard and `quotationsBehind`; replace the project query + `advanceStep` loop with `await advanceSapSteps(ctx.tenantId, inArray(configProject.b1DocEntry, quotations), ctx.userId)` (it already fences by `b1Company`). Drop now-unused imports (`advanceStep`, `ChainEntity` if unused). If importing `project-timeline.ts` from `entity-write.ts` makes a cycle that breaks at load, move `advanceSapSteps` beside `advanceStep` in `project-lifecycle.ts` and re-export.

- [ ] **Step 3: Run**

Run: `bunx tsc -p apps/server/tsconfig.json --noEmit` → clean. `bun test apps/server/test/doc-chain.test.ts apps/server/test/document-mail.test.ts apps/server/test/portal-projects.test.ts apps/server/test/portal-notify.test.ts apps/server/test/company-switch.test.ts` → PASS (pre-existing unrelated failures noted in memory: compare against `git stash` baseline if anything else fails).

- [ ] **Step 4: Commit** — `refactor(progress): timeline, SAP steps and Copy to on the per-line walk`

---

### Task 3: Tagged lines, effective selection, `projectIds` (one project)

**Files:**
- Modify: `apps/server/src/config-quote.ts`, `apps/server/src/agent-pairing.ts` (`CONFIRE_UDFS`), `apps/server/src/orpc/routers/configs.ts` (inputs + descriptions), `apps/server/src/assistant/tools.ts` (`postQuotation`), `apps/server/src/assistant/auto.ts` (`CLIENT_PROJECT_TOOLS`), `apps/app/src/assistant/cards/registry.tsx`
- Test: `apps/server/test/configurator.test.ts`, and every test calling `quoteDraft`/`createQuote` (`document-mail`, `company-switch`, `portal-notify`, `portal-projects`)

**Interfaces:**
- Produces (in `config-quote.ts`):
  - `export const CONFIG_UDF = "U_CF_Config"`
  - `export function effectiveSelection(p: Pick<ConfigProjectRow, "selection" | "candidates">): ConfigSelection[]`
  - `buildQuoteLines` puts `[CONFIG_UDF]: project.id` on every line and reads `effectiveSelection(project)`.
  - `configDocumentCommandId(input: { tenantId: string; projects: { projectId: string; candidates: ConfigCandidate[]; selection: ConfigSelection[]; tables: TableRows }[]; replaces?: number }): string` — hashes `tenantId | canonicalJson({ projects: sorted by projectId, each { projectId, sel, tables }, replaces })` with `sel` built as today.
  - `quoteDraft(tenantId: string, projectIds: string[])` answers `{ commandId, data, totals, quoted, replaces, portal, projects: { id: string; name: string }[] }` (`name` removed).
  - `createQuote(tenantId, userId, input: { projectIds: string[]; commandId: string; header?: Record<string, unknown>; notify?: boolean })`.
- In this task `projectIds.length > 1` throws `BAD_REQUEST` (Task 4 lifts it).

- [ ] **Step 1: Failing tests** (in `configurator.test.ts`)

```ts
test("buildQuoteLines tags every line with the configuration", () => {
  // existing fixture project + model; every line has U_CF_Config === project.id
});
test("a lone candidate with no picks quotes every batch quantity and stores them", async () => {
  // project with one candidate, selection null: quoteDraft lines = one per batch (first regular, rest dlt_Alternative);
  // after createQuote the row's selection equals candidates[0].perBatch mapped to { candidateIdx: 0, batchQty }
});
test("configDocumentCommandId ignores project order", () => {
  // same two projects in either order → same id; a changed selection → different id
});
```

Add `{ TableName: "QUT1", Name: CONFIG_UDF.slice(2), Type: "db_Alpha", Size: 36, Description: "Confire configuration" }` to `CONFIRE_UDFS` in the same step (the mock agent accepts unknown fields, so no fixture change).

- [ ] **Step 2: Run** `bun test apps/server/test/configurator.test.ts` → the three FAIL.

- [ ] **Step 3: Implement** — `effectiveSelection`, the tag, the new commandId shape (`commandIdOf` passes `projects: [p]`), `buildQuoteSeed`'s selection checks on `effectiveSelection`, `createQuote`'s transition `set` adds `selection: effectiveSelection(project)`. Router: `projectIds` input on both procedures; `createQuote`'s description adds "Several configurations of one customer may be merged into one quotation; each line names its configuration (U_CF_Config)." `tools.ts` `postQuotation`: keeps `projectId` in its own input schema, calls with `projectIds: [projectId]`. `auto.ts`: `propose_quotation: "projectIds"`, and `readsClientContent` checks every id when the field is an array (`[value].flat()`; any client project taints). `registry.tsx:207`: `projectId={String((input.projectIds as string[] | undefined)?.[0] ?? "")}`. Move every test call site to `{ projectIds: [id] }`.

- [ ] **Step 4: Run** — `bunx tsc -p apps/server/tsconfig.json --noEmit`; `bun test apps/server/test/configurator.test.ts apps/server/test/document-mail.test.ts apps/server/test/company-switch.test.ts apps/server/test/portal-notify.test.ts apps/server/test/portal-projects.test.ts apps/server/test/assistant-tools.test.ts` → PASS. (App `tsc` is fixed in Task 5.)

- [ ] **Step 5: Commit** — `feat(quote): tag quotation lines with their configuration; quote by projectIds`

---

### Task 4: Merged quotation and per-member re-quote

**Files:**
- Modify: `apps/server/src/config-quote.ts` (`loadQuotable` → many, `quoteDraft`, `createQuote`, `readQuotation`)
- Modify: `CLAUDE.md` (Writing to SAP: "Idempotent quote write-back", the UDF list, "Several picks are one offer"; Portal projects: `advanceStep`/`stepAfterCopy` sentence; `doc-chain.ts` description under "Live queries")
- Test: create `apps/server/test/merged-quote.test.ts` (mock agent: `startMockAgent`, `connectTenant`, `makeTenant`, `makeUser("admin", …)`, `TEST_MODEL`, as `document-mail.test.ts` sets up — internal configurations via `router.configs.create`/`calculate`/`select`)

**Interfaces:**
- Consumes: Task 3's signatures; `lineChain` via `advanceSapSteps` (Task 2).
- `quoteDraft`'s `projects` lists every project in `projectIds` order; `quoted` non-null only when every project is quoted with the same docEntry here; `replaces` only for n = 1.

- [ ] **Step 1: Failing tests** (`merged-quote.test.ts`)

```ts
test("two configurations of one customer → one quotation, lines tagged, both quoted with its DocEntry", async () => {
  // DocumentLines: A's lines (U_CF_Config A) then B's; each config's first pair regular (no LineType), others dlt_Alternative;
  // both rows: status quoted, same b1DocEntry; quotedValue each its own regular pair; one quoted event each
});
test("refused: two customers / a quoted configuration / a client's request in n > 1", async () => {
  // each BAD_REQUEST, message names the offending configuration; nothing posted (agent store unchanged)
});
test("a retry after a partial post reuses the quotation and quotes the rest", async () => {
  // post once; reset B to draft (status, b1DocEntry, quotedAt null) directly in the DB; createQuote again with a fresh draft's commandId
  // → same docEntry, reused true, B quoted, agent store has one quotation
});
test("re-quoting one member rewrites only its lines", async () => {
  // merged A+B; reopen A; change A's input; recalculate; select; quoteDraft([A]) → createQuote([A])
  // → same DocEntry; B's lines unchanged (same LineNum, same values); A's lines new; B still quoted
});
test("an order of A's lines moves A to ordered, B stays quoted", async () => {
  // agent store: push an Orders doc whose one line has BaseType 23, BaseEntry <q>, BaseLine <A's first LineNum>;
  // call router.configs.progress for A and B → A ordered, B quoted
});
```

- [ ] **Step 2: Run** `bun test apps/server/test/merged-quote.test.ts` → FAIL (n > 1 refused).

- [ ] **Step 3: Implement**

- `loadQuotable(tenantId, ids)`: one select, all ids found or `NOT_FOUND`; each needs candidates (`QUOTE_NEEDS_CALCULATION`, prefixed with the project's name for n > 1). Returned in `ids` order.
- n > 1 checks (Global Constraints) with new i18n keys in `apps/server/src/i18n` (`QUOTE_MERGE_ONE_CUSTOMER`, `QUOTE_MERGE_DRAFT_ONLY`, `QUOTE_MERGE_NO_REQUESTS`; each takes the project name).
- `buildQuoteSeed` per project (its checks, message prefixed `"<name>: "` when n > 1); the seed's `DocumentLines` = concatenation; `CardCode`/`CardName`/`DocCurrency` from the first.
- `createQuote`: skip-if-done = every project `quotedOrLater` with one shared docEntry here → `reused`. Else the n = 1 re-quote path as today, or create (pre-check filter by `U_CF_Key` only when `here` is false for all). After the post, `transition("quote")` for each project not already quoted with that docEntry (each its own totals and `selection: effectiveSelection(p)`). Mail: `projects: async () => projectIds`. Portal `CardCode` lock stays (n = 1 only can be a request).
- Re-quote (n = 1, `here`, quotation open): `readQuotation` computes `open` from the header and the lines owned by this project (`lineOwners(line[CONFIG_UDF], [project.id])`); PATCH `DocumentLines` = every not-owned line as `{ LineNum }` then the seed's lines; `replaceCollections: true`; `// ponytail: unverified (spec §16) — that a { LineNum }-only line is kept unchanged under ReplaceCollectionsOnPatch`.
- CLAUDE.md: say a quotation may carry several configurations' lines (`U_CF_Config` on QUT1, made by `ensureUdfs`), `b1DocEntry` is the project's pointer, progress and timeline follow its own lines (`lineChain`), `createQuote` takes `projectIds`.

- [ ] **Step 4: Run** — `bunx tsc -p apps/server/tsconfig.json --noEmit`; `bun test` (root) → the new file PASS, no new failures against the baseline.

- [ ] **Step 5: Commit** — `feat(quote): merge configurations into one quotation; re-quote rewrites only its own lines`

---

### Task 5: The app — Picked, Copy to, one quote page

**Files:**
- Modify: `apps/server/src/orpc/routers/configs.ts` (`picked` field + column in `rows`; rows' description lists it)
- Modify: `apps/app/src/routes/$slug/configs/index.tsx` (column, Copy to)
- Create: `apps/app/src/routes/$slug/configs/quote.tsx`
- Delete: `apps/app/src/routes/$slug/configs/$id_.quote.tsx`
- Create: `apps/app/src/components/configurator/copyToQuote.ts` (pure enablement rule)
- Test: `apps/app/src/components/configurator/copyToQuote.test.ts`
- Modify: `apps/app/src/components/configurator/QuoteCreatePage.tsx`, `ConfigProcessPage.tsx`, `useConfigProcess.ts` (drop `pickNow` if unused), `apps/app/src/assistant/cards/QuoteCard.tsx`, `apps/app/src/i18n/messagebundle*.properties`

**Interfaces:**
- Consumes: `configs.quoteDraft({ projectIds })` answer with `projects: { id; name }[]` (Task 3).
- Produces: `export function copyToQuoteBlock(rows: Row[]): string | null` — null = enabled, else the i18n key of the first failing rule, in this order: `CONFIG_COPY_SELECT` (no rows), `CONFIG_COPY_DRAFT_ONLY` (a status ≠ draft or a `docEntry` set), `CONFIG_COPY_PICK_FIRST` (a `picked` ≠ "yes"), `CONFIG_COPY_ONE_CUSTOMER` (cardCodes not all one non-empty value), `CONFIG_COPY_MAX` (> 20).
- Route: `/$slug/configs/quote`, `validateSearch` → `{ ids: string[] }` from a comma list, uuids only.

- [ ] **Step 1: Failing test** (`copyToQuote.test.ts`, `bun test apps/app/src/components/configurator/copyToQuote.test.ts`)

```ts
const row = (o: Partial<Row> = {}): Row => ({ id: crypto.randomUUID(), status: "draft", docEntry: null, picked: "yes", cardCode: "C1", ...o });
test("enabled for picked drafts of one customer", () => expect(copyToQuoteBlock([row(), row()])).toBeNull());
test("each rule, first failing wins", () => {
  expect(copyToQuoteBlock([])).toBe("CONFIG_COPY_SELECT");
  expect(copyToQuoteBlock([row({ status: "quoted" })])).toBe("CONFIG_COPY_DRAFT_ONLY");
  expect(copyToQuoteBlock([row({ docEntry: 5 })])).toBe("CONFIG_COPY_DRAFT_ONLY");
  expect(copyToQuoteBlock([row({ picked: "no" })])).toBe("CONFIG_COPY_PICK_FIRST");
  expect(copyToQuoteBlock([row(), row({ cardCode: "C2" })])).toBe("CONFIG_COPY_ONE_CUSTOMER");
  expect(copyToQuoteBlock([row({ cardCode: null })])).toBe("CONFIG_COPY_ONE_CUSTOMER");
  expect(copyToQuoteBlock(Array.from({ length: 21 }, () => row()))).toBe("CONFIG_COPY_MAX");
});
```

- [ ] **Step 2: Run** → FAIL (module missing).

- [ ] **Step 3: Implement**

- Server `rows`: `picked: { col: sql<string>\`case when jsonb_array_length(coalesce(${configProject.selection}, '[]'::jsonb)) > 0 or jsonb_array_length(${configProject.candidates}) = 1 then 'yes' else 'no' end\`, kind: "enum" }` in `configFields`, selected in `rows`.
- List: column `{ key: "picked", label: t("CONFIG_COL_PICKED"), type: "enum", options: yes/no, groupable: true }` before `status`; `filterFields` add `{ key: "picked" }`. Toolbar, first: a *Copy to ▾* `Button` + `Menu` with one `MenuItem` *Quotation* (same markup as `CopyTo` in `features/b1/documents.tsx`: `icon="copy"`, `endIcon="slim-arrow-down"`, `accessibilityAttributes`), `disabled={!!block}`, `tooltip={block ? t(block) : undefined}`; the item navigates `to: "/$slug/configs/quote", search: { ids: sel.map(r => String(r.id)) }`.
- `QuoteCreatePage({ projectIds }: { projectIds: string[] })`: query input `{ projectIds }`; breadcrumb: one project → as today (name, `/configs/<id>`, `/configuration` for a request); several → `t("CONFIG_LIST_TITLE")` linking `/configs`; after post, invalidate each id's `configs.get` and `timeline.list`, plus `configs.rows`; "back to config"/Edit-in-config for n > 1 goes to the list. Its title for n > 1 lists the names (`d.projects.map(p => p.name).join(", ")`).
- `quote.tsx`: `head` as the deleted route; component renders `<QuoteCreatePage key={ids.join(",")} projectIds={ids} />`. Delete `$id_.quote.tsx`.
- `ConfigProcessPage`: `toQuote` → `navigate({ to: "/$slug/configs/quote", search: { ids: [id] } })`; `finalize` = `toQuote`; drop `pickNow` from errors/pending, and from `useConfigProcess.ts` if nothing else uses it; update the comment above `needsPick` (the server picks a lone candidate's batches).
- `QuoteCard`: same navigation; its `QuoteDraft` type: `name` → `projects: { id: string; name: string }[]`, display `projects[0]?.name`.
- i18n (English base, and es/eu where neighbouring CONFIG_ keys exist): `CONFIG_COL_PICKED=Picked`, `CONFIG_COPY_TO=Copy to`, `CONFIG_COPY_TARGET_QUOTATION=Quotation`, `CONFIG_COPY_SELECT=Select configurations to quote`, `CONFIG_COPY_DRAFT_ONLY=Only drafts that have no quotation yet`, `CONFIG_COPY_PICK_FIRST=Pick the candidates of every configuration first`, `CONFIG_COPY_ONE_CUSTOMER=One quotation is for one customer`, `CONFIG_COPY_MAX=At most 20 configurations per quotation`.

- [ ] **Step 4: Run** — `bun test apps/app/src/components/configurator/` → PASS; `bun --cwd apps/app build` (regenerates the route tree) → success; `bunx tsc -p apps/app/tsconfig.json --noEmit` and `bunx tsc -p apps/server/tsconfig.json --noEmit` → clean.

- [ ] **Step 5: Commit** — `feat(app): Copy to → Quotation from the configurations list; Picked column; one quote page`

---

### Task 6: Whole-branch check

- [ ] `rg -n "documentChain|furthestSteps|configs/\\$id/quote|pickNow|projectId: id, commandId" apps packages` → no hits outside history/specs.
- [ ] All type gates in Global Constraints + `bunx tsc -p packages/ui/tsconfig.json --noEmit`; `bun test` (root) → no failures beyond the recorded pre-existing ones; `bun run test:ui` → PASS.
- [ ] Hand-check in the user's running dev (no second Vite): Configurations list shows *Picked*; selecting two picked drafts of one customer enables Copy to; the quote page lists both; Post creates one quotation (dev's mock/real agent) — or say plainly it was not run.
