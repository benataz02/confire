# Demo Add-ons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An operator chooses which add-ons a demo opens, on a workspace in demo and on a demo grant.

**Architecture:** One new `text[]` column, `demo_without` (the add-ons the demo leaves out, default `{}`), on
`license` and `license_grant`. `effectiveLicense` reads it, so every gate (server builders, `me`, MCP, portal
seats, the admin list) follows with no other change. The writer and the admin API take it whole; the admin
panel edits it.

**Tech Stack:** Bun, Drizzle (Postgres 17), oRPC v2 + zod, React + UI5 Web Components (admin panel).

**Spec:** `docs/superpowers/specs/2026-12-11-demo-addons-design.md` (amends `2026-12-03-licensing-design.md`)

## Global Constraints

- Empty `demo_without` = every add-on: existing rows, open grants, seeds and the test harness keep today's meaning. No data update in the migration.
- A schema change ships as a migration (`bun run db:generate`, file committed with the change).
- `<addon>_since` stays "licensed since": nothing in demo writes it.
- No commits unless the user asks (a commit on `main` deploys).
- Run `bun test` from the repo root (the preload points tests at `confire_test`).
- Imports use explicit `.ts`; `import type` for types.

## Review Focus

1. A workspace in demo since before this change (`demo_without` = `{}`) still has all three add-ons. Pinned by the existing "demo opens everything" test with the fixture's new default.
2. A paid add-on left out of the demo stays on. Test in Task 1.
3. Demo off ignores `demo_without`: the stored license alone. Test in Task 1.
4. A demo grant from the seeds or the harness (no `demoWithout`) still creates a workspace with every add-on. Existing "a demo grant creates a workspace in demo" test, plus Task 2's assertion on the add-ons.
5. A customer's open demo request for an add-on the operator then ticks into the demo is cleared. Test in Task 2.

---

### Task 1: Column, migration, the rule, the birth row

**Files:**
- Modify: `packages/db/src/schema/license.ts` (both tables)
- Modify: `packages/db/src/license.ts` (`effectiveLicense`, `applyGrant`)
- Create: `packages/db/drizzle/0047_<generated>.sql` (+ `meta/`), by `db:generate`
- Test: `packages/db/src/license.test.ts`

**Interfaces:**
- Produces: `license.demoWithout` and `licenseGrant.demoWithout`: `Addon[]` (Drizzle `text("demo_without").array().notNull().default([])` with `.$type<Addon[]>()`; `import type { Addon } from "../license.ts"`). `LicenseRow["demoWithout"]: Addon[]`. `effectiveLicense` keeps its signature.

- [ ] **Step 1: Write the failing tests** in `packages/db/src/license.test.ts`. Add `demoWithout: []` to the `row()` fixture's defaults, then:

```ts
test("demo leaves out what demo_without names", () =>
  expect(effectiveLicense(row({ demoSince: now, demoWithout: ["crm", "portal"] })))
    .toMatchObject({ active: true, demo: true, configurator: true, portal: false, crm: false }));
test("a paid add-on stays on when the demo leaves it out", () =>
  expect(effectiveLicense(row({ demoSince: now, activeSince: now, crmSince: now, demoWithout: ["crm"] }))).toMatchObject({ crm: true }));
test("demo off ignores demo_without", () =>
  expect(effectiveLicense(row({ activeSince: now, portalSince: now, demoWithout: ["portal"] })))
    .toMatchObject({ demo: false, configurator: false, portal: true }));
```

- [ ] **Step 2: Run** `bun test packages/db/src/license.test.ts`. Expected: type/assert failures on `demoWithout`.

- [ ] **Step 3: Add the columns** to both tables in `schema/license.ts` (doc comment: "the add-ons a demo leaves out; empty = every add-on").

- [ ] **Step 4: Change `effectiveLicense`.** Demo → `active: true`; each add-on = `(!!row.activeSince && !!row.<addon>Since) || (demo && !row.demoWithout.includes(addon))`. Update its doc comment. In `applyGrant`, insert `demoWithout: g.demo ? g.demoWithout : []`.

- [ ] **Step 5: Run** `bun test packages/db/src/license.test.ts`. Expected: PASS (the old "demo opens everything" test included).

- [ ] **Step 6: Generate and apply the migration.** `bun run db:generate` → one new file with two `ALTER TABLE … ADD COLUMN "demo_without" text[] DEFAULT '{}' NOT NULL`. Then `bun run db:test` (test DB) and `bun run db:push` (dev DB, additive; the running dev server's license reads fail without it). Both need Postgres up; if not, ask the user to start it.

- [ ] **Step 7: Type-check** `bunx tsc -p packages/db/tsconfig.json --noEmit`. Expected: no errors.

### Task 2: The writer, grants and the admin API

**Files:**
- Modify: `apps/server/src/license/license.ts` (`LicensePatch`, `setLicense`, `createGrant`)
- Modify: `apps/server/src/admin/orpc/router.ts` (`licenses.set`, `grants.create`)
- Test: `apps/server/src/license/license.test.ts`, `apps/server/src/license/license-grants.test.ts`, `apps/server/src/admin/admin-license.test.ts`

**Interfaces:**
- Consumes: `LicenseRow["demoWithout"]`, `effectiveLicense` (Task 1).
- Produces: `LicensePatch.demoWithout?: Addon[]`; `createGrant` input gains `demoWithout?: Addon[]` (default `[]`); admin `licenses.set` input `demoWithout: z.array(AddonZ).optional()`, `grants.create` input `demoWithout: z.array(AddonZ).default([])`, where `AddonZ = z.enum(["configurator", "portal", "crm"])` hoisted in the admin router and reused by `clearDemoRequest`.

- [ ] **Step 1: Write the failing tests.**

`license.test.ts`:
```ts
test("an add-on ticked into a demo clears its open demo request; demo stays silent", async () => {
  const { tenantId } = await makeTenant({ activeSince: null, configuratorSince: null, portalSince: null, crmSince: null,
    demoSince: new Date(), demoWithout: ["crm"], crmDemoAt: new Date() });
  const owner = await makeUser("owner", tenantId);
  const row = await setLicense(tenantId, { demoWithout: [] }, "op");
  expect(row.demoWithout).toEqual([]);
  expect(row.crmDemoAt).toBeNull();
  expect(effectiveLicense(row).crm).toBe(true);
  await notificationsSettled();
  expect(await bells(tenantId, owner.userId)).toHaveLength(0);
});
```

`license-grants.test.ts`, in "a demo grant creates a workspace in demo": assert the new row's `effectiveLicense` has `configurator`, `portal`, `crm` all `true`. New test:
```ts
test("a demo grant's left-out add-ons reach the workspace", async () => {
  const u = await makeUser();
  await makeGrant(u.email, { demoWithout: ["portal", "crm"] });
  const s = slug();
  await create(u.userId, s);
  const [row] = await db.select().from(license).where(eq(license.tenantId, (await orgOf(s))!.id));
  expect(row!.demoWithout).toEqual(["portal", "crm"]);
  expect(effectiveLicense(row)).toMatchObject({ demo: true, configurator: true, portal: false, crm: false });
});
```

`admin-license.test.ts`, at the end of "licenses.set round-trips into workspaces.get" (the workspace is in demo by then): `licenses.set { id, demoWithout: ["portal"] }`, then `workspaces.get` gives `row.demoWithout` `["portal"]` and `effective.portal` `false`. In "grants: create …", send `demoWithout: []` and expect it back in the list.

- [ ] **Step 2: Run** `bun test apps/server/src/license apps/server/src/admin/admin-license.test.ts`. Expected: the new assertions fail.

- [ ] **Step 3: `setLicense`.** `demoWithout: patch.demoWithout ?? old?.demoWithout ?? []` in `next`. Build `next` without the `*DemoAt` fields first, take `after = effectiveLicense({ tenantId, ...thatNext })` and `was = effectiveLicense(old)`, then each `<addon>DemoAt` is `null` when `patch[a] || patch.clearDemoRequest === a || (!was[a] && after[a])`, else its old value. `turnedOn` keeps its rule (demo tells nobody). Update the function's doc comment: "an add-on that comes on (its license, or ticked into a demo) clears its open demo request".

- [ ] **Step 4: `createGrant`** stores `demoWithout` (input type gains `demoWithout?: Addon[]`). Admin router: `AddonZ`, the two inputs above.

- [ ] **Step 5: Run** the Step 2 command, then `bun test` from the root for the license and admin folders and `apps/server/src/license/license-fence.test.ts`. Expected: PASS.

- [ ] **Step 6: Type-check** `bunx tsc -p apps/server/tsconfig.json --noEmit`. Expected: no errors.

### Task 3: Admin panel and the spec

**Files:**
- Modify: `apps/admin/src/routes/workspaces.$id.tsx` (`License`)
- Modify: `apps/admin/src/routes/index.tsx` (`Grants` rows, `AllowWorkspace`)
- Modify: `docs/superpowers/specs/2026-12-03-licensing-design.md` (§5.1 tables and the effective-license line, §5.3, §5.5 grants, §5.6)

**Interfaces:**
- Consumes: `client.licenses.set({ id, demoWithout })`, `client.grants.create({ …, demoWithout })`, `workspaces.get` → `license.row.demoWithout`, `grants.list` rows' `demoWithout` (Task 2).

- [ ] **Step 1: Workspace page.** While `row?.demoSince`, under the Demo toggle: a row with `Label` "In the demo:" and a UI5 `CheckBox` per `ADDONS` entry, `checked={!row.demoWithout.includes(k)}`, `disabled={busy}`, `onChange` → `set.mutate({ demoWithout: <row.demoWithout with k added or removed> })`. Demo note: "Opens the add-ons ticked below while on; band, staff and the AI ceiling still apply. Off falls back to the license below." Add-on switch note: `Needs Active. On tells its admins "${label} is now on".`

- [ ] **Step 2: Grant dialog.** Add-on boxes no longer disabled under Demo; ticking Demo sets all three to its new value. Form default: `demo: true, configurator: true, portal: true, crm: true`. Send `demoWithout: form.demo ? ADDONS.filter((a) => !form[a]) : []` (a local `ADDONS` list in the file). Demo box text: "Demo (the add-ons ticked, until an operator turns it off)".

- [ ] **Step 3: Grants list `what`.** Demo: `["Demo", ...names of add-ons not in g.demoWithout]`; otherwise as today; joined with ", ".

- [ ] **Step 4: Type-check and build.** `bunx tsc -p apps/admin/tsconfig.json --noEmit` and `bun --cwd apps/admin build`. Expected: no errors.

- [ ] **Step 5: See it.** In the running dev admin (:5190; never start a second dev stack), open a demo workspace: untick CRM, the workspaces list's Add-ons column drops CRM; tick it back. Open *Allow a new workspace*: Demo ticks/unticks the three. Don't create a grant (it mails).

- [ ] **Step 6: Update the licensing spec**: `demo_since` row ("On = active, with every add-on not in `demo_without`"), a `demo_without` row in both tables, the effective-license sentence, §5.3's first bullet, §5.5's grant sentence, §5.6's License section. Link the 2026-12-11 spec.
