# Per-user SAP entity permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One None/Read/Write level per (staff member, SAP entity set), from live role presets plus per-user exceptions, enforced by every procedure that touches SAP for a user and edited in Settings → Users.

**Architecture:** A pure rule in `@confire/db/sap-access` (shared by server and app); two jsonb-document tables behind one server module (`apps/server/src/sap-access.ts`); the resolved access rides the oRPC context lazily (`context.sapAccess()`), checked by a typed middleware for `entity`-input procedures and by `assertSap` inside handlers. **Writes are checked once, in `prepareWrite`** (every write path, pages, chat, MCP and `b1.post`, goes through it), not per procedure. The app reads `me.sap` to hide what the server would refuse; `entities.metadata` folds the write level in, so Edit/Create/Copy to follow without new UI code.

**Tech Stack:** Bun, Drizzle (Postgres 17), oRPC `2.0.0-beta.45` (v2: load the `orpc` skill before touching middleware), React 19 + TanStack Router/Query, `@ui5/webcomponents-react` 2.27 (Horizon).

**Spec:** `docs/superpowers/specs/2026-11-26-sap-permissions-design.md`

## Global Constraints

- Levels are exactly `"none" | "read" | "write"`; Write implies Read.
- `WRITABLE` = `Quotations`, `Orders`, `BusinessPartners`, `Items`, `DeliveryNotes`, `Invoices`. Write elsewhere is clamped to Read by `canWrite` and refused on save.
- Owner (`member.role === "owner"`): Write on everything, never editable.
- `DEFAULT_PRESETS.admin` = `{ fallback: "write", levels: {} }`. `DEFAULT_PRESETS.member` = `{ fallback: "read" }`, the six `WRITABLE` sets `write`, and these twelve `none`: `EmployeesInfo`, `EmployeeImages`, `EmployeeTransfers`, `ProjectManagementTimeSheet`, `Users`, `UserPermissionTree`, `UserGroups`, `QueryAuthGroups`, `SingleUserConnections`, `B1Sessions`, `DataPrivacyProtection`, `DataSensitiveStatus` (move `ADMIN_ONLY_READS`' one-line comments with them).
- No row = the default preset: no seeding, no backfill. `b1Off` and `ADMIN_ONLY_READS` are deleted, not migrated.
- Background SAP reads (masterdata sync, price lists, open counts' fill, doc-chain, `advanceSapSteps`, UDF install) are exempt: they never go through `userProcedure`.
- Refusal: `ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", names.join(", ")) })`, naming every refused set at once.
- Customer help exception (spec call 5): `entities.rows` on `BusinessPartners` passes without Read when `CardType eq cCustomer` is among the filters and `select` ⊆ {`CardCode`, `CardName`, `City`}.
- Changing a role and editing the Admin preset or an admin's exceptions: **owner only**.
- UI texts through UI5 i18n, en/es/eu. Every colour a Horizon variable. No `labelSpan`.
- The working tree carries unrelated uncommitted work on `pipelines`: branch off it (`git switch -c sap-permissions`) and `git add` only each task's own paths. Never `sed -i` under `src` while `bun run dev` runs, and never start a second Vite.

## Review Focus

1. **A save while groups are open.** Save-on-change replaces the table's `data`; AnalyticalTable resets expanded rows on new data unless told not to. Expected: open groups and scroll position stay put after every click. (Task 9: `reactTableOptions` + browser check.)
2. **A level for an entity set SAP no longer lists** (a UDT dropped, a company switch). Expected: saving the document still works; the name is not refused for being absent from the current list. (Task 7 test.)
3. **The customer value help for a member without BusinessPartners Read.** The dialog's metadata read is refused (schema needs Read); expected: the dialog still pages customers (it stops waiting once `metadata` errors), and its probe passes. (Task 4 test on the exact query `CflDialog` sends.)
4. **An admin demoted to member by the owner.** Expected: their exceptions survive, now laid over the Member preset; and the owner's own row can never be demoted. (Task 7 test.)
5. **A report or tile over a set the user lost.** Expected: `reports.run` refuses with the set named, the tile disappears from home, the report row stays. (Task 4 test.)

---

### Task 1: The rule, `@confire/db/sap-access`

**Files:**
- Create: `packages/db/src/sap-access.ts`
- Create: `packages/db/src/sap-access.test.ts`
- Modify: `packages/db/package.json` (exports `"./sap-access": "./src/sap-access.ts"`), `packages/db/src/index.ts` (`export * from "./sap-access.ts"`)

**Interfaces:**
- Produces (exact):
  ```ts
  export type SapLevel = "none" | "read" | "write";
  export const SAP_LEVELS: readonly SapLevel[];            // ["none", "read", "write"]
  export type SapPreset = { fallback: SapLevel; levels: Record<string, SapLevel> };
  export type SapAccess = SapPreset;
  export type SapRole = "admin" | "member";
  export const WRITABLE: ReadonlySet<string>;
  export const DEFAULT_PRESETS: Record<SapRole, SapPreset>;
  export const OWNER_ACCESS: SapAccess;                    // { fallback: "write", levels: {} }
  export function resolveAccess(role: string, preset: SapPreset, overrides: Record<string, SapLevel>): SapAccess;
  export function levelOf(a: SapAccess, entity: string): SapLevel;
  export const canRead: (a: SapAccess, entity: string) => boolean;
  export const canWrite: (a: SapAccess, entity: string) => boolean;
  export function sapRoleOf(role: string): SapRole;        // "admin" for admin, else "member" (owner never reaches it)
  /** Every problem of a stored document, one line each: an unknown level, Write on a non-WRITABLE name. */
  export function presetProblems(p: { fallback?: SapLevel; levels: Record<string, string> }): string[];
  ```
- `resolveAccess` for `"owner"` returns `OWNER_ACCESS` whatever the preset/overrides; otherwise `{ fallback: preset.fallback, levels: { ...preset.levels, ...overrides } }`.
- `presetProblems` does **not** check names against any entity list (Review Focus 2). `fallback: "write"` is valid (the admin default).

- [ ] **Step 1: Write the failing test** `sap-access.test.ts`:
  ```ts
  test("override beats preset beats fallback", () => {
    const a = resolveAccess("member", { fallback: "read", levels: { Orders: "write", Users: "none" } }, { Orders: "none" });
    expect(levelOf(a, "Orders")).toBe("none");
    expect(levelOf(a, "Users")).toBe("none");
    expect(levelOf(a, "UDT_NEW_TABLE")).toBe("read");
  });
  test("owner is write on everything", () => {
    const a = resolveAccess("owner", { fallback: "none", levels: { Orders: "none" } }, { Orders: "none" });
    expect(canWrite(a, "Orders")).toBe(true);
    expect(canRead(a, "EmployeesInfo")).toBe(true);
  });
  test("write is clamped to read off WRITABLE", () => {
    const a = { fallback: "write", levels: {} } as const;
    expect(canWrite(a, "Activities")).toBe(false);
    expect(canRead(a, "Activities")).toBe(true);
    expect(canWrite(a, "Invoices")).toBe(true);
  });
  test("member default is today's behaviour", () => {
    const m = DEFAULT_PRESETS.member;
    expect(canWrite(m, "Quotations")).toBe(true);
    expect(canRead(m, "EmployeesInfo")).toBe(false);
    expect(canRead(m, "Activities")).toBe(true);
    expect(canWrite(m, "Activities")).toBe(false);
  });
  test("presetProblems names every bad entry, never an unknown name", () => {
    expect(presetProblems({ fallback: "write", levels: { Activities: "write", Orders: "maybe", GoneUdt: "read" } }))
      .toEqual([expect.stringContaining("Activities"), expect.stringContaining("Orders")]);
  });
  ```
- [ ] **Step 2:** `bun test packages/db/src/sap-access.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement `packages/db/src/sap-access.ts` per the Interfaces block (no dependencies; plain data + functions).
- [ ] **Step 4:** `bun test packages/db/src/sap-access.test.ts` → PASS; `bunx tsc -p packages/db/tsconfig.json --noEmit` → clean.
- [ ] **Step 5: Commit** `feat(db): the SAP access rule`.

---

### Task 2: Tables and migration

**Files:**
- Create: `packages/db/src/schema/sap-access.ts`
- Modify: `packages/db/src/schema/index.ts` (re-export), `packages/db/src/schema/assistant.ts` (delete `b1Off` and its doc line)
- Create: `packages/db/drizzle/NNNN_sap_access.sql` (+ snapshot, journal) via `db:generate`

**Interfaces:**
- Produces:
  ```ts
  export const sapAccessRole = pgTable("sap_access_role", {
    tenantId: text("tenant_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    role: text("role").$type<SapRole>().notNull(),
    fallback: text("fallback").$type<SapLevel>().notNull(),
    levels: jsonb("levels").$type<Record<string, SapLevel>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  }, (t) => [primaryKey({ columns: [t.tenantId, t.role] })]);
  export const sapAccessUser = pgTable("sap_access_user", {
    memberId: text("member_id").primaryKey().references(() => member.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id").notNull(),
    levels: jsonb("levels").$type<Record<string, SapLevel>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  });
  ```
  (Match the timestamp/column helpers the neighbouring schema files use.)

- [ ] **Step 1:** Write the schema file and the re-export; delete `b1Off`.
- [ ] **Step 2: Decide the migration.** `git status --short packages/db/drizzle` — if `0031_assistant_sap_off.sql` is still untracked (unshipped, it only adds `b1_off`), delete it, its `meta/0031_snapshot.json` and its `_journal.json` entry, so the column is never created. Otherwise keep it and let the next step's migration drop the column.
- [ ] **Step 3:** `bun run db:push && bun run db:generate && bun run db:test` → one new SQL file with both `CREATE TABLE`s, the FKs, and (case 2) `DROP COLUMN "b1_off"`. Read it.
- [ ] **Step 4:** `bunx tsc -p packages/db/tsconfig.json --noEmit` → clean (the server breaks until Task 3/4; that's expected).
- [ ] **Step 5: Commit** schema + migration: `feat(db): sap_access_role and sap_access_user`.

---

### Task 3: Server module and the oRPC context

**Files:**
- Create: `apps/server/src/sap-access.ts`
- Modify: `apps/server/src/orpc/base.ts`, `apps/server/src/i18n/{en,es,eu}.ts`
- Test: `apps/server/test/sap-access.test.ts` (new; Task 4, 5, 7 add to it)

**Interfaces:**
- Consumes: Task 1's rule, Task 2's tables.
- Produces:
  ```ts
  // apps/server/src/sap-access.ts — the only reader/writer of both tables
  export async function presetsOf(tenantId: string): Promise<Record<SapRole, SapPreset>>;   // stored or DEFAULT_PRESETS
  export async function accessOf(tenantId: string, memberId: string, role: string): Promise<SapAccess>; // one query: role row ⟕ user row
  export async function exceptionsOf(tenantId: string): Promise<Map<string, Record<string, SapLevel>>>;  // by memberId
  export async function storePreset(tenantId: string, role: SapRole, p: SapPreset): Promise<void>;      // upsert
  export async function storeExceptions(tenantId: string, memberId: string, levels: Record<string, SapLevel>): Promise<void>; // {} deletes the row
  export async function clearExceptions(tenantId: string, memberIds: string[]): Promise<void>;
  export function assertSap(c: { sapAccess: () => Promise<SapAccess> }, level: "read" | "write", ...entities: string[]): Promise<void>;
  // orpc/base.ts
  membershipOf(...) → also answers memberId: member.id
  userProcedure context += { memberId: string; sapAccess: () => Promise<SapAccess> }  // lazy, memoized per call
  export const requireSap: (level: "read" | "write") => middleware with input `string` (the entity)
  ```
- `accessOf` with `role === "owner"` returns `OWNER_ACCESS` without a query.
- `requireSap` is used as `.use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))` after `.input(...)` (oRPC v2: `DecoratedMiddleware.adaptInput`, verified in beta.45's `.d.mts`).
- i18n: add `ENTITY_FORBIDDEN` (en `"You have no access to {0} in SAP (ask an admin: Settings → Users)"`, es/eu translated); delete `ENTITY_ADMIN_ONLY` and `ENTITY_AI_OFF` once Task 4 removes their last use.

- [ ] **Step 1: Failing test** (DB): a member whose role row says `Orders: "none"` and whose exception says `Orders: "read"` resolves `read`; with no rows at all resolves `DEFAULT_PRESETS.member`; `storeExceptions(…, {})` leaves no row; deleting the `member` row deletes its `sap_access_user` row (FK cascade).
- [ ] **Step 2:** `bun test apps/server/test/sap-access.test.ts` → FAIL.
- [ ] **Step 3:** Implement the module and the context (`sapAccess` memoized with a closure-held promise).
- [ ] **Step 4:** Test → PASS.
- [ ] **Step 5: Commit** `feat(server): SAP access in the oRPC context`.

---

### Task 4: Reads are fenced

**Files:**
- Modify: `apps/server/src/orpc/routers/entities.ts` (metadata, rows, one, neighbor, print), `orpc/routers/b1.ts` (find, schema, read), `orpc/routers/masterdata.ts` (entities, fields, queryPage), `orpc/routers/reports.ts` (set, run, tiles), `reports/run.ts`, `reports/validate.ts`, `orpc/routers/home.ts` (openCounts), `apps/server/src/sap-access.ts` (`isCustomerHelp`)
- Delete from: `entity-profiles.ts` (`ADMIN_ONLY_READS`, `assertReadable`, `readableBy`, `isAdminRole`), `assistant/auto.ts` (`sapOff`, `assertSapOn`, `fromAi`), `orpc/routers/assistant.ts` (`b1Off` in `settings`/`saveSettings`), `apps/app/src/components/settings/AssistantSettings.tsx` (`SapEntitiesCard` and its use, so the app keeps type-checking), `apps/app/src/i18n/parts/assistant.*.properties` (`ASSISTANT_SAP*`)
- Test: `apps/server/test/sap-access.test.ts`; rewrite `b1-tools.test.ts` ("read scope…", "a set switched off…"), `report-run.test.ts` (role arg), `assistant-router.test.ts` (settings shape)

**Interfaces:**
- Consumes: `requireSap`, `assertSap`, `context.sapAccess()`, `canRead`, `canWrite`.
- Produces:
  ```ts
  export function isCustomerHelp(entity: string, q: ListQuery): boolean; // sap-access.ts, pure
  export async function runWith(src: Sources, def: ReportDef, canRead: (entity: string) => boolean, today: Date, values?): Promise<ReportResult>;
  export async function runReport(ctx: { tenantId: string; access: SapAccess }, def, values?, today?): Promise<ReportResult>;
  export function checkReport(def, schemas, canRead: (entity: string) => boolean): string[];
  ```
- Rules per procedure:
  - `entities.metadata/one/neighbor/print`: `requireSap("read")`. `metadata` also passes `profileOf(entity)` to `toConstraints` **only when `canWrite`** (so `writable: false` and nothing editable otherwise), and filters `flows` to `canWrite(access, f.target)`.
  - `entities.rows`: `assertSap(read)` unless `input.entity === "BusinessPartners" && isCustomerHelp(...)`.
  - `b1.find`: list only `canRead`; `writable: canWrite(...)`; `copyTo` only `canWrite` targets. `b1.schema`, `b1.read`: `requireSap("read")`.
  - `masterdata.entities` filters by `canRead` for `target: "b1"`; `fields`/`queryPage` (`target: "b1"`) assert read. Beas targets unchanged.
  - `reports.set`/`run`: `run()` passes `{ tenantId, access }`; `checkReport` reports `"<Set> is not open to you"` for an unreadable set. `reports.tiles` drops a tile whose `sapEntitiesOf(definition)` is not all readable.
  - `home.openCounts`: answer only readable sets' counts.
- Refusal text in `checkReport` replaces `"is for admins only"`.

- [ ] **Step 1: Failing tests** in `sap-access.test.ts` (reuse `b1-tools.test.ts`' `world()` + mock agent pattern; store a member role row `Orders: "none"`):
  - `entities.rows`/`one`, `b1.read`, `b1.schema`, `reports.run` over Orders → `FORBIDDEN`; `b1.find({ category: "sales" })` omits Orders and Quotations' `copyTo` omits it.
  - `entities.metadata({ entity: "Orders" })` for a member at `read` on Orders → `writable: false`; Quotations' `flows` has no `Orders` target.
  - Owner with the same role rows passes every call above.
  - Member with `BusinessPartners: "none"`: `entities.rows({ entity: "BusinessPartners", query: { select: ["CardCode","CardName","City"], filter: [{ field: "CardType", op: "eq", value: "cCustomer" }], orderby: [] } })` passes; the same with `select: ["CardCode","Balance"]` → `FORBIDDEN`; without the CardType filter → `FORBIDDEN`. Build the passing query exactly as `packages/ui/src/cfl/CflDialog.tsx` does for `cfl.customers()` (its `select` merges the key, declared columns and layout).
  - A saved report over Orders: its tile is absent from `reports.tiles` for that member, present for the owner.
  - `home.openCounts` for that member has no `Orders` key.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; delete the old fences and every import of them (`grep -rn "ADMIN_ONLY_READS\|assertReadable\|readableBy\|assertSapOn\|sapOff\|fromAi\|b1Off" apps packages` → nothing left). Rewrite the three existing test files to the new rule (the EmployeesInfo cases become "member default: none; admin: read").
- [ ] **Step 4:** `bun test apps/server/test/sap-access.test.ts apps/server/test/b1-tools.test.ts apps/server/test/report-run.test.ts apps/server/test/reports.test.ts apps/server/test/assistant-router.test.ts apps/server/test/home.test.ts` → PASS (compare against the known-failing baseline in memory before blaming this change); `bunx tsc -p apps/server/tsconfig.json --noEmit` and `bunx tsc -p apps/app/tsconfig.json --noEmit` → clean.
- [ ] **Step 5: Commit** `feat(server): SAP reads follow the user's access`.

---

### Task 5: Writes are fenced, once

**Files:**
- Modify: `apps/server/src/entity-write.ts` (`WriteCtx`, `prepareWrite`), every `WriteCtx` builder (`orpc/routers/entities.ts` `writeCtx` + the inline ctx in `create`/`copy`, `orpc/routers/b1.ts` `ctxOf`), `orpc/routers/entities.ts` (`close`), `orpc/routers/configs.ts` (`quoteDraft`, `createQuote`), `orpc/routers/requests.ts` (its `createQuote`)
- Test: `apps/server/test/sap-access.test.ts`

**Interfaces:**
- Consumes: `canRead`, `canWrite`, `context.sapAccess()`.
- Produces: `WriteCtx = { tenantId; b1; companyDb; userId; access: SapAccess }` — **required**, so the type checker finds every builder.
- `prepareWrite` refuses (one `ENTITY_FORBIDDEN` naming every set) before any SAP read: `create`/`update` need write on `entity`; `copy` needs read on `sourceEntity` and write on `targetEntity`. This covers `entities.update/create/copy`, `b1.write/copy` and `b1.post` (which re-prepares the proposal), so none of them gets its own check. `duplicateItem` (Quotations→Orders item making) runs inside the copy's post and needs nothing more (spec call 4).
- `entities.close`: `requireSap("write")`. `configs.quoteDraft`/`createQuote` and the requests router's `createQuote`: `assertSap(context, "write", "Quotations")` first. `entities.copyDraft` (no write): read source, read target.

- [ ] **Step 1: Failing tests:** member with `Orders: "read"`: `b1.write({ entity: "Orders", key: 5, data: { Comments: "x" } })`, `entities.update` on Orders, `b1.copy` Quotations→Orders → `FORBIDDEN`, and the mock agent saw no write call. A proposal made while allowed, posted with `b1.post` after the role row drops Orders to `read` → `FORBIDDEN`. Member with `Quotations: "read"`: `configs.createQuote` → `FORBIDDEN`. Member with `Items: "none"` and `Orders: "write"`: `b1.copy` Quotations→Orders that makes an item → proceeds (proposal/written).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bun test apps/server/test/sap-access.test.ts apps/server/test/b1-tools.test.ts apps/server/test/doc-copy.test.ts apps/server/test/merged-quote.test.ts apps/server/test/configurator.test.ts` → PASS; server tsc clean.
- [ ] **Step 5: Commit** `feat(server): SAP writes follow the user's access`.

---

### Task 6: Entity groups

**Files:**
- Create: `packages/b1/src/entity-groups.ts`, `packages/b1/src/entity-groups.test.ts`
- Modify: `packages/b1/src/index.ts` (export)

**Interfaces:**
- Consumes: `categoriesOf` from `packages/b1/src/categories.ts` (already SAP's FP2608 map, in SAP's order — reuse it, do not copy the data again).
- Produces:
  ```ts
  export const ENTITY_GROUPS = ["sales","purchasing","business-partners","inventory","production","finance","banking",
    "service","crm","hr","master-data","reporting","administration","localization","udt","udo","beas","other"] as const;
  export type EntityGroup = (typeof ENTITY_GROUPS)[number];
  export function entityGroup(ref: Pick<B1EntityRef, "name" | "entityClass">): EntityGroup;
  ```
- Mapping: the **first** of `categoriesOf(ref)`, renamed `purchase→purchasing`, `business-partner→business-partners`, `customization|system|ui→administration`, `user-defined-table→udt`, `user-defined-object→udo`; none → `other`. `beas` is assigned by the caller (Task 7) for Beas' sets. Display order = `ENTITY_GROUPS` order.

- [ ] **Step 1: Failing test:** `BusinessPartners→business-partners`, `SalesOpportunities→sales`, `Quotations→sales`, `Users→administration` (whatever its first category is, it must not be `other`), `{ name: "U_FOO", entityClass: "udt" }→udt`, `{ name: "Nope", entityClass: "standard" }→other`; every value of `CATEGORY_NAMES` maps into `ENTITY_GROUPS`.
- [ ] **Step 2–4:** FAIL → implement → `bun test packages/b1/src/entity-groups.test.ts` PASS, `bunx tsc -p packages/b1/tsconfig.json --noEmit` clean.
- [ ] **Step 5: Commit** `feat(b1): entity groups`.

---

### Task 7: The `access` router and `me.sap`

**Files:**
- Create: `apps/server/src/orpc/routers/access.ts`
- Modify: `apps/server/src/orpc/router.ts` (mount `access`, `me` answers `sap`)
- Test: `apps/server/test/sap-access.test.ts`

**Interfaces:**
- Consumes: Task 3's module, Task 6's `entityGroup`, `entityList`/`beasSchemas` (`entity-meta.ts`), `staffOf`'s join shape (`notifications.ts`; write the select here with `member.id` and `member.role` added rather than widening `staffOf`).
- Produces (all `adminProcedure`):
  ```ts
  type AccessView = {
    presets: Record<SapRole, SapPreset>;
    users: { memberId: string; userId: string; name: string; email: string; role: "owner" | "admin" | "member"; levels: Record<string, SapLevel> }[];
    entities: { name: string; label: string; group: EntityGroup; writable: boolean }[] | null; // null = SAP's list never cached
    me: { memberId: string; role: string };
  };
  access.get(): AccessView
  access.saveRole({ role: SapRole, fallback: SapLevel, levels: Record<string, SapLevel> }): AccessView
  access.saveUser({ memberId: string, levels: Record<string, SapLevel> }): AccessView
  access.setRole({ memberId: string, role: SapRole }): AccessView
  access.resetUsers({ memberIds: string[] /* 1..500 */ }): AccessView
  // me: { ...as today, sap: SapAccess }
  ```
- `get`'s entity list: `entityList(...)` + (when `tenantBeas`) Beas' sets as group `beas`; any SAP failure → `entities: null` (never throws, never waits on a cold agent beyond the cached call). Sorted by group order, then label.
- Rules (each a `FORBIDDEN` with an i18n message):
  - `saveRole("admin")`, `saveUser`/`resetUsers` on an admin target (the caller included), and `setRole`: owner only.
  - Any target must be a staff member of this tenant (`member.organizationId = tenantId`, role not external); an owner target is refused.
  - `setRole` never on an owner row, never to `"owner"`; writes `member.role` directly and keeps the member's exceptions.
  - Every save runs `presetProblems` → `BAD_REQUEST` listing them all.
- `me`: `sap: await accessOf(membership.tenantId, membership.memberId, membership.role)`.

- [ ] **Step 1: Failing tests:**
  - admin caller: `saveRole({ role: "admin", … })` → FORBIDDEN; `saveUser` on another admin and on self → FORBIDDEN; `setRole` → FORBIDDEN. Owner caller: all three succeed.
  - `saveUser` on the owner's `memberId` → FORBIDDEN; on a member of another tenant → FORBIDDEN.
  - `saveRole({ role: "member", fallback: "read", levels: { Activities: "write" } })` → BAD_REQUEST naming Activities; `levels: { U_GONE: "none" }` (not in the entity list) → accepted (Review Focus 2).
  - Owner demotes an admin who has exceptions `{ Orders: "none" }` → `get` shows role member, levels kept; `setRole` on the owner row → FORBIDDEN (Review Focus 4).
  - `get` with the agent down and a cold cache → `entities: null`, presets and users still answered.
  - `me.sap` for a member with no rows equals `DEFAULT_PRESETS.member`; for the owner equals `OWNER_ACCESS`.
- [ ] **Step 2–4:** FAIL → implement → `bun test apps/server/test/sap-access.test.ts` PASS; server tsc clean.
- [ ] **Step 5: Commit** `feat(server): access router, me.sap`.

---

### Task 8: The app follows `me.sap`

**Files:**
- Create: `apps/app/src/roleAreas.ts`
- Modify: `apps/app/src/orpc.ts` (`useSapAccess`), `apps/app/src/components/AppShell.tsx` (nav + search), `apps/app/src/routes/$slug/index.tsx` (home tiles), `apps/app/src/routes/$slug/b1/$entity.tsx` and `$entity_.$key.tsx` (`beforeLoad`; list `create` and `CloseQuotations` behind `meta.data.writable`), `apps/app/src/routes/$slug/configurations/quote.tsx` (`beforeLoad`), `apps/app/src/components/configurator/ConfigProcessPage.tsx` (`finalize` button), `apps/app/src/routes/$slug/configurations/index.tsx` (Copy to → Quotation)

**Interfaces:**
- Consumes: `me.sap` (Task 7), `canRead`/`canWrite` from `@confire/db/sap-access` (add `@confire/db` to `apps/app/package.json` if not a direct dependency, then `bun install`).
- Produces:
  ```ts
  // roleAreas.ts — the one list the nav and Settings → Users both read
  export type Area = "configs" | "requests" | "reports" | "notifications" | "models" | "masterdata" | "aiUsage" | "invitations" | "settings" | "roles";
  export const ROLE_AREAS: Record<"owner" | "admin" | "member", readonly Area[]>;
  // member: configs, requests, reports, notifications; admin: + models, masterdata, aiUsage, invitations, settings; owner: + roles
  export const AREA_TEXT: Record<Area, string>; // i18n keys, e.g. "ROLE_AREA_MODELS"
  export function hasArea(role: string | undefined, area: Area): boolean;
  // orpc.ts
  export function useSapAccess(): SapAccess | undefined; // me.sap
  ```
- Nav: every `isAdmin ? [...]` item in `AppShell` becomes `hasArea(me.role, "<area>")`; `b1(...)` items also need `canRead`. Search sources likewise. Home tiles: `canRead`.
- B1 routes: `beforeLoad` reads `context.me.sap`; `!canRead` → `throw notFound()` (TanStack Router; the app's not-found page).
- Edit/Create/Copy to on B1 pages need no access code: `entities.metadata` already answers `writable: false` and writable-only `flows` (Task 4). Only the list's `create: true` and `CloseQuotations` read `meta.data.writable`.
- `/configurations/quote` `beforeLoad`: `!canWrite(sap, "Quotations")` → redirect to `/$slug/configurations`. Hide `ConfigProcessPage`'s *Review and post* and the list's *Copy to → Quotation* on the same rule. (The assistant's cards keep their buttons; the route and server refuse.)

- [ ] **Step 1:** Implement (no new logic beyond the lookups above; `hasArea` is one line).
- [ ] **Step 2:** `bunx tsc -p apps/app/tsconfig.json --noEmit && bun --cwd apps/app build` → clean.
- [ ] **Step 3: Browser check** (headless playwright probe, test tenant, `bun run dev` already running): a member with a role row `Orders: "none", Items: "read"` sees no Orders in the side nav, search or home; `/<slug>/b1/Orders` shows not-found; an Item opens without Edit; a Quotation's *Copy to* lists no Order.
- [ ] **Step 4: Commit** `feat(app): pages follow the user's SAP access`.

---

### Task 9: Settings → Users

The design brief (impeccable *shape*, Operate mode; visual authority is Fiori Horizon through UI5, as every Settings tab — the site's DESIGN.md does not govern the app):

- **Job:** an admin answers "who can see and change what in SAP" and changes it for a role or one person in a couple of clicks. They come here rarely, deliberately, often right after someone says "I can't open X".
- **Thesis:** one master–detail sheet. Left: who (roles, then people). Right: the selected one's role line, then the matrix grouped like SAP's own menu. A person's view is the role plus visible exceptions, so the preset stays the thing you edit.
- **Focal moment:** the group row. Setting Banking to None for Member is one click and says so ("0 of 14 read").
- **Anti-goals:** no Save button, no dialog per entity, no colour without a word next to it, no drag-to-reorder, no per-field anything.

**Files:**
- Create: `apps/app/src/components/settings/UsersTab.tsx` (master–detail, saves), `apps/app/src/components/settings/SapMatrix.tsx` (the tree table), `apps/app/src/components/settings/accessTree.ts` (pure), `apps/app/src/components/settings/accessTree.test.ts`, `apps/app/src/i18n/parts/access.{en,es,eu}.properties`
- Modify: `apps/app/src/routes/$slug/settings.tsx` (tab `users` after `agent`)

**Interfaces:**
- Consumes: `orpc.access.*` (Task 7), `ROLE_AREAS`/`AREA_TEXT`/`hasArea` (Task 8), `SapLevel`/`WRITABLE`/`levelOf` (Task 1), `ENTITY_GROUPS` (Task 6), `Block` (`components/settings/Block.tsx`), `toast` (`@confire/ui/toast.ts`).
- Produces (pure, `accessTree.ts`):
  ```ts
  export type Row = { id: string; label: string; name?: string; group?: EntityGroup; writable: boolean;
    level: SapLevel | "mixed"; base?: SapLevel /* from role, user view */; changed?: boolean; subRows?: Row[];
    summary?: { read: number; write: number; total: number } };
  export function treeOf(entities: NonNullable<AccessView["entities"]>, doc: SapPreset, base: SapPreset | null, search: string): Row[];
  /** The document after setting `names` to `level`: Write clamped to Read off WRITABLE; an entry equal to
   *  what it would inherit (the fallback for a preset, the preset's level for a user) is removed. */
  export function setLevel(doc: Record<string, SapLevel>, names: string[], level: SapLevel, inherit: (name: string) => SapLevel): Record<string, SapLevel>;
  ```

**Layout and behaviour (decided; do not invent past this):**
- One `Block id="users-access"` titled "Users and access", subtitle "Who is admin or member, and what each may see and change in SAP. Confire's own pages follow the role."
- Inside: a two-pane grid `minmax(15rem, 18rem) 1fr`, panes separated by a 1px `--sapList_BorderColor` rule, height filling the tab (`calc(100vh - …)`, the table in `visibleRowCountMode="AutoWithEmptyRows"` needs a fixed-height parent).
- **Left pane** — UI5 `List` (`selectionMode="Single"`, `separators="Inner"`), two `ListItemGroup`s:
  - *Roles*: Owner (`icon="locked"`, description "Full access, always"), Admin, Member (description "N users").
  - *Users*: `ListItemStandard text={name} description={role label}`; exceptions as `additionalText="2 changes"` with `additionalTextState="Information"`; the owner with `icon="locked"`.
  - Selection lives in the URL (`?tab=users&who=role:member` / `who=<memberId>`), default `role:member`.
- **Narrow (`useViewportRange()` is `Phone` or `Tablet`):** the left pane becomes one `Select` above the matrix with the same entries ("Member — preset", "Miren · Member"); the matrix takes the full width.
- **Right pane header** (top to bottom, 0.75rem gaps):
  1. `Title level="H5"`: "Member — preset" or the person's name, with their email as label-coloured `Text` beside it.
  2. Role: for the owner caller on a non-owner user, a `Select` (Admin / Member) calling `access.setRole`; else `Text`.
  3. "This role includes:" `Label` + `Text` joining `AREA_TEXT[ROLE_AREAS[role]]` — read-only.
  4. A `Toolbar` (`design="Transparent"`): search `Input type="Search"` (flex 1, "Search SAP record types"); "Everything else:" `Label` + the fallback's `SegmentedButton` (preset view only); preset view: `Text` "3 users have exceptions" + `Button design="Transparent"` "Clear exceptions" (calls `resetUsers` with those ids, after `promptNote`-style confirm from `@confire/ui/confirm.ts`); user view: `Button design="Transparent" icon="reset"` "Reset to role" (disabled with no exceptions).
  5. Read-only `MessageStrip design="Information" hideCloseButton` when the selection cannot be edited by this caller: owner ("The owner always has full access to SAP."), an admin/Admin preset for a non-owner caller ("Only the owner changes an admin's access.").
  6. `entities === null`: `MessageStrip design="Information"` "SAP's list of record types isn't available yet (Settings → SAP agent). Until it is, only "Everything else" can be set." and no table.
- **Matrix** — `AnalyticalTable` with `isTreeTable`, `subRowsKey="subRows"`, `selectionMode="None"`, `sortable={false}`, `visibleRowCountMode="AutoWithEmptyRows"`, `reactTableOptions={{ getRowId: (r) => r.id, autoResetExpanded: false, autoResetSortBy: false, autoResetFilters: false }}` (memoized; Review Focus 1), `withRowHighlight` with a memoized `highlightField` → `"Information"` on a changed user row, else `"None"` (user's answer: highlight plus the word).
  - Columns: **Record type** (label; on a changed row followed by an `ObjectStatus state="Information"` "Changed"; group rows bold with the count "(27)"), **SAP name** (`name`, label colour; on group rows the summary "12 write · 15 read · 0 none"), **From role** (user view only: the preset's level as label-coloured text), **Access** (`width` fits three segments, ~15rem).
  - Access cell: `SegmentedButton itemsFitContent` with None / Read / Write `SegmentedButtonItem`s, Write only when `writable` (on a group: when any child is). Remount by `key={id + level}` after every answer (the codebase's known UI5 quirk: UI5 keeps the clicked item selected and React never rewrites an unchanged `selected`). Entity rows: `selectionMode` default Single. Group rows: `selectionMode="Multiple"` with every item unselected when `level === "mixed"`, the clicked item read from its own `onClick` (`data-level`), applying `setLevel` to every child. User view, changed row: a trailing `Button design="Transparent" icon="reset"` tooltip "Use the role's level".
  - Disabled (`disabled` on every item) while a save is pending and when read-only.
  - Search filters `treeOf`'s output (label or name contains, case-insensitive; a group with hits keeps only them and is expanded: key the table by `search ? "q:" + search : "all"` and pass `reactTableOptions.initialState.expanded` for the hit groups). Empty result: the table's `noDataText` "No SAP record type matches".
- **Saving:** each change sends the whole document (`saveRole` / `saveUser`), one in flight, drawn from `mutation.variables` while pending (the pattern `SapEntitiesCard` used), answer written with `setQueryData(orpc.access.get.queryKey(), …)`, `toast("Saved")`. A refusal: `MessageStrip design="Negative"` at the top of the block with the server's message. Saving a role also invalidates `meQuery` (one's own nav may change on the next load).

- [ ] **Step 1: Failing test** `accessTree.test.ts`:
  - `treeOf` groups in `ENTITY_GROUPS` order; a group whose children are all `read` has `level: "read"`, one with `read` and `write` children `"mixed"`; summary counts right.
  - user view: an entity whose user level differs from the preset is `changed: true` with `base` the preset's level.
  - `setLevel(doc, ["Quotations","Activities"], "write", () => "read")` → `{ Quotations: "write" }` (Activities clamped to read = inherited, so removed).
  - `setLevel({ Orders: "none" }, ["Orders"], "read", () => "read")` → `{}`.
  - search `"quot"` keeps Sales with Quotations only.
- [ ] **Step 2:** `bun test apps/app/src/components/settings/accessTree.test.ts` → FAIL.
- [ ] **Step 3:** Implement `accessTree.ts`, then `SapMatrix.tsx` and `UsersTab.tsx` per the layout above (load `.claude/skills/impeccable/reference/craft-floor.md` before the UI edit); the i18n part files hold every text above (`SAP_GROUP_<ID>` for the 18 groups, `ROLE_AREA_<AREA>`, the strip and button texts), es/eu translated; wire the tab.
- [ ] **Step 4:** test PASS; `bunx tsc -p apps/app/tsconfig.json --noEmit && bun --cwd apps/app build` clean.
- [ ] **Step 5: Browser check** at 1440 px and 800 px, Horizon and Horizon Dark (headless probe, owner and admin logins): Member preset → Banking group to None → one save, toast, every Banking row None, group open afterwards; a user → Orders to Read → row highlighted with "Changed" and a reset icon, users list shows "1 change"; reset → highlight gone; admin login opens the Admin preset read-only with the strip; 800 px shows the Select. Fix what one look shows before looking again; then run impeccable's `audit` on `UsersTab.tsx` and fix its material findings.
- [ ] **Step 6: Commit** `feat(app): Settings → Users`.

---

### Task 10: Docs and the whole gate

**Files:**
- Modify: `CLAUDE.md` (the assistant's SAP tools paragraph: drop "Reads cover every entity set but `ADMIN_ONLY_READS`" and the `assistant_settings.b1Off` / `assertSapOn` sentences, replace with one paragraph on per-user access: rule in `@confire/db/sap-access`, `sap-access.ts` the only writer, `requireSap`/`assertSap`, writes in `prepareWrite`, `me.sap`; Settings description gains the Users tab), `docs/superpowers/specs/2026-11-02-b1-tools-design.md` (one pointer line to the new spec at §5.1), the spec's `Status:` → built.

- [ ] **Step 1:** Edit the docs.
- [ ] **Step 2: Whole gate:** `bunx tsc --noEmit -p` for `packages/{b1,db,ui}`, `apps/{server,app,portal,admin}`; `bun --cwd apps/app build`; `bun --cwd apps/portal build`; `bun test` from the repo root (compare failures with the pre-existing list in memory); `cd apps/agent` untouched.
- [ ] **Step 3: Commit** `docs: per-user SAP access`.
