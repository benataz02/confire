# Model versions: a change log with a diff viewer and restore

## Why

Every change to a configurator model must leave a record, for two reasons the admin named:

- **Audit** — who changed what in a model, when, field by field.
- **Restore** — put a model back to any earlier version ("the one from 4 saves ago"), e.g. after a
  bad edit that went unnoticed for a few saves.

## Goals

- Every write of a model's definition or portal columns is one numbered **version**, written in the
  same transaction as the write itself — no write without its version, no version without its write.
- A **diff viewer** that reads like the builder: tab, item, field, before → after, in the builder's
  own labels; not JSON.
- Any version can be compared with the one before it and with the current model.
- Any version can be restored.

## Non-goals

- Versions of anything but models (masterdata, settings…).
- Diffing two arbitrary versions against each other (only *previous* and *current*).
- Branching, naming or tagging versions; comments on a save.
- Retention limits or pruning.

## Anti-goals

- A diff that silently hides a change. A field the viewer has no label for still shows, under its
  raw path.
- A restore that skips the save gate (`checkModel`) or bypasses the leave guard and dirty state.
- A version written outside the write's transaction (a crash between the two would make the log lie).

## Current state (what this builds on)

- `config_model` holds one model as one jsonb `definition` plus the portal columns `portal` and
  `portalPricing`. Only a definition change moves `updatedAt` (it makes stored calculations stale).
- Writers of a model, all of which must log a version:
  - `models.create` — the first save.
  - `models.save` — the builder sends `diffModel(base, next)`; the server locks the row, lays the
    patch over the stored definition (`applyModelPatch`, so concurrent saves of different items
    merge), runs `checkModel` and updates. A portal-only save updates only the portal columns.
  - `models.duplicate` — a copy under a new name.
  - `masterdata.save` — renaming a masterdata table rewrites every model naming it
    (`renameTable`), under the same lock pattern.
- The builder's record (`draftScope.tsx`, `useObjectRecord` with `alwaysEdit`) lives across the
  builder, parameter, table and visual routes under `/$slug/models/$id`; a new `data` object resets
  it.
- The model already has a **History** tab (the similar-quotes mapping). This feature is called
  **Versions** everywhere so the two are never confused.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A** (picked) | A list of changes in the builder's words: area · item · field · before → after, word-level highlight in long text | Readable by a non-developer auditor; needs a label lookup per part, with a raw-path fallback |
| B | Side-by-side JSON text diff of the two snapshots | Cheapest, never misses anything, but reads as code (`structure.sections[2].groups[0].params`) |
| C | The old version opened in the builder itself, changes highlighted | Most native look, but the shared Object Page has no compare mode; removed items have nowhere to show; tabs hide changes |

The admin picked **A**.

Storage: each version is a **full snapshot**, not a patch. Restore is then a copy, any version is
readable without replaying the log, and a merged concurrent save is recorded as what was actually
stored. The diff is computed on read, between two snapshots.

## Design

### Data: `config_model_version`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid pk | |
| `tenant_id` | text not null | fence, like every tenant table |
| `model_id` | uuid not null → `config_model.id` **on delete cascade** | see Decided, below |
| `version` | integer not null | 1, 2, 3… per model; unique (`model_id`, `version`) |
| `kind` | text not null | `baseline` · `create` · `save` · `copy` · `rename` |
| `detail` | jsonb | per kind: `{ restoredFrom: n }` on a save that restored; `{ fromModelId, fromName, fromVersion }` on a copy; `{ from, to }` on a rename |
| `changed` | text[] | the parts that changed (the patch's keys, plus `portal`/`portalPricing`), for the list's one-line summary without loading snapshots; null on `baseline`/`create`/`copy` |
| `definition` | jsonb not null | the `ModelDef` as stored after the write |
| `portal`, `portal_pricing` | as on `config_model` | as stored after the write |
| `saved_by` | text | user id; null on `baseline` |
| `saved_at` | timestamptz not null default `clock_timestamp()` | |

Declared beside `configModel` in `packages/db/src/schema/configurator.ts`; migration via `bun run
db:generate`, with a **backfill** appended to the generated SQL (precedent: `0016_seed_views.sql`):
one `baseline` version 1 per existing model — its current definition and portal columns,
`saved_at = updated_at`, `saved_by` null. The viewer calls it "Before versions were kept".

`// ponytail:` on the table: every version kept forever, whole; prune or compress when a model's
history measurably hurts storage or backups.

### Server: one writer

`apps/server/src/models/model-versions.ts`, the only writer of `config_model_version`:
`addModelVersion(tx, { tenantId, modelId, kind, detail?, changed?, definition, portal,
portalPricing, savedBy })`. The version number is `coalesce(max(version), 0) + 1` for the model, read
inside the caller's transaction **while it holds the model row's lock** (every caller already locks
it, or has just inserted the row), so two writers never get the same number; the unique index is the
backstop.

Call sites, each inside its existing transaction:

- `models.create` → `create` (wrap the insert in a transaction).
- `models.save` → `save`, only when it actually updates (definition and/or portal changed — the
  early return for "nothing changed" writes nothing). `changed` = `Object.keys(patch)` plus the
  portal keys sent and different. Takes a new optional input `restoredFrom: number`: when present it
  must be an existing version of this model (else `BAD_REQUEST`) and lands in `detail`.
- `models.duplicate` → the copy's version 1, `copy`, with the source's id, name and latest version
  number (wrap in a transaction).
- `masterdata.save`'s rename loop → `rename` on each model it rewrites, `detail { from, to }`,
  `saved_by` the renaming user.

New procedures (`adminProcedure`, fenced by tenant):

- `models.versions({ id })` → newest first: `{ version, kind, detail, changed, savedAt,
  savedByName }` (left join `user` for the name, as `project-timeline.ts` does). No snapshots.
  `// ponytail:` no paging; add it when a model passes a few hundred versions.
- `models.version({ id, version })` → `{ version, definition, portal, portalPricing }`, `NOT_FOUND`
  otherwise.

No restore procedure: a restore is an ordinary save (below).

### Restore = load into the builder, then Save

1. On the Versions page, **Restore** on a version (not offered on the latest) fetches its snapshot
   and replaces the builder record's definition with it (`record.update(withDef(() => snapshot))`).
   The **portal columns stay as they are now**: restoring a definition never publishes or
   unpublishes a model to customers by side effect.
2. The builder opens on its first tab with the restored definition as unsaved edits, and a toast: "Version 8 loaded — review it and Save to restore". The scope
   remembers `restoredFrom = 8`.
3. The admin can look around, open the preview, fix anything `checkModel` now flags (e.g. a
   masterdata table deleted since — the builder's messages already show it), then **Save**. That is
   `models.save` with `diffModel(base, restored)` and `restoredFrom: 8`, which becomes a new version
   `save` with `detail.restoredFrom = 8`. History never rewinds; it only grows.
4. Leaving without saving discards it as any edit is discarded (the leave guard asks); the scope
   forgets `restoredFrom` with the record. A successful save clears it.

Restore is **disabled while the builder has unsaved edits** (tooltip: save or discard first), like
Duplicate, so loading a version never silently throws edits away and "compared with current" always
means the stored model.

A restore after a masterdata rename brings back the table's old name; `checkModel` flags it in the
builder and the admin repicks the table before saving. No automatic replay of renames (`ponytail:` —
add one, replaying the `rename` versions' `{ from, to }` after the restored version, if this comes
up).

### The diff: `modelChanges`

A pure function in `apps/app/src/components/model-builder/versionDiff.ts`, with a test beside it:

```ts
type Change = {
  area: string;      // the builder tab: Settings, Parameters, Rules, Outputs, History
  item?: string;     // "Width (width)", "Line 4 · FRAME-01", "Rule 3"
  field: string;     // the builder's label, or the raw path when it has none
  kind: "added" | "removed" | "changed" | "moved";
  before?: string;   // formatted for display
  after?: string;
};
modelChanges(before: ModelRow, after: ModelRow, labels: Labels): Change[]
```

It compares two snapshots (definition **and** portal columns) generically over the JSON, so a part
added to `ModelDef` later is diffed without touching this file:

- **Arrays whose items all carry `key`** (parameters, computed, tables, visuals, sections, groups):
  matched by key, as `diffModel` does. New key → one `added` row; gone key → one `removed` row;
  same key → one `changed` row per field that differs (recursing into nested objects, path joined
  with `.`). A pure reorder → one `moved` row listing the order before → after.
- **Other arrays of objects** (constraints, BOM, routing, history mappings): aligned with
  `diffArrays` from the `diff` package over canonical JSON (keys sorted, as `model-patch.ts`'
  `canonicalJson`). A run of removed lines directly followed by a run of added lines is paired line
  by line into `changed` rows (field by field); what is left over is `added`/`removed`. So inserting
  a BOM line shows one added line, not every line after it changed.
- **Arrays of plain values** (`batchDefaults`, a group's `params`, `history.display`): compared
  whole, one `changed` row.
- **Plain values**: one `changed` row when they differ (canonical compare, so jsonb key order never
  shows as a change).

Formatting: strings as they are, numbers as numbers, booleans Yes/No, absent = empty; an object or
array of objects as compact one-line JSON (the fallback, rare once labels exist).

**Labels** come from the builder's own declarations, not a second list: walk `modelSections(t)`
(fields and grid columns → area + label), the parameter page's fields (`features/model/parameter.ts`),
the table and visual pages' fields, and the BOM/routing line dialogs' fields. Area names are the tabs'
labels. A path with no label shows its raw path — never hidden.

### The Versions page

Route `/$slug/models/$id/versions` (`$id.versions.tsx`), **inside** the `$id` layout, so the builder
record stays alive (opening it is not leaving — extend `sameModelPath`/`modelPathRoot` if needed) and
Restore can write into it. Reached from a **Versions** action (icon `history`) in the builder's
title, next to Duplicate, only for a saved model. Admin-only like the builder.

```
Models › Frame conveyor › Versions
┌ Versions ───────────────────────┐ ┌ Version 11 · 12 Nov 2026 16:40 · Ana Pérez ──────────────┐
│ v12  13 Nov 09:12  Ana Pérez    │ │ [ Changes in this version | Compared with current ]      │
│      Restored from v8           │ │                                       [ Restore… ]       │
│▶v11  12 Nov 16:40  Ana Pérez    │ │ Parameters                                               │
│      Parameters, Pricing        │ │   Width (width)   Default     100        →  120          │
│ v10  12 Nov 11:03  Jon Etxeberria│ │   Height (height) (added)                               │
│      Rules                      │ │ Settings                                                 │
│ …                               │ │   Pricing         Margin      0.25       →  0.30         │
│ v1   2 Oct  —                   │ │ Outputs                                                  │
│      Before versions were kept  │ │   BOM · Line 4    (removed)   FRAME-01 × 2               │
└─────────────────────────────────┘ └──────────────────────────────────────────────────────────┘
```

- Left: `models.versions` as a list; the selected one in `?v=`; default the latest.
- Right: the selected version's changes. **Changes in this version** = `modelChanges(v-1, v)`;
  **Compared with current** = `modelChanges(v, latest)` — what restoring it would undo. Version 1
  has no previous: its first mode says so and points at the second. No differences → an empty
  state, not an empty table.
- Rows grouped by area, columns Item · Field · Before · After; where both sides are text, the
  `diffWords` result highlights removed/added words (Horizon's negative/positive semantic colours,
  no raw colours).
- Restore… on any version but the latest; disabled with a tooltip while the record is dirty.
- List lines: number, time, who, and the summary — `changed` mapped to tab names for a save,
  "Restored from v8" when `detail.restoredFrom`, "Created", "Copied from <name> v<n>", "Table
  renamed A → B", "Before versions were kept".

UI texts in `apps/app/src/i18n/parts/model.{en,es,eu}.properties`.

### Dependencies

`diff` becomes a direct dependency of `apps/app` (already in the lockfile transitively, 8.x/9.x; Bun's
isolated install needs it listed). Nothing else new.

## Tests

- **Server** (`apps/server/src/models/models.test.ts`): create → v1 `create`; save of a parameter → v2
  `save` with `changed: ["parameters"]` and the merged snapshot; a no-op save writes nothing; a
  portal-only save writes a version with the definition unchanged; `restoredFrom` lands in
  `detail` and an unknown one is refused; duplicate → the copy's v1 `copy`; a masterdata rename →
  `rename` on each affected model; `versions`/`version` are fenced by tenant.
- **App** (`versionDiff.test.ts`): keyed match (a reorder is one `moved`, not N changes); an inserted
  BOM line is one `added`; an edited line is field rows; a field without a label shows its raw path;
  jsonb key order is no change; portal columns diff.

## Decided: deleting a model deletes its versions

`on delete cascade` (the admin approved, 2026-11-13): a deleted model cannot be restored, and deletion
is only allowed for a model no configuration uses. Keeping a deleted model's history would also need
a place to show it, which this design does not include.

## Left to the builder

- Layout details of the Versions page (DynamicPage vs ObjectPage chrome, narrow-screen stacking).
- How labels are gathered from the declarations (one helper walking them is enough).
- Value formatting details beyond the rules above.
