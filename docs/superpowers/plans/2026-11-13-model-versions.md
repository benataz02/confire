# Model Versions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every write of a configurator model leaves a numbered full-snapshot version; admins read a field-level diff in the builder's own words and restore any version through the builder's normal Save.

**Architecture:** One table `config_model_version` written by one server helper inside each model writer's existing transaction (create, save, duplicate, masterdata rename). Two read procedures serve the list and one snapshot. A pure client function `modelChanges` diffs two snapshots generically over the JSON (keyed lists by `key`, other object lists aligned with `diffArrays`), labelled from the builder's own declarations. A Versions route inside the model's `$id` layout shows it and restores by writing the snapshot into the live builder record.

**Tech Stack:** Bun, Drizzle (Postgres 17), oRPC v2 beta, React 19 + UI5 Web Components React, TanStack Router/Query, `diff@^9.0.0`.

**Spec:** `docs/superpowers/specs/2026-11-13-model-versions-design.md`

## Global Constraints

- Work on a branch off `main` named `model-versions` — never on `site-redesign`.
- Bun only (no npm). Imports carry explicit `.ts` extensions; `import type` for types (`verbatimModuleSyntax`).
- A schema change ships as a migration: `bun run db:push` for dev, then `bun run db:generate`, commit the SQL.
- Integration tests need Postgres up (the user starts it: `docker compose up -d db`) and run **from the repo root** (`bun test apps/server/...`) so the root `bunfig.toml` preload drops mail/AI/Cloudflare keys.
- Typecheck is per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for every project touched; `bun --cwd apps/app build` regenerates the route tree.
- UI texts: `apps/app/src/i18n/parts/model.{en,es,eu}.properties`; server texts: `apps/server/src/i18n/{en,es,eu}.ts`.
- Colours only as Horizon variables (`var(--sap…)`); no raw colours.
- The feature is called **Versions** (the model already has a "History" tab).
- `// ponytail:` comments where the spec names a ceiling: versions kept forever (table), no paging (`models.versions`), no rename replay on restore (scope).
- Comments explain why, not what.

## Review Focus

1. **Two admins saving the same model at once** → two versions with consecutive, distinct numbers (the row lock serialises them). Test in Task 1.
2. **Restoring a version that no longer passes `checkModel`** (masterdata deleted since) → the save is refused and no version is written. Test in Task 2.
3. **A model with no versions** (inserted directly — seeds, tests, anything before the backfill) → `models.versions` answers `[]`, and its next save is version 1. Test in Task 2.
4. **jsonb key reordering, `""` vs absent vs `null`** → no change rows. Test in Task 3.
5. **An inserted BOM line or a reordered parameter list** → one `added` / one `moved` row, not a cascade of changes. Test in Task 3.

---

### Task 1: Versions table and writer, wired into create / save / duplicate

**Files:**
- Modify: `packages/db/src/schema/configurator.ts` (beside `configModel`)
- Create: `packages/db/drizzle/0027_*.sql` (generated) + backfill appended
- Create: `apps/server/src/model-versions.ts`
- Modify: `apps/server/src/orpc/routers/models.ts` (`create`, `save`, `duplicate`)
- Test: `apps/server/test/models.test.ts`

**Interfaces:**
- Produces (`@confire/db`):
  ```ts
  export type ModelVersionKind = "baseline" | "create" | "save" | "copy" | "rename";
  export type ModelVersionDetail = {
    restoredFrom?: number;                                        // save
    fromModelId?: string; fromName?: string; fromVersion?: number; // copy
    from?: string; to?: string;                                   // rename
  };
  export const configModelVersion // columns per spec: id, tenantId, modelId (→ configModel.id, onDelete cascade),
    // version int, kind, detail jsonb, changed text[], definition jsonb ModelDef, portal bool,
    // portalPricing text PortalPricing, savedBy text, savedAt timestamptz default clock_timestamp()
    // uniqueIndex("config_model_version_model_version_uq").on(modelId, version)
  ```
- Produces (`apps/server/src/model-versions.ts`):
  ```ts
  export async function addModelVersion(tx: Tx, v: {
    tenantId: string; modelId: string; kind: ModelVersionKind; detail?: ModelVersionDetail;
    changed?: string[]; definition: ModelDef; portal: boolean; portalPricing: PortalPricing;
    savedBy: string | null;
  }): Promise<number>  // the version number written
  ```
  `Tx` is `import type { Tx } from "./sap-cache.ts"`. Number = `coalesce(max(version), 0) + 1` for the model, read in `tx`; the caller holds the model row's lock (or just inserted it).

- [ ] **Step 1: Branch**

Run: `git switch -c model-versions main` (untracked spec/plan files come along). Expected: `Switched to a new branch 'model-versions'`.

- [ ] **Step 2: Write the failing tests** in `models.test.ts`, inside the existing integration `describe`, with a helper:

```ts
const versionsOf = (modelId: string) =>
  db.select().from(configModelVersion).where(eq(configModelVersion.modelId, modelId)).orderBy(configModelVersion.version);

test("create writes version 1; a save writes the merged snapshot and the parts it changed", async () => {
  // create VALID, then save diffModel(VALID, relabel(VALID, "material", "Mat"))
  const v = await versionsOf(created.id);
  expect(v.map((x) => [x.version, x.kind])).toEqual([[1, "create"], [2, "save"]]);
  expect(v[0]!.changed).toBeNull();
  expect(v[1]!.changed).toEqual(["parameters"]);
  expect(v[1]!.definition.parameters[0]!.label).toBe("Mat");
  expect(v[1]!.savedBy).toBe(admin.userId);
});

test("a save that changes nothing writes no version; a portal-only save writes one", async () => {
  // save { patch: {} } → still 1 version; save { patch: {}, portal: true } → version 2
  expect(v[1]!.changed).toEqual(["portal"]);
  expect(v[1]!.portal).toBe(true);
  expect(v[1]!.definition).toEqual(v[0]!.definition);
});

test("two concurrent saves get consecutive version numbers", async () => {
  // Promise.all of two saves relabelling different parameters
  expect((await versionsOf(created.id)).map((x) => x.version)).toEqual([1, 2, 3]);
});

test("a duplicate's first version is a copy naming its source", async () => {
  // create, save once (source at v2), duplicate
  const [c] = await versionsOf(copy.id);
  expect(c).toMatchObject({ version: 1, kind: "copy", detail: { fromModelId: created.id, fromName: VALID.name, fromVersion: 2 } });
  expect(c!.definition.name).toBe(copy.name);
});
```

`changed` on a save = `Object.keys(patch)` followed by `"portal"` / `"portalPricing"` when sent **and** different from the stored value; null when empty is impossible (no version is written then).

- [ ] **Step 3: Run to verify they fail**

Run: `bun test apps/server/test/models.test.ts`. Expected: FAIL — `configModelVersion` is not exported.

- [ ] **Step 4: Add the table and types** to `configurator.ts`, with `// ponytail: every version kept whole, forever; prune or compress when a model's history measurably hurts storage or backups.`

- [ ] **Step 5: Migration**

Run: `bun run db:push`, then `bun run db:generate`. Append to the generated `0027_*.sql`, after a `--> statement-breakpoint` line, the backfill (comment it like `0016_seed_views.sql`):

```sql
-- Every model saved before versions were kept gets a baseline version 1: what it is now.
INSERT INTO "config_model_version" ("tenant_id", "model_id", "version", "kind", "definition", "portal", "portal_pricing", "saved_at")
SELECT "tenant_id", "id", 1, 'baseline', "definition", "portal", "portal_pricing", "updated_at" FROM "config_model";
```

- [ ] **Step 6: Implement `addModelVersion`** and call it:
  - `create`: wrap the insert in `db.transaction`; `kind: "create"`, the inserted row's values, `savedBy: context.userId`.
  - `save`: also select `portal`, `portalPricing` under the lock; write a version only on the path that updates; snapshot = the updated row (`returning` definition, portal, portalPricing); `kind: "save"`.
  - `duplicate`: wrap in `db.transaction`, lock the source row (`for("update")`), read its latest version number (`max(version)`, null → omit `fromVersion`); `kind: "copy"`, `detail { fromModelId, fromName, fromVersion }`.

- [ ] **Step 7: Run tests to verify they pass**

Run: `bun test apps/server/test/models.test.ts`. Expected: all PASS, including the pre-existing ones.

- [ ] **Step 8: Typecheck**

Run: `bunx tsc -p packages/db/tsconfig.json --noEmit && bunx tsc -p apps/server/tsconfig.json --noEmit`. Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add packages/db/src/schema/configurator.ts packages/db/drizzle apps/server/src/model-versions.ts apps/server/src/orpc/routers/models.ts apps/server/test/models.test.ts docs/superpowers/specs/2026-11-13-model-versions-design.md docs/superpowers/plans/2026-11-13-model-versions.md
git commit -m "feat(models): a version per model write, full snapshot, backfilled baseline"
```

---

### Task 2: Restore label, rename versions, read procedures

**Files:**
- Modify: `apps/server/src/orpc/routers/models.ts` (`save` input, new `versions`, `version`)
- Modify: `apps/server/src/orpc/routers/masterdata.ts` (rename loop)
- Modify: `apps/server/src/i18n/{en,es,eu}.ts` (`MODEL_VERSION_UNKNOWN`)
- Test: `apps/server/test/models.test.ts`, `apps/server/test/masterdata.test.ts`

**Interfaces:**
- Consumes: `addModelVersion`, `configModelVersion` (Task 1).
- Produces (oRPC, `adminProcedure`, fenced by `context.tenantId`):
  ```ts
  models.save input += { restoredFrom?: number }   // z.number().int().positive().optional()
  models.versions({ id: uuid }) → Array<{
    version: number; kind: ModelVersionKind; detail: ModelVersionDetail | null;
    changed: string[] | null; savedAt: Date; savedByName: string | null;
  }>  // newest first
  models.version({ id: uuid, version: number }) → { version: number; definition: ModelDef; portal: boolean; portalPricing: PortalPricing }
  ```

- [ ] **Step 1: Write the failing tests**

```ts
test("a save carrying restoredFrom records it; an unknown version is refused and nothing is stored", async () => {
  // create (v1), save a relabel (v2), save diffModel(relabelled, VALID) with restoredFrom: 1 (v3)
  expect((await versionsOf(id))[2]!.detail).toEqual({ restoredFrom: 1 });
  await expect(call(router.models.save, { id, patch: { name: "X" }, restoredFrom: 99 }, ctx)).rejects.toThrow("No such version");
  expect(await versionsOf(id)).toHaveLength(3);
});

test("a restore the gate now refuses writes no version", async () => {
  // save with restoredFrom: 1 and a patch whose merge fails checkModel (visibleWhen: "nope")
  // → rejects "Model has errors"; versions unchanged
});

test("versions lists newest first with the saver's name; version returns one snapshot; other tenants see nothing", async () => {
  const list = await call(router.models.versions, { id }, ctx);
  expect(list.map((x) => x.version)).toEqual([2, 1]);
  expect(list[0]!.savedByName).toBe(admin.email);           // makeUser names the user by its email
  const one = await call(router.models.version, { id, version: 1 }, ctx);
  expect(one.definition).toEqual(VALID);
  await expect(call(router.models.versions, { id }, otherCtx)).rejects.toThrow();   // NOT_FOUND
  await expect(call(router.models.version, { id, version: 9 }, ctx)).rejects.toThrow();
});

test("a model inserted without versions lists none, and its next save is version 1", async () => {
  // db.insert(configModel) directly; versions → []; a save → versionsOf = [1 "save"]
});
```

In `masterdata.test.ts`, extend "a rename is carried into the models naming the table…":

```ts
const [rv] = await db.select().from(configModelVersion).where(eq(configModelVersion.modelId, m!.id));
expect(rv).toMatchObject({ version: 1, kind: "rename", detail: { from: "materials", to: "metals" }, savedBy: admin.userId });
expect(rv!.definition).toEqual(usingTable("metals"));
```

- [ ] **Step 2: Run to verify they fail**

Run: `bun test apps/server/test/models.test.ts apps/server/test/masterdata.test.ts`. Expected: FAIL — `restoredFrom` stripped/unknown procedures.

- [ ] **Step 3: Implement**
  - `save`: when `restoredFrom` is set, check inside the transaction that `(modelId, restoredFrom)` exists, else `BAD_REQUEST` with `t("MODEL_VERSION_UNKNOWN", n)` = en `"No such version: {0}"` (es `"No existe la versión {0}"`, eu `"Ez dago {0}. bertsiorik"`); pass `detail: { restoredFrom }` to the version.
  - `versions`: first check that the model belongs to the tenant (`NOT_FOUND` otherwise), then select the versions left-joined to `user` (`savedByName: user.name`), `orderBy(desc(version))`. `// ponytail: no paging; add it when a model passes a few hundred versions.`
  - `version`: one row fenced by `tenantId` + `modelId` + `version`, `NOT_FOUND` otherwise.
  - `masterdata.save` rename loop: after each model's update (`returning` definition, portal, portalPricing), `addModelVersion(tx, { kind: "rename", detail: { from: old.name, to: input.name }, savedBy: context.userId, … })`. The loop already holds `for("update")` on the models.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/server/test/models.test.ts apps/server/test/masterdata.test.ts`. Expected: PASS.

- [ ] **Step 5: Typecheck**

Run: `bunx tsc -p apps/server/tsconfig.json --noEmit`. Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src apps/server/test
git commit -m "feat(models): versions and version reads, restoredFrom on save, rename versions"
```

---

### Task 3: `modelChanges` — the diff in the builder's words

**Files:**
- Modify: `packages/config-engine/src/model-patch.ts`, `packages/config-engine/src/index.ts` (export `canonicalJson`)
- Modify: `apps/app/package.json` (`"diff": "^9.0.0"`), then `bun install`
- Create: `apps/app/src/components/model-builder/versionDiff.ts`
- Test: `apps/app/src/components/model-builder/versionDiff.test.ts`

**Interfaces:**
- Consumes: `ModelRow` (`features/model/record.ts`), `MODEL_SECTIONS`/`modelSections` (`features/model/model.ts`), `paramSections` (`features/model/parameter.ts`), `tableSections` (`features/model/table.ts`), `asCode` (`./lines.ts`), `canonicalJson` (`@confire/config-engine`), `diffArrays` (`diff`).
- Produces:
  ```ts
  export type Change = {
    area: string;    // the tab's label (Labels.areas), or the raw top-level key
    item?: string;   // nested items joined " › ", e.g. "Main › Size", "Width (width)", "#4 · FRAME-01"
    field: string;   // Labels.fields[path] ?? path
    path: string;    // normalised: indices/keys as [], e.g. "parameters[].defaultExpr", "pricing.margin"
    kind: "added" | "removed" | "changed" | "moved";
    before?: string;
    after?: string;
  };
  export type Labels = { areas: Record<string, string>; fields: Record<string, string>; yes: string; no: string };
  export const AREA_OF: Record<string, keyof typeof MODEL_SECTIONS>;  // top-level key → tab id (rules below)
  export function diffLabels(t: Translate): Labels;
  export function modelChanges(before: ModelRow, after: ModelRow, labels: Labels): Change[];
  ```

**Rules** (the spec's, pinned):
- Diff `{ ...definition, portal, portalPricing }` of each side.
- Area by top-level key: `name, description, instructions, batchDefaults, pricing, portal, portalPricing` → `settings`; `parameters, computed, structure, tables, visuals` → `params`; `constraints` → `rules`; `bom, routing` → `outputs`; `history` → `history`; `Labels.areas[id]` is that tab's label from `modelSections(t)`.
- An array whose items are all objects with a string `key` (either side; empty counts) is matched by key; a same-set reorder adds one `moved` row at the list's path with keys joined `", "` before/after.
- Another array of objects is aligned with `diffArrays(a, b, { comparator: (x, y) => canonicalJson(x) === canonicalJson(y) })`; a removed run directly followed by an added run pairs index by index into recursions; leftovers recurse against `undefined`.
- Any other array, and any scalar, is a leaf. Leaves compare by `canonicalJson` after treating `""`, `null` and absent as empty; empty on both sides is no change.
- A leaf's `kind` is `added`/`removed` when its whole item (or top-level part) is new/gone, else `changed`.
- Format: strings as-is, numbers via `String`, booleans `t("MODEL_YES")`/`t("MODEL_NO")` (`MODEL_YES` exists; add `MODEL_NO` beside it in `model.{en,es,eu}`: `No` / `No` / `Ez`) — `diffLabels` carries them as `Labels.yes`/`Labels.no`, arrays of scalars joined `", "`, anything else compact `canonicalJson`; empty → `undefined`.
- Item name: keyed → `label ?? title` then ` (key)`, or the bare key; keyless → `#n` (1-based on the side it exists, the after side when both), plus ` · ${asCode(itemCode) ?? itemCode}` when it has `itemCode`.
- `diffLabels`: walk `modelSections(t)` (fields → their key; grid columns → `<table.key>[].<column.key>`), `paramSections(t)` → `parameters[].<key>`, `tableSections(t, "calc")` and `tableSections(t, "items")` → `tables[].<key>`, plus `bom[].itemCode` `MODEL_ITEM`, `bom[].condition` `MODEL_CONDITION`, `bom[].qty` `MODEL_QTY_PER`, `routing[].resource` `MODEL_RESOURCE`, `routing[].runMinPerUnit` `MODEL_RUN`, `routing[].ratePerHour` `MODEL_RATE`.

- [ ] **Step 1: Write the failing tests** (`bun:test`; identity `t = (k: string) => k`, `L = diffLabels(t)`; fixture `a: ModelRow` = `starterModel("M", t)` plus a parameter `{ key: "width", label: "Width", type: "number", ui: "input", defaultExpr: "100" }` placed in its first group, a second parameter `height`, and two BOM lines `{ itemCode: '"A-01"', qty: "1" }`, `{ itemCode: '"B-01"', qty: "1" }`; `portal: false`, `portalPricing: "request"`):

```ts
test("a changed parameter field is one row with the builder's label", () => {
  // after: parameter "width" defaultExpr "100" → "120"
  expect(modelChanges(a, b, L)).toEqual([{ area: "MODEL_SECTION_PARAMS", item: "Width (width)", field: "MODEL_DEFAULT",
    path: "parameters[].defaultExpr", kind: "changed", before: "100", after: "120" }]);
});
test("reordering parameters is one moved row", () => { /* swap two; expect one { kind: "moved", path: "parameters[]" } */ });
test("an inserted BOM line is added rows for that line only", () => {
  // bom [A, B] → [A, { itemCode: '"NEW-01"', qty: "1" }, B]; every row has item "#2 · NEW-01" and kind "added"
});
test("an edited BOM line is field rows, not a remove and an add", () => { /* qty "1" → "2": one changed row, path "bom[].qty" */ });
test("jsonb key order, '' vs absent vs null are no change", () => {
  // after = same model with keys re-ordered and description: "" where before had none
  expect(modelChanges(a, b, L)).toEqual([]);
});
test("a field without a label shows its raw path", () => { /* a visuals[].inputs change → field "visuals[].inputs.x" */ });
test("portal columns are diffed under Settings", () => {
  expect(modelChanges(a, { ...a, portal: true }, L)).toEqual([expect.objectContaining({ path: "portal", before: "MODEL_NO", after: "MODEL_YES" })]);
});
test("a removed parameter is removed rows for each of its fields", () => { /* every row kind "removed", item "Width (width)" */ });
```

- [ ] **Step 2: Run to verify they fail**

Run: `bun test apps/app/src/components/model-builder/versionDiff.test.ts`. Expected: FAIL — module not found.

- [ ] **Step 3: Export `canonicalJson`** from `model-patch.ts` and `index.ts`; add `diff` to `apps/app/package.json` dependencies; run `bun install`.

- [ ] **Step 4: Implement `versionDiff.ts`** per the rules above (one recursive walk carrying path, item names and the item's added/removed state).

- [ ] **Step 5: Run tests to verify they pass**

Run: `bun test apps/app/src/components/model-builder/versionDiff.test.ts && bun test packages/config-engine`. Expected: PASS.

- [ ] **Step 6: Typecheck**

Run: `bunx tsc -p packages/config-engine/tsconfig.json --noEmit && bunx tsc -p apps/app/tsconfig.json --noEmit`. Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add packages/config-engine/src apps/app/package.json bun.lock apps/app/src/components/model-builder/versionDiff.ts apps/app/src/components/model-builder/versionDiff.test.ts apps/app/src/i18n/parts
git commit -m "feat(model-builder): modelChanges, a field-level diff of two model versions"
```

---

### Task 4: Versions page and restore into the builder

**Files:**
- Create: `apps/app/src/routes/$slug/models/$id.versions.tsx`
- Create: `apps/app/src/components/model-builder/VersionsPage.tsx`
- Modify: `apps/app/src/components/model-builder/draftScope.tsx` (`restore`, `restoredFrom` on save, invalidate versions)
- Modify: `apps/app/src/components/model-builder/ModelBuilderPage.tsx` (Versions action)
- Modify: `apps/app/src/i18n/parts/model.{en,es,eu}.properties`
- Modify: `CLAUDE.md` (one sentence in the List Report / Object Page section, where the model record is described)

**Interfaces:**
- Consumes: `models.versions`, `models.version`, `models.save`'s `restoredFrom` (Task 2); `modelChanges`, `diffLabels`, `Change` (Task 3); `diffWords` (`diff`); `PageBreadcrumbs` (`@confire/ui/PageBreadcrumbs.tsx`).
- Produces: `Scope.restore(version: number, definition: ModelDef): void` on `useModelDraft()`; route `/$slug/models/$id/versions` with search `{ v?: number; vs?: "previous" | "current" }`.

- [ ] **Step 1: Scope.** In `Loaded`: a `restoredFrom = useRef<number | undefined>(undefined)`; `restore(n, def)` = `record.update(withDef(() => def))` (portal columns untouched) then `restoredFrom.current = n`. `onSave`'s `models.save` call adds `restoredFrom` when set; after success clear it and `qc.invalidateQueries({ queryKey: orpc.models.versions.key() })` (also after `create`). `// ponytail:` on `restore`: a version from before a masterdata rename names the old table; checkModel flags it and the admin repicks — replay the `rename` versions' `{ from, to }` if this comes up.

- [ ] **Step 2: Route.** `$id.versions.tsx`: `createFileRoute("/$slug/models/$id/versions")`, `validateSearch` coercing `v` to a positive integer and `vs` to `"previous" | "current"` (default `"previous"`), component renders `<VersionsPage search={…} />`. It sits inside the `$id` layout, so `sameModelPath` already treats it as the same model (no change needed — verify by reading `paramRoute.ts`).

- [ ] **Step 3: Page.** `VersionsPage` — a `DynamicPage` (as `ProjectOverview.tsx`), title "Versions", `PageBreadcrumbs` items `[{ text: t("NAV_MODELS"), to: "/models" }, { text: <model name>, to: "/models/<id>" }]`, current `t("MODEL_VERSIONS")`:
  - left: `models.versions` as a UI5 `List` (selected = `v`, default the newest); each line `t("MODEL_VERSION_N", n)`, `savedAt` formatted, `savedByName ?? "—"`, and the summary: `baseline` → `MODEL_VERSION_BASELINE`; `create` → `MODEL_VERSION_CREATED`; `copy` → `MODEL_VERSION_COPIED(fromName, fromVersion)`; `rename` → `MODEL_VERSION_RENAMED(from, to)`; `save` with `restoredFrom` → `MODEL_VERSION_RESTORED(n)`; other `save` → `changed` mapped through `AREA_OF` to `diffLabels(t).areas` (deduped), joined ", ". Empty list → `MODEL_VERSION_NONE`.
  - right: a `SegmentedButton` `previous | current` writing `vs`; snapshots via `models.version` (selected, the next older entry in the list, or the newest); `modelChanges(older, newer, diffLabels(t))` for `previous`, `modelChanges(selected, newest, …)` for `current`. Oldest version + `previous` → `MODEL_VERSION_FIRST`; no rows → `MODEL_VERSION_SAME`. Rows grouped by `area`, columns `MODEL_VERSION_ITEM`/`FIELD`/`BEFORE`/`AFTER`; `added`/`removed` rows show `MODEL_VERSION_ADDED`/`REMOVED` in the field cell's suffix; when both sides are text, render `diffWords(before, after)` with removed words struck in `var(--sapNegativeTextColor)` and added in `var(--sapPositiveTextColor)`.
  - Restore button on any version but the newest: `disabled={record.dirty}` with tooltip `MODEL_VERSION_RESTORE_DIRTY`; on press → `restore(v, snapshot.definition)`, navigate to `/$slug/models/$id`, `toast(t("MODEL_VERSION_LOADED", v))`.

- [ ] **Step 4: Action.** `ModelBuilderPage` `actions` (saved model only), before Duplicate: `<Button icon="history" design="Transparent" tooltip={t("MODEL_VERSIONS_TIP")} onClick={() => navigate({ to: "/$slug/models/$id/versions", params: { id } })}>{t("MODEL_VERSIONS")}</Button>`.

- [ ] **Step 5: Texts** (en; es and eu translated alongside):

```properties
MODEL_VERSIONS=Versions
MODEL_VERSIONS_TIP=Every save of this model, what it changed, and a way back
MODEL_VERSION_N=Version {0}
MODEL_VERSION_NONE=No versions yet
MODEL_VERSION_BASELINE=Before versions were kept
MODEL_VERSION_CREATED=Created
MODEL_VERSION_COPIED=Copied from {0} v{1}
MODEL_VERSION_RENAMED=Table renamed {0} → {1}
MODEL_VERSION_RESTORED=Restored from v{0}
MODEL_VERSION_THIS=Changes in this version
MODEL_VERSION_VS_CURRENT=Compared with current
MODEL_VERSION_FIRST=Nothing came before the first version. Compare it with the current model instead.
MODEL_VERSION_SAME=No differences
MODEL_VERSION_ITEM=Item
MODEL_VERSION_FIELD=Field
MODEL_VERSION_BEFORE=Before
MODEL_VERSION_AFTER=After
MODEL_VERSION_ADDED=added
MODEL_VERSION_REMOVED=removed
MODEL_VERSION_MOVED=order
MODEL_VERSION_RESTORE=Restore
MODEL_VERSION_RESTORE_DIRTY=Save or discard your edits first
MODEL_VERSION_LOADED=Version {0} loaded. Review it and Save to restore it.
```

- [ ] **Step 6: CLAUDE.md** — after the sentence on the model record's Save (List Report / Object Page section): "Each model write (create, save, duplicate, a masterdata rename) is a numbered full snapshot in `config_model_version`, written by `model-versions.ts` in the write's transaction; the builder's Versions page diffs two (`versionDiff.ts`) and restores one by loading it into the record, so a restore is an ordinary Save (`restoredFrom`)."

- [ ] **Step 7: Build and typecheck**

Run: `bun --cwd apps/app build && bunx tsc -p apps/app/tsconfig.json --noEmit`. Expected: build succeeds, no type errors.

- [ ] **Step 8: See it work** (Postgres up, `bun run dev`; headless probe per the project's playwright-core setup): sign in as a test-tenant admin, create a model, save three edits (a parameter default, a BOM line, the margin), open Versions: four entries; v3 "Changes in this version" shows exactly its edit; v2 "Compared with current" shows v3's and v4's edits reversed; Restore v2 → builder dirty with v2's definition and the toast; Save → Versions shows v5 "Restored from v2"; while dirty, Restore is disabled. Screenshot the Versions page in light and dark.

- [ ] **Step 9: Commit**

```bash
git add apps/app/src CLAUDE.md
git commit -m "feat(model-builder): Versions page — diff any version, restore through Save"
```
