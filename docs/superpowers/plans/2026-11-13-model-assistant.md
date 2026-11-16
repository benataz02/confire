# The model assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `model` skill and nine admin-only tools that let the chat plan, fill and explain a configuration model in the builder (unsaved until the admin's Save), propose masterdata, and read and restore model versions. Along the way, the version diff, the starter model, the restore refusal and the masterdata save each become one piece of code.

**Architecture:**
- `config-engine` gains the one model diff (`model-diff.ts`) and the one starter model. The app and the server both import them.
- The server checks every edit with a new `models.check` (ModelDefZ + `checkModel`) and answers the patch. The panel applies that patch (the tool call's own input) to the builder's record through a handle the builder registers with the assistant shell.
- Masterdata is proposed by a tool and created by the admin's click on a card. The card runs the editor's own save pipeline.

**Tech Stack:** Bun, TypeScript, zod 4, oRPC v2 beta, TanStack AI (`toolDefinition`, `@tanstack/ai-skills`), React + TanStack Router/Query, UI5 Web Components.

**Spec:** `docs/superpowers/specs/2026-11-13-model-assistant-design.md`

## Global Constraints

- `packages/config-engine` stays dependency-free except zod: its `package.json` gets no new dependency.
- Every new tool runs through an `adminProcedure` and is in `CHAT_TOOLS` (sorted). None joins `mcpTools` / `MCP_TOOL_NAMES`.
- No tool writes a model or masterdata. Save stays the admin's, and masterdata Create is the admin's click.
- Imports use explicit `.ts` extensions (follow each file's existing style; `config-engine/src/index.ts` is extensionless). Use `import type` for types (`verbatimModuleSyntax`).
- Type-checking is per project: `bunx tsc -p packages/config-engine/tsconfig.json --noEmit`, `bunx tsc -p apps/server/tsconfig.json --noEmit`, `bunx tsc -p apps/app/tsconfig.json --noEmit`. Run the ones a task touches.
- Run tests from the repo root (`bun test <path>`). The root `bunfig.toml` preload drops the API keys. Server DB tests run only with `DATABASE_URL` set and Postgres up (`docker compose up -d db`, which the user starts).
- UI texts go through i18n: add new keys to `apps/app/src/i18n/parts/*.{en,es,eu}.properties` (English is the base).
- Mark a deliberate shortcut with `// ponytail:` and name its ceiling.
- Work on a branch: `git switch -c model-assistant` before Task 1.

## Review Focus

1. **A new model's draft fails `ModelDefZ`** (`pricing.quoteItemCode: ""` on `/models/new`). The turn must still go through and the tools must still answer: `ModelPropZ` and `models.check` take a loose object. Pinned in Task 5 and Task 6.
2. **The admin edits the builder while a run works.** A patch applied in the panel must keep the admin's other edits, since keyed upserts touch only their own items. Pinned in Task 9.
3. **A queued patch for another model whose navigation the admin cancelled** must not land later on that model. The queue is per target and cleared on the next send. Pinned in Task 9.
4. **A large diff** (a whole model replaced) must not flood the chat: `model_versions` caps its changes at `CHANGES_CAP = 200` and says how many there were. Pinned in Task 6.
5. **A `modelId` from another workspace** is refused (models are tenant-fenced), never read. Pinned in Task 6.

---

### Task 1: One starter model in config-engine

**Files:**
- Modify: `packages/config-engine/src/model.ts` (add `starterModel` beside `itemsTable`)
- Modify: `packages/config-engine/src/index.ts` (export it)
- Modify: `apps/app/src/components/model-builder/starterModel.ts` (keep `localizeItems`; replace `starterModel` with `localStarter`)
- Modify: `apps/app/src/components/model-builder/draftScope.tsx:90`, `structureOps.test.ts`, `versionDiff.test.ts`, `ParamsTab.tsx` (imports only)
- Move test: `apps/app/src/components/model-builder/starterModel.test.ts` → `packages/config-engine/test/starter.test.ts`

**Interfaces:**
- Produces: `starterModel(name: string): ModelDef` from `@confire/config-engine`, unlabelled. It returns exactly today's value with no `t`: section `{ key: "main", title: "General", groups: [{ key: "group", title: "", params: ["items"] }] }`, `tables: [itemsTable()]`, `pricing: { margin: 20, quoteItemCode: "" }`, `batchDefaults: [1, 10, 100]`.
- Produces: `localStarter(name: string, t: Translate): ModelDef` in the app's `starterModel.ts`. It is the engine's `starterModel` with `localizeItems(tables[0], t)` and the section title `copy(t, "MODEL_STARTER_SECTION", "General")`.

- [ ] **Step 1: Move the test** to `packages/config-engine/test/starter.test.ts`, importing `starterModel` and `checkModel` from `../src/index`. Keep both assertions:
  - `checkModel(starterModel(""), []).map((i) => i.path)` equals `["pricing.priceList"]`
  - `starterModel("Cable").name` is `"Cable"`
- [ ] **Step 2: Run** `bun test packages/config-engine/test/starter.test.ts`. Expected: FAIL, `starterModel` is not exported.
- [ ] **Step 3: Implement** `starterModel(name)` in `model.ts` and export it from `index.ts`. In the app, rewrite `starterModel.ts` to export `localizeItems` and `localStarter`. Update the callers:
  - `draftScope.tsx` → `localStarter("", t)`
  - `versionDiff.test.ts` → `localStarter("M", t)`
  - `structureOps.test.ts` → the engine's `starterModel("T")`
- [ ] **Step 4: Run**:
  - `bun test packages/config-engine apps/app/src/components/model-builder`
  - tsc for config-engine and app

  Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "refactor(config-engine): one starter model for the builder and the server"`

---

### Task 2: One model diff in config-engine

**Files:**
- Create: `packages/config-engine/src/model-diff.ts`
- Modify: `packages/config-engine/src/dsl.ts` (add `asCode`, `asLiteral`, moved verbatim from `apps/app/src/components/model-builder/lines.ts:14-17`, comment included)
- Modify: `packages/config-engine/src/index.ts`
- Modify: `apps/app/src/components/model-builder/versionDiff.ts` (keep only `diffLabels`, `restoreBlock`)
- Modify: `apps/app/src/components/model-builder/VersionsPage.tsx`, `lines.ts`, `LineTables.tsx`, `lines.test.ts` (imports from `@confire/config-engine`)
- Modify: `apps/app/src/features/model/model.ts:12` (`MODEL_SECTIONS … as const satisfies Record<ModelArea, string>`)
- Create test: `packages/config-engine/test/model-diff.test.ts`
- Modify test: `apps/app/src/components/model-builder/versionDiff.test.ts`
- Modify: `CLAUDE.md`: the sentence "the builder's Versions page diffs two (`versionDiff.ts`)" becomes "diffs two (`config-engine`'s `modelChanges`, which the assistant uses too)"

**Interfaces:**
- Produces (from `@confire/config-engine`):
  - `type ModelArea = "settings" | "params" | "rules" | "outputs" | "history"`
  - `const AREA_OF: Record<string, ModelArea>`: today's map
  - `type Change`: unchanged from `versionDiff.ts`
  - `type Labels = { areas: Record<string, string>; fields: Record<string, string>; yes: string; no: string }`
  - `type ModelSnapshot = { definition: ModelDef; portal?: boolean; portalPricing?: string }`
  - `modelChanges(before: ModelSnapshot, after: ModelSnapshot, labels?: Labels): Change[]`. With no `labels`: `areas {}`, `fields {}`, `yes: "true"`, `no: "false"`, so `area` is the `ModelArea` id and `field` is the path.
  - `asCode(expr: string): string | undefined` and `asLiteral(text: string): string`
- The flattening reads only `definition`, `portal` and `portalPricing`, so passing a whole `models.version` answer (which also has `version`) is safe.

- [ ] **Step 1: Write `packages/config-engine/test/model-diff.test.ts`**.
  - **Base model:** `starterModel("M")` with the `width`/`height` parameters and the two BOM lines of today's `base()`, wrapped as `{ definition, portal: false, portalPricing: "request" }`.
  - **Labels:** an inline `L: Labels`:
    - `areas`: `params` → `"MODEL_SECTION_PARAMS"`, `outputs` → `"MODEL_SECTION_OUTPUTS"`, `settings` → `"MODEL_SECTION_SETTINGS"`
    - `fields`, in this order: `"parameters[].defaultExpr": "MODEL_DEFAULT"`, `"bom[].itemCode": "MODEL_ITEM"`, `"bom[].qty": "MODEL_QTY_PER"`, `"portal": "MODEL_PORTAL_PUBLISH"`, `"constraints[].kind": "MODEL_TYPE"`
    - `yes: "MODEL_YES"`, `no: "MODEL_NO"`
  - **Moved verbatim** from `versionDiff.test.ts` (with `L` as above): "a changed parameter field…", "reordering parameters…", "an inserted BOM line…", "an edited BOM line…", "jsonb key order…", "a field without a label…", "portal columns…", "a removed parameter…", "rows follow the builder's field order…", "a rule's kind reads as its type".
  - **New tests:**

  ```ts
  test("without labels: tab ids, raw paths, true/false", () => {
    const a = base();
    expect(modelChanges(a, edit(a, (d) => { d.parameters[0]!.defaultExpr = "120"; }))).toEqual([{
      area: "params", item: "Width (width)", field: "parameters[].defaultExpr",
      path: "parameters[].defaultExpr", kind: "changed", before: "100", after: "120",
    }]);
    expect(modelChanges(a, { ...a, portal: true })).toEqual([expect.objectContaining({ area: "settings", before: "false", after: "true" })]);
  });

  test("a version number beside the snapshot is not a change", () => {
    const a = base();
    expect(modelChanges({ ...a, version: 1 } as never, { ...a, version: 2 } as never)).toEqual([]);
  });

  test("lines: a removed line is removed rows for it alone; an edit next to an insert pairs in order", () => {
    const a = edit(base(), (d) => { d.bom.push({ itemCode: '"C-01"', qty: "1" }); });
    const gone = modelChanges(a, edit(a, (d) => { d.bom.splice(1, 1); }));
    for (const r of gone) expect(r).toMatchObject({ item: "#2 · B-01", kind: "removed" });
    const both = modelChanges(a, edit(a, (d) => { d.bom[0]!.qty = "5"; d.bom.splice(1, 0, { itemCode: '"N-01"', qty: "1" }); }));
    expect(both.filter((r) => r.kind === "added").every((r) => r.item?.endsWith("N-01"))).toBe(true);
    expect(both).toContainEqual(expect.objectContaining({ path: "bom[].qty", kind: "changed", before: "1", after: "5" }));
  });
  ```

  Also move `lines.test.ts`' "asCode reads a single quoted literal…" test into `packages/config-engine/test/dsl.test.ts`.
- [ ] **Step 2: Run** `bun test packages/config-engine/test/model-diff.test.ts packages/config-engine/test/dsl.test.ts`. Expected: FAIL, nothing is exported yet.
- [ ] **Step 3: Move the code.**
  - `modelChanges`, `itemName`, `lineName`, `format`, `Change`, `Labels` and `AREA_OF` go to `model-diff.ts`, keeping the file's header comment. `flat` becomes `(s) => ({ ...s.definition, portal: s.portal, portalPricing: s.portalPricing })`.
  - Replace `diffArrays` with a local LCS over the lines' `canonicalJson` strings. It returns runs `{ kind: "same" | "removed" | "added"; count: number }[]`, and `walkLines` consumes counts (slicing `A`/`B` at `ia`/`ib`) with today's "a removed run right before an added run is the same lines edited" pairing. The algorithm (keep the ponytail line):

  ```ts
  // ponytail: O(n·m) table over one list's lines — a model's BOM/routing is tens of lines.
  function runs(a: string[], b: string[]): { kind: "same" | "removed" | "added"; count: number }[] {
    const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    const out: { kind: "same" | "removed" | "added"; count: number }[] = [];
    const push = (kind: "same" | "removed" | "added") => {
      const last = out.at(-1);
      if (last?.kind === kind) last.count++; else out.push({ kind, count: 1 });
    };
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { push("same"); i++; j++; }
      else if (j >= b.length || (i < a.length && L[i + 1]![j]! >= L[i]![j + 1]!)) { push("removed"); i++; }
      else { push("added"); j++; }
    }
    return out;
  }
  ```
  - `lineName` uses the engine's `asCode`.
  - Export everything from `index.ts`. `versionDiff.ts` keeps `diffLabels` and `restoreBlock`, importing `Labels` from the engine. `VersionsPage.tsx` imports `AREA_OF`, `modelChanges` and `Change`/`Labels` from the engine.
  - Remove `asCode`/`asLiteral` from `lines.ts` and import them from the engine everywhere they were used.
  - `versionDiff.test.ts` keeps the four `restoreBlock` tests plus one:

  ```ts
  test("diffLabels lends the builder's words and field order to the engine's diff", () => {
    const a = base();
    const b = edit(a, (d) => { d.parameters[0]!.defaultExpr = "120"; d.bom.push({ qty: "3", itemCode: '"C-01"' }); });
    expect(modelChanges(a, b, L).map((r) => [r.area, r.field])).toEqual([
      ["MODEL_SECTION_PARAMS", "MODEL_DEFAULT"], ["MODEL_SECTION_OUTPUTS", "MODEL_ITEM"], ["MODEL_SECTION_OUTPUTS", "MODEL_QTY_PER"],
    ]);
  });
  ```
- [ ] **Step 4: Run**:
  - `bun test packages/config-engine apps/app/src/components/model-builder`
  - tsc for config-engine and app
  - `grep -rn '"diff"' packages/config-engine` (expected: nothing)

  Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "refactor(config-engine): one model diff for the Versions page and the assistant"`

---

### Task 3: One restore

**Files:**
- Modify: `apps/app/src/components/model-builder/versionDiff.ts` (`restoreBlock`, `RESTORE_REFUSAL`)
- Modify: `apps/app/src/components/model-builder/draftScope.tsx` (`Scope.restore`)
- Modify: `apps/app/src/components/model-builder/VersionsPage.tsx` (button)
- Test: `apps/app/src/components/model-builder/versionDiff.test.ts`

**Interfaces:**
- Produces:
  - `type RestoreBlock = "dirty" | "stale" | "same"`
  - `restoreBlock(record: { dirty: boolean; baseline: Row | null; formData: Row }, newest: ModelRow, target: ModelRow): RestoreBlock | null`. It checks `dirty` first, then today's stale/same against `baseline ?? formData`.
  - `const RESTORE_REFUSAL: Record<RestoreBlock, string>` = `{ dirty: "MODEL_VERSION_RESTORE_DIRTY", stale: "MODEL_VERSION_RESTORE_STALE", same: "MODEL_VERSION_RESTORE_SAME" }` (existing i18n keys)
  - `Scope.restore(version: number): Promise<RestoreBlock | null>` replaces `restore(version, definition)`. It fetches, through `qc.fetchQuery` with the Versions page's query options: `models.versions({ id })`, then `models.version` for `version` and for the newest line. It returns `restoreBlock(record, newest, target)`, or loads `target.definition` with `restoredFrom` and returns null. On an unsaved model (no `id`) it returns `"stale"`.

- [ ] **Step 1: Update the four `restoreBlock` tests** to pass a record `{ dirty: false, baseline: toRecord(loaded), formData: toRecord(loaded) }`, and add:

  ```ts
  test("restore is refused over unsaved edits", () => {
    const loaded = base();
    const rec = { dirty: true, baseline: toRecord(loaded), formData: toRecord(loaded) };
    expect(restoreBlock(rec, loaded, edit(loaded, (d) => { d.pricing.margin = 5; }))).toBe("dirty");
  });
  ```
- [ ] **Step 2: Run** `bun test apps/app/src/components/model-builder/versionDiff.test.ts`. Expected: FAIL (the signature and `"dirty"` don't exist yet).
- [ ] **Step 3: Implement** `restoreBlock`, `RESTORE_REFUSAL` and `Scope.restore(version)`.
  - In `VersionsPage.tsx`, the refusal becomes `block ? t(RESTORE_REFUSAL[block]) : undefined`, with `block = mine.data && latest.data ? restoreBlock(m.record, latest.data, mine.data) : undefined`. The button is `disabled={block !== null}`.
  - Its click becomes `const b = await m.restore(selected.version)`: a refusal is `toast(t(RESTORE_REFUSAL[b]))`; otherwise navigate and toast `MODEL_VERSION_LOADED` as today.
- [ ] **Step 4: Run** `bun test apps/app/src/components/model-builder` and tsc for the app. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "refactor(model-builder): one restore — restoreBlock refuses dirty, the scope fetches and checks"`

---

### Task 4: One masterdata save

**Files:**
- Create: `apps/app/src/components/masterdata/store.ts`
- Modify: `apps/app/src/components/masterdata/MasterdataEditor.tsx` (`onSave`, `invalidate`; import `prunedColUi` from `store.ts`)
- Test: `apps/app/src/components/masterdata/store.test.ts`

**Interfaces:**
- Produces:
  - `type MasterdataSave = Parameters<typeof client.masterdata.save>[0]`
  - `type MasterdataApi = { queryPage(i: { target: "b1" | "beas"; query: unknown; columns: string[]; top: number }): Promise<{ columns: string[] }>; save(i: MasterdataSave): Promise<{ id: string }> }`
  - `storeMasterdata(api: MasterdataApi, input: MasterdataSave): Promise<{ id: string; stored: MasterdataSave }>`. A query is test-read first (`top: 5`). It is stored with the answered `columns` and its `labels`/`hidden` pruned by `prunedColUi`; a table goes to `save` as given.
  - `masterdataChanged(qc: QueryClient): Promise<unknown>`: today's `invalidate` (`masterdata.list`, `masterdata.rows`, `models`).
  - `prunedColUi(columns, labels, hidden)`: moved verbatim from the editor and exported.
- Callers start `masterdata.sync` themselves for a query (the editor through its mutation, for its toast and busy state).

- [ ] **Step 1: Write `store.test.ts`** with a fake `api` that records its calls:

  ```ts
  test("a query is stored with the columns its test read answered, labels pruned to them", async () => {
    const calls: unknown[] = [];
    const api = { queryPage: async () => ({ columns: ["ItemCode", "ItemName"] }), save: async (i: unknown) => { calls.push(i); return { id: "m1" }; } };
    const q = { target: "b1" as const, query: { entitySet: "Items" }, columns: ["ItemCode", "Typo"], labels: { ItemCode: "Code", Typo: "x" }, hidden: ["Typo"] };
    const r = await storeMasterdata(api as never, { name: "Items", kind: "query", query: q });
    expect(r.id).toBe("m1");
    expect(calls[0]).toMatchObject({ kind: "query", query: { columns: ["ItemCode", "ItemName"], labels: { ItemCode: "Code" } } });
    expect((calls[0] as { query: { hidden?: string[] } }).query.hidden ?? []).toEqual([]);
  });

  test("a table is saved as given, with no read", async () => {
    let read = false;
    const api = { queryPage: async () => { read = true; return { columns: [] }; }, save: async () => ({ id: "t1" }) };
    await storeMasterdata(api as never, { name: "Sizes", kind: "table", columns: [{ key: "k", label: "K", type: "string" }], rows: [["a"]] } as never);
    expect(read).toBe(false);
  });
  ```
- [ ] **Step 2: Run** `bun test apps/app/src/components/masterdata/store.test.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement `store.ts`.**
  - The editor's `onSave` calls `storeMasterdata({ queryPage: testFetch.mutateAsync, save: save.mutateAsync }, input)`, then `await masterdataChanged(qc)`, its toast, `sync.mutate` for a query, and its navigate. It rebuilds its draft from `stored`.
  - The editor's `invalidate` becomes `() => masterdataChanged(qc)`. Wrap the oRPC calls in plain functions, not the proxy (memory: an oRPC client passed as a value breaks).
- [ ] **Step 4: Run** `bun test apps/app/src/components/masterdata` and tsc for the app. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "refactor(masterdata): one save pipeline for the editor and the chat's card"`

---

### Task 5: `models.check`

**Files:**
- Modify: `apps/server/src/orpc/routers/models.ts`
- Modify: `apps/server/src/orpc/routers/masterdata.ts:54` (`export const SaveZ`, used by Task 7)
- Test: `apps/server/test/models.test.ts`

**Interfaces:**
- Consumes: `starterModel` (Task 1), `applyModelPatch`, `checkModel`, `ModelDefZ`, `ModelPatchZ`.
- Produces: `modelsRouter.check`, an `adminProcedure`.
  - Input: `{ definition: z.record(z.string(), z.unknown()), patch: ModelPatchZ.optional() }`.
  - Output: `{ definition: ModelDef, issues: Issue[], added: Issue[] }`. `definition` is the base with the patch laid over it (`applyModelPatch`), unparsed. `issues` is `gateIssues(definition)`. `added` is the result's issues whose `message` is absent from the base's issues.
  - It writes nothing.
- Produces: `gateIssues(definition: ModelDef, known: KnownTable[], tenant: string): Issue[]`, local to `models.ts`. It returns the `ModelDefZ.safeParse` issues, as `{ path, message }` with the path written `parameters[2].defaultExpr`, followed by `checkModel(definition, known, tenant)`. `assertValid` keeps its own behaviour (save's input is already parsed). The builder runs `checkModel` on unparsed drafts too.

- [ ] **Step 1: Write tests** in `models.test.ts`, inside its DB-gated describe:

  ```ts
  test("check: the gate's issues for a draft, a patch's added ones, nothing written", async () => {
    const before = await db.select().from(configModel).where(eq(configModel.tenantId, tenantId));
    const r = await call(router.models.check, { definition: starterModel("") as never }, ctx);
    expect(r.issues.map((i) => i.path).sort()).toEqual(["pricing.priceList", "pricing.quoteItemCode"]);
    const p = await call(router.models.check, {
      definition: starterModel("") as never,
      patch: { parameters: { upsert: [{ key: "w", label: "W", type: "number", ui: "input", defaultExpr: "nope +" }] } },
    }, ctx);
    expect(p.added.some((i) => i.path === "parameters[0].defaultExpr")).toBe(true);
    expect(p.added.map((i) => i.path)).not.toContain("pricing.priceList"); // already there: not added
    expect(p.definition.parameters.map((x) => x.key)).toEqual(["w"]);
    expect(await db.select().from(configModel).where(eq(configModel.tenantId, tenantId))).toEqual(before);
  });

  test("check is admin-only", async () => {
    await expect(call(router.models.check, { definition: starterModel("") as never }, memberCtx)).rejects.toThrow();
  });
  ```

  (Use the file's existing tenant, admin `ctx` and a `member` context; add one with `makeUser("member", tenantId)` if the file has none.)
- [ ] **Step 2: Run** `bun test apps/server/test/models.test.ts`. Expected: FAIL (`router.models.check` is undefined).
- [ ] **Step 3: Implement** `gateIssues` and `check` (`knownTables(await masterdataRows(context.tenantId))`, `context.tenantSlug`), and export `SaveZ`.
- [ ] **Step 4: Run** `bun test apps/server/test/models.test.ts` and tsc for the server. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(models): models.check — the save gate on a draft and a patch, nothing written"`

---

### Task 6: The model tools

**Files:**
- Create: `apps/server/src/assistant/model-tools.ts`
- Modify: `apps/server/src/assistant/tools.ts`:
  - `ToolCtx += { model?: PageModel; draft?: { modelId: string; definition: ModelDef } }`
  - export `run`
  - spread `modelTools(ctx)` in `allTools`
  - add the four names to `procedureOf`
- Modify: `apps/server/src/assistant/pages.ts` (`CHAT_TOOLS` += the four)
- Modify: `apps/server/src/assistant/route.ts` (`PropsZ.model: ModelPropZ.optional()`; pass `model` into `chatTools`)
- Create test: `apps/server/test/assistant-model-tools.test.ts`
- Modify test: `apps/server/test/assistant-tools.test.ts` ("no tool posts, and no tool is admin-only" becomes "only the model skill's tools are admin-only")

**Interfaces:**
- Consumes: `models.check` (Task 5), `modelChanges` (Task 2), `starterModel` (Task 1), `procedureTool`/`run` (`tools.ts`).
- Produces (in `model-tools.ts`):
  - `MODEL_TOOLS = ["model_edit", "model_get", "model_restore", "model_versions"] as const`
  - `CHANGES_CAP = 200`
  - `ModelPropZ = z.object({ id: z.uuid().nullable(), definition: z.record(z.string(), z.unknown()), dirty: z.boolean() })` and `type PageModel = { id: string | null; definition: ModelDef; dirty: boolean }`
  - `modelTools(ctx: ToolCtx): Record<string, AnyServerTool>`
- The base for a `modelId` (absent → the page's: `ctx.model.id ?? "new"`):
  1. `ctx.draft` when its `modelId` matches
  2. else the page's definition when it is the page's model
  3. else `starterModel("")` for `"new"`
  4. else `models.get({ id }).definition`

  No page model and no `modelId` is an error: "No model is open: pass modelId (an id from configs_models, or \"new\")".
- Tool answers (the panel reads these keys; Task 9):
  - `model_get { modelId? }` → `{ modelId, dirty, definition, issues }` (through `models.check`)
  - `model_edit { modelId?, patch: ModelPatchZ }`:
    - when `added` is non-empty: throws `Not applied: this patch adds problems — <path>: <message>; …`
    - otherwise: sets `ctx.draft` and answers `{ applied: true, modelId, open: issues }`
  - `model_versions { modelId: uuid, version?: int, against?: int }`:
    - no `version`: `{ versions }` (the `models.versions` lines)
    - with `version`: `{ version: <its line>, against, changes, total }`. `changes` is `modelChanges(snapshot(against), snapshot(version))` sliced to `CHANGES_CAP`; `against` defaults to `version - 1`. Version 1 with no `against` answers `{ version, first: true }`.
  - `model_restore { modelId: uuid, version: int }`:
    - refused with "The builder has unsaved edits: ask the admin to save or discard them first" when `ctx.model` is that model and `dirty`, or when `ctx.draft` is that model
    - otherwise: `{ restore: { modelId, version }, issues }`, where `issues` is the snapshot's `models.check` answer
- Tool descriptions: one or two sentences each, saying what the answer holds and that nothing is saved.

- [ ] **Step 1: Write `assistant-model-tools.test.ts`** (DB-gated, `world()` built like `assistant-tools.test.ts`'s).
  - **World:**
    - an admin and a member user
    - masterdata `Materials`, a table with columns `code`, `name`
    - a model created through `router.models.create` from `VALID = { ...starterModel("Cable"), pricing: { margin: 20, quoteItemCode: "CFG", priceList: 1 } }`, plus a parameter `mat` whose domain is the `Materials` table
    - `ctx.model = { id, definition, dirty: false }`
  - **Tests:**
    - `model_get answers the page's draft and its issues`: `issues` is `[]` and `definition.name` is `"Cable"`.
    - `model_edit applies a clean patch and lays a second over the first`:
      - the first answer `toMatchObject({ applied: true, modelId: id, open: [] })`
      - a second patch's upsert keys plus the first's are both in `ctx.draft.definition.parameters`
    - `model_edit refuses a patch that adds a problem, naming it`: a `defaultExpr: "nope +"` upsert rejects with `/Not applied.*parameters\[/`, and `ctx.draft` is unchanged.
    - `model_edit on "new" starts from the starter`: `model_edit({ modelId: "new", patch: { name: "Conveyor" } })` resolves `applied`, and `open` names `pricing.priceList`.
    - `the page's draft may fail ModelDefZ`:
      - `ModelPropZ.parse({ id: null, definition: starterModel(""), dirty: true })` does not throw
      - `model_get` with that page model answers `pricing.quoteItemCode` among its issues
    - `model_versions lists, and answers changes against the previous or a given version`:
      - save a relabel through `router.models.save` (version 2)
      - `{ modelId }` has two lines
      - `{ modelId, version: 2 }` has a change with `path: "parameters[].label"` and `area: "params"`
      - `{ modelId, version: 1, against: 2 }` has the reverse
    - `model_versions caps its changes`:
      - save a version with 120 new parameters
      - `changes.length` is `CHANGES_CAP`
      - `total` is greater than `CHANGES_CAP`
    - `model_restore refuses unsaved edits and answers a renamed table as an issue`:
      - with `ctx.model.dirty = true` it rejects `/unsaved edits/`
      - rename `Materials` → `Stock` through `router.masterdata.save` (a version)
      - `model_restore({ modelId, version: 1 })` (dirty false) answers `restore: { modelId, version: 1 }` and an issue whose message names `Materials`
    - `a model of another workspace is refused`: `model_get({ modelId: <a model created in a second tenant> })` rejects.
    - `every model tool refuses a member`: each of the four rejects under the member's headers.
  - In `assistant-tools.test.ts`, the admin-only test becomes:

  ```ts
  test("no tool posts, and only the model skill's tools are admin-only", () => {
    const admin = new Set<string>(MODEL_TOOLS);
    for (const name of CHAT_TOOLS) {
      const p = procedureOf(name);
      expect(p?.["~orpc"].orderedMiddlewares.some((m) => m.middleware === requireAdmin) ?? false).toBe(admin.has(name));
    }
  });
  ```

  In `apps/server/test/mcp.test.ts`, add `for (const n of MODEL_TOOLS) expect(MCP_TOOL_NAMES).not.toContain(n)`.
- [ ] **Step 2: Run** `bun test apps/server/test/assistant-model-tools.test.ts apps/server/test/assistant-tools.test.ts`. Expected: FAIL (no module / missing tools).
- [ ] **Step 3: Implement** `model-tools.ts` and the `tools.ts`/`pages.ts`/`route.ts` changes. `model_versions` reads snapshots with `call(modelsRouter.version, …)` under the tool's headers (`run` + the same context as `procedureTool`).
- [ ] **Step 4: Run** the two test files, then `bun test apps/server/test/assistant-*.test.ts` and tsc for the server. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(assistant): model tools — read, edit as unsaved patches, versions, restore"`

---

### Task 7: The masterdata tools

**Files:**
- Modify: `apps/server/src/assistant/model-tools.ts` (`MASTERDATA_TOOLS`, `masterdataTools`)
- Modify: `apps/server/src/assistant/tools.ts` (spread `masterdataTools(ctx)` in `allTools`; add the five to `procedureOf`)
- Modify: `apps/server/src/assistant/pages.ts` (`CHAT_TOOLS` += the five)
- Modify: `apps/server/src/assistant/route.ts:91` (`WAITS` += `"masterdata_propose"`)
- Test: `apps/server/test/assistant-model-tools.test.ts`, `apps/server/test/assistant-tools.test.ts` (admin set includes `MASTERDATA_TOOLS`), `apps/server/test/b1-tools.test.ts` (its `untilAsked` tests), `apps/server/test/mcp.test.ts`

**Interfaces:**
- Consumes: `SaveZ` (Task 5), `masterdataRouter`, `procedureTool`, `LIST_CAP`.
- Produces:
  - `MASTERDATA_TOOLS = ["masterdata_entities", "masterdata_fields", "masterdata_list", "masterdata_propose", "masterdata_queryPage"] as const`
  - `masterdataTools(ctx: ToolCtx): Record<string, AnyServerTool>`:
    - `masterdata_list`: `procedureTool("masterdata.list", …, { slim })`. `slim` caps each table's `rows` at `LIST_CAP` and adds `rowTotal`.
    - `masterdata_entities`, `masterdata_fields`: plain `procedureTool`.
    - `masterdata_queryPage`: `procedureTool` with `{ cap: true }`.
    - `masterdata_propose`: input `z.object({ masterdata: SaveZ })` (Claude's tool input must be an object at the top). It reads `masterdata.list`.
      - Refused when an `id` names no row: "No masterdata with id <id>".
      - Refused when another row has the name: "A masterdata named \"<name>\" exists (id <id>): use its id to change it, or another name".
      - Otherwise answers `{ proposal: { op: id ? "update" : "create", before?: <that row, slimmed>, after: masterdata } }`.
- The card (Task 10) reads `output.proposal`.

- [ ] **Step 1: Write tests.**
  - In `assistant-model-tools.test.ts`:
    - `masterdata_list caps a table's rows`: 30 rows give `rows.length === LIST_CAP` and `rowTotal === 30`.
    - `masterdata_propose answers before → after and writes nothing`: an update of `Materials` with a new row answers `op: "update"` with `before.name === "Materials"`, and the row count in `config_masterdata` is unchanged.
    - `masterdata_propose refuses a taken name`: a create named `"Materials"` rejects `/exists/`.
    - `every masterdata tool refuses a member`.
  - In `b1-tools.test.ts`' `untilAsked` tests: a last assistant message calling `masterdata_propose` stops the loop (mirror the existing cases).
  - In `assistant-tools.test.ts`: the admin set is `[...MODEL_TOOLS, ...MASTERDATA_TOOLS]`. In `mcp.test.ts`: no `MASTERDATA_TOOLS` name is in `MCP_TOOL_NAMES`.
- [ ] **Step 2: Run** those files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test apps/server/test/assistant-*.test.ts` and tsc for the server. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(assistant): masterdata tools — read, sources, test reads, proposals that wait for the admin"`

---

### Task 8: The `model` skill, page note and prompts

**Files:**
- Modify: `apps/server/src/assistant/skills.ts` (`MODEL` text; `SKILL_LIST` += `{ name: "model", … }`)
- Modify: `apps/server/src/assistant/pages.ts`:
  - `Page.section`'s argument `+= { model?: { id: string | null; name: string; dirty: boolean } }`
  - `model` page note
  - `pageFor` builder-route rule
  - `SYSTEM` skill bullet
  - `GENERAL`
- Modify: `apps/server/src/assistant/route.ts` (pass `model: props.model && { id, name: String(definition.name ?? ""), dirty }` into `page.section`)
- Modify: `apps/app/src/i18n/parts/assistant.{en,es,eu}.properties` (`ASSISTANT_SKILL_model`: en "to build a model", es "para crear un modelo", eu "eredu bat egiteko")
- Modify: `CLAUDE.md` (the assistant section: "One chat, three agents by skill" → four; the `model` skill builds and changes models in the builder through `model_edit` patches the panel applies, unsaved until Save, and proposes masterdata, all admin-only and not over MCP)
- Test: `apps/server/test/assistant-tools.test.ts`

**Interfaces:**
- `pageFor(routeId)` returns the `model` page for every route matching `/^\/\$slug\/models\/(\$id|new)(\/|$)/` (index, parameter, table, visual, versions). The two `PAGES` entries for models are deleted.
- The `model` note:
  - with `model`: `The user is in the model builder, on model "<name>" (id <id>)`, or `on a new, unsaved model`, plus ` with unsaved edits` when dirty
  - then: `Load the model skill if it is not in this chat yet, and read the model with model_get before changing it: the admin edits it too. Nothing you change is saved until the admin presses Save.`
- `SYSTEM`'s skill bullet adds: `building or changing a configuration model, its masterdata or its versions → model`.
- `GENERAL` adds: `build or change a configuration model (admins)`.
- `MODEL` covers the spec's §7 list in full, in the style and length of `REPORT`.
  - The formula functions and signatures are copied from `apps/app/src/components/model-builder/exprGuide.ts`' `FUNC_GUIDE`/`OP_GUIDE`.
  - It must state:
    - the loop: understand → ask → plan + `ask_user` "Build it like this?" → masterdata proposals → `model_edit` → explain
    - every change gets a plan
    - never say the model is saved
    - the price formula `cost ÷ (1 − margin/100)`
    - the items grid's fixed columns
    - `model_versions`' areas as the builder's tabs
    - empty changes against the newest = already the model
    - restore never over unsaved edits
    - never visuals, portal publishing, saving or deleting
- Description: `Building or changing a configuration model in the model builder, the masterdata it uses, and reading or restoring a model's versions.`

- [ ] **Step 1: Write tests:**

  ```ts
  test("every builder route is the model page, and its note says what is open", () => {
    for (const r of ["/$slug/models/$id/", "/$slug/models/$id/parameter", "/$slug/models/$id/versions", "/$slug/models/new/", "/$slug/models/new/table"])
      expect(pageFor(r).kind).toBe("model");
    expect(pageFor("/$slug/models/").kind).toBe("general");
    const note = pageFor("/$slug/models/$id/").section({ dirty: false, model: { id: "m1", name: "Cable", dirty: true } });
    expect(note).toContain('"Cable" (id m1)');
    expect(note).toContain("unsaved edits");
    expect(note).toContain("model_get");
  });

  test("the model skill is in the catalog", () => {
    expect(SKILL_LIST.map((s) => s.name)).toContain("model");
  });
  ```

  (Export `SKILL_LIST` from `skills.ts` if it isn't exported.)
- [ ] **Step 2: Run** `bun test apps/server/test/assistant-tools.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test apps/server/test/assistant-*.test.ts` and tsc for the server. Expected: PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(assistant): the model skill, the builder's page note and the prompt's routing"`

---

### Task 9: The panel and the builder

**Files:**
- Create: `apps/app/src/assistant/modelBridge.ts`
- Modify: `apps/app/src/assistant/shell.ts` (`ModelDraftHandle`; shell fields)
- Modify: `apps/app/src/assistant/AssistantProvider.tsx` (handle ref, queue ref)
- Modify: `apps/app/src/components/model-builder/draftScope.tsx` (`Loaded` registers its handle)
- Modify: `apps/app/src/assistant/ChatView.tsx`:
  - `body()` adds `model`
  - `onTool` passes `(name, input, output)`
  - `send` calls `shell.clearModelQueue()`
- Modify: `apps/app/src/assistant/AssistantPanel.tsx` (`onTool` dispatches model actions)
- Test: `apps/app/src/assistant/modelBridge.test.ts`

**Interfaces:**
- Consumes: `Scope.restore(version)`, `RESTORE_REFUSAL`, `RestoreBlock` (Task 3); the tool answers of Task 6; `applyModelPatch`, `ModelPatch`.
- Produces in `shell.ts`:

  ```ts
  export type ModelDraftHandle = {
    /** null on /models/new */
    id: string | null;
    definition(): ModelDef;
    dirty(): boolean;
    apply(patch: ModelPatch): void;
    restore(version: number): Promise<RestoreBlock | null>;
  };
  // AssistantShell gains:
  modelDraft(): ModelDraftHandle | null;
  setModelDraft(h: ModelDraftHandle | null): void;
  /** `act` on the builder of `target` ("new" = /models/new) now, or once it registers */
  onModel(target: string, act: (h: ModelDraftHandle) => void): void;
  clearModelQueue(): void;
  ```
- Produces in `modelBridge.ts`:
  - `targetOf(h: { id: string | null }): string` (`h.id ?? "new"`)
  - `type ModelAction = { target: string; run: "apply"; patch: ModelPatch } | { target: string; run: "restore"; version: number }`
  - `modelAction(name: string, input: unknown, output: unknown): ModelAction | null`:
    - `model_edit` with `output.applied === true` → `apply` with `input.patch` and `output.modelId`
    - `model_restore` with `output.restore` → `restore`
    - anything else → null
  - `takeQueued<T extends { target: string }>(queue: T[], target: string): [mine: T[], rest: T[]]` (order kept)
- The provider keeps the handle and the queue in refs (no re-render per keystroke).
  - `setModelDraft(h)` runs and removes `h`'s queued actions.
  - `onModel` runs at once when the registered handle's target matches, else queues.
- `Loaded` registers `{ id: id ?? null, definition: () => defOf(latest.current.record.formData), dirty: () => latest.current.record.dirty, apply: (p) => latest.current.editModel((d) => applyModelPatch(d, p)), restore: (v) => latest.current.restore(v) }`. It reads through a ref to the latest scope, in an effect on `[id]` that unregisters on cleanup. `Loaded` renders only after masterdata loads, so a queued patch is checked against it.
- `ChatView.body()` adds `model: { id, definition, dirty }` from `shell.modelDraft()` when there is one.
- `ChatView`'s live-result effect (the `toolsSeen` set: history is never replayed) calls `onTool(d.name, p.input, p.output ?? parse(results.get(p.id)?.content))`.
- `AssistantPanel.onTool` keeps `report_set` and adds:

  ```ts
  const a = modelAction(name, input, output);
  if (!a) return;
  const act = a.run === "apply"
    ? (h: ModelDraftHandle) => h.apply(a.patch)
    : (h: ModelDraftHandle) => void h.restore(a.version).then((b) => { if (b) toast(t(RESTORE_REFUSAL[b])); });
  shell.onModel(a.target, act);
  const h = shell.modelDraft();
  if (!h || targetOf(h) !== a.target)
    void navigate(a.target === "new" ? { to: "/$slug/models/new" } : { to: "/$slug/models/$id", params: { id: a.target } });
  ```

- [ ] **Step 1: Write `modelBridge.test.ts`:**

  ```ts
  test("an applied model_edit is a patch for its model; a refused one is nothing", () => {
    const patch = { name: "X" };
    expect(modelAction("model_edit", { patch }, { applied: true, modelId: "m1", open: [] })).toEqual({ target: "m1", run: "apply", patch });
    expect(modelAction("model_edit", { patch }, { error: "Not applied" })).toBeNull();
    expect(modelAction("model_restore", {}, { restore: { modelId: "m1", version: 3 }, issues: [] })).toEqual({ target: "m1", run: "restore", version: 3 });
    expect(modelAction("model_get", {}, {})).toBeNull();
  });

  test("the queue hands a builder only its own actions, in order", () => {
    const q = [{ target: "a", n: 1 }, { target: "b", n: 2 }, { target: "a", n: 3 }];
    expect(takeQueued(q, "a")).toEqual([[{ target: "a", n: 1 }, { target: "a", n: 3 }], [{ target: "b", n: 2 }]]);
    expect(targetOf({ id: null })).toBe("new");
  });

  test("a patch over the admin's newer edit keeps it", () => {
    const base = starterModel("M");
    const admin = { ...base, parameters: [{ key: "mine", label: "Mine", type: "number" as const, ui: "input" as const }] };
    const out = applyModelPatch(admin, { parameters: { upsert: [{ key: "theirs", label: "Theirs", type: "number", ui: "input" }] } });
    expect(out.parameters.map((p) => p.key).sort()).toEqual(["mine", "theirs"]);
  });
  ```
- [ ] **Step 2: Run** `bun test apps/app/src/assistant/modelBridge.test.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement** the bridge, shell, provider, scope registration, ChatView and panel changes.
- [ ] **Step 4: Run** `bun test apps/app/src/assistant` and tsc for the app, then `bun --cwd apps/app build`. Expected: PASS.
- [ ] **Step 5: Check in the running app** (`bun run dev`, an admin of a dev tenant with a price list, `ANTHROPIC_API_KEY` set).
  - **New model from home:** ask for a small model. Expected: a plan, then "Build it like this?". On Yes, the builder opens on `/models/new` filled in, unsaved.
  - **Edit a saved model:** open it, ask for a change, approve. Expected: the change appears and Save is enabled.
  - **Restore a version:** ask to restore an older version and approve. Expected: it loads, and after Save the Versions list says "Restored from vN".
  - **Reopen the chat:** Expected: nothing re-applies.
- [ ] **Step 6: Commit**: `git commit -m "feat(assistant): the panel applies the chat's model patches and restores to the builder"`

---

### Task 10: The masterdata card and step labels

**Files:**
- Create: `apps/app/src/assistant/cards/MasterdataCard.tsx`
- Modify: `apps/app/src/assistant/cards/registry.tsx` (`CARDS` += `masterdata_propose`; a `case` renders `MasterdataCard`)
- Modify: `apps/app/src/assistant/steps.ts` (`DECISION` += `"masterdata_propose"`)
- Modify: `apps/app/src/i18n/parts/assistant.{en,es,eu}.properties`
- Test: `apps/app/src/assistant/steps.test.ts`

**Interfaces:**
- Consumes: `storeMasterdata`, `masterdataChanged` (Task 4); `output.proposal` (Task 7); `CardCtx` (`send`, `busy`, `answer`, `errorText`).
- `MasterdataCard({ out, ctx }: { out: { proposal: { op: "create" | "update"; before?: Row; after: MasterdataSave } }; ctx: CardCtx })`. It lays out like `B1WriteCard` (`ObjectCard`):
  - **Table:** columns and rows (the first 20).
  - **Query:** target, entity set, filter, columns.
  - **Update:** before → after, plus `ASSISTANT_MD_RENAME` when the name changes.
  - **Create** (`ASSISTANT_MD_CREATE`):
    1. `storeMasterdata({ queryPage: (i) => client.masterdata.queryPage(i), save: (i) => client.masterdata.save(i) }, { ...after, ...(op === "update" ? { id: before.id } : {}) })`
    2. `masterdataChanged(qc)`
    3. for a query, `void client.masterdata.sync({ id })`
    4. `ctx.send(t("ASSISTANT_MD_STORED", name))`

    A refusal shows in a Negative strip and is sent as `ctx.send(t("ASSISTANT_MD_REFUSED", name, ctx.errorText(e)))`.
  - **Discard** (`ASSISTANT_MD_DISCARD`): `ctx.send(t("ASSISTANT_MD_DISCARDED", name))`.
  - Actions show only while `ctx.answer === undefined`.
- i18n keys (en; es and eu translated alike):
  - Tool steps: `ASSISTANT_TOOL_<name>` and `ASSISTANT_TOOL_<name>_RUNNING` for the nine tools ("Read the model" / "Reading the model…", "Changed the model" / "Changing the model…", "Read versions" / "Reading versions…", "Restored a version" / "Restoring a version…", "Read masterdata" / "Reading masterdata…", "Read entity sets" / "Reading entity sets…", "Read fields" / "Reading fields…", "Tested a query" / "Testing a query…", "Proposed masterdata" / "Preparing masterdata…")
  - `ASSISTANT_MD_PROPOSAL=Masterdata to store`
  - `ASSISTANT_MD_CREATE=Create`
  - `ASSISTANT_MD_DISCARD=Discard`
  - `ASSISTANT_MD_RENAME=Renaming carries the new name into every model that uses it.`
  - `ASSISTANT_MD_STORED=Stored masterdata "{0}"`
  - `ASSISTANT_MD_REFUSED=Masterdata "{0}" was not stored: {1}`
  - `ASSISTANT_MD_DISCARDED=Discarded masterdata "{0}"`

- [ ] **Step 1: Write the test** in `steps.test.ts`: `blocks([{ type: "tool-call", name: "masterdata_propose", id: "1", input: {}, state: "input-complete" } as never])` yields one `{ kind: "card" }` block, and `DECISION.has("masterdata_propose")`.
- [ ] **Step 2: Run** `bun test apps/app/src/assistant/steps.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the card, registry entry, `DECISION` and i18n keys.
- [ ] **Step 4: Run** `bun test apps/app/src/assistant` and tsc for the app. Expected: PASS.
- [ ] **Step 5: Check in the running app:** in the builder, ask for a model whose options come from a new maintained table. Expected:
  - the plan names the table, then a masterdata card
  - Create stores it (Masterdata list shows it), the chat goes on, and the builder's check knows the table
  - Discard sends "Discarded masterdata …"
- [ ] **Step 6: Commit**: `git commit -m "feat(assistant): the masterdata card — the admin's Create runs the editor's save"`
