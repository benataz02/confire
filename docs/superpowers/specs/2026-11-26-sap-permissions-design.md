# Per-user SAP entity permissions

Status: built, 2026-11-27.

## Why

Every SAP call goes through the agent's one service login, so SAP's own user permissions never apply:
**Confire is the only fence** between a staff member and the company's SAP data. Today that fence is
two workspace-wide lists — `assistant_settings.b1Off` (what the assistant and MCP may touch; pages
ignore it) and the hardcoded `ADMIN_ONLY_READS` (HR and security sets, admins only). A manufacturer
needs to say "sales staff see sales and stock, not banking or payroll" per person, and change it for a
whole role at once.

## Goals

- One access level per (user, SAP entity set): **None / Read / Write**. Write implies Read.
- It governs **everything**: the B1 pages, side nav, search, value helps, copy targets, print, reports,
  home tiles, the assistant and MCP. The server is the fence; the UI only hides what would be refused.
- **Role presets** (Admin, Member) are live defaults; a user is the preset plus their own exceptions.
  Changing a preset changes everyone of that role without an exception for that entity.
- The **owner** always has Write on everything. Not editable, not shown as editable.
- Settings shows the entities **grouped** (Sales, Purchasing, Inventory, …) then by entity, with a
  group-level switch.
- **One screen for users and their permissions** (Settings → Users): who is admin or member, what
  each role includes in Confire, and the SAP matrix per role and per user.

## Non-goals

- Field-level or record-level permissions (e.g. "only my customers"). `mine` views stay what they are.
- The portal: clients have their own fence (`portal/doc-fields.ts`, CardCode filters).
- Confire's own background SAP reads: masterdata sync, price lists, open counts' fill, the doc-chain
  walk, `advanceSapSteps`, UDF install. They act for the workspace, not for a user.
- Confire's non-SAP areas (configurations, models, pipelines). The model builder stays admin-only.
- Live push of a permission change to an open browser: the server refuses at once; the nav catches up
  on the next page load (`me` is cached `staleTime: Infinity`).
- Backwards compatibility: `b1Off` and `ADMIN_ONLY_READS` are deleted, not migrated.
- **Staff invitations and removing a member** — later (user, 2026-11-27). Today nothing adds staff; the
  screen lists whoever is a member.
- **Granular Confire areas** (user picked *A*): the model builder, masterdata, pipelines, portal
  invitations, AI usage and Settings stay tied to the role (`adminProcedure`, `useIsAdmin`). The
  screen shows what each role includes, read-only; choosing a person's role is how those are granted.

## Anti-goals

- A permission that only the UI enforces. Any procedure that reads or writes an entity set checks it.
- An admin able to raise their own access (see *Who edits*).
- Blocking a salesperson's normal quote flow by default: the Member preset keeps today's behaviour.

## Approaches considered

1. **Better Auth dynamic access control** (`organizationRole`, `ac` statements, `hasPermission`).
   Rejected: statements are fixed in code at boot but entity sets are per tenant (UDTs, UDOs, Beas, FP
   level); it has roles only — a per-user exception would be a role per user, and multi-roles
   (`"member,x"`) only add, never revoke; `hasPermission` reads the cookie session, which MCP calls
   lack; and `auth.ts` deliberately disables every organization endpoint but create/check-slug.
2. **Copy-once presets** (applying a preset overwrites each user's full matrix). Rejected by the user:
   presets drift, and "ease permission management" means editing one preset, not N users.
3. **Chosen: Confire's own tables, live role presets + per-user overrides, checked in oRPC context
   and middleware.** Better Auth keeps deciding who is owner/admin/member; Confire owns the matrix.

## Design

### The rule (pure, `packages/db/src/sap-access.ts`)

```ts
export type SapLevel = "none" | "read" | "write";
export type SapPreset = { fallback: SapLevel; levels: Record<string, SapLevel> };
export type SapAccess = SapPreset; // a user's resolved access: same shape

/** user override ?? role preset ?? role fallback. Owner: write, always. */
export function resolveAccess(role: string, preset: SapPreset, overrides: Record<string, SapLevel>): SapAccess;
export function levelOf(a: SapAccess, entity: string): SapLevel;   // a.levels[entity] ?? a.fallback
export const canRead = (a, e) => levelOf(a, e) !== "none";
export const canWrite = (a, e) => levelOf(a, e) === "write";
export const WRITABLE: ReadonlySet<string>; // only the Member default's write list: ENTITY_PROFILES' four + DeliveryNotes, Invoices
export const DEFAULT_PRESETS: Record<"admin" | "member", SapPreset>;
```

- `fallback` covers every entity set a preset does not name — including ones SAP adds later.
- `DEFAULT_PRESETS` is the preset when a workspace has no row (no seeding, no backfill):
  - **admin**: `{ fallback: "write" }`. Since 2026-12-02 (user): `{ fallback: "read" }` with Quotations, Orders, BusinessPartners, DeliveryNotes, Invoices, Reclamation `write`.
  - **member**: `{ fallback: "read" }`, the four curated entities + DeliveryNotes/Invoices `write`
    (today's behaviour), and today's `ADMIN_ONLY_READS` list `none`.
- Write is honoured on any set, as stored (user, 2026-11-27). ~~Whether Confire writes a set at all is still the curated list~~ — since 2026-12-02 (user) this rule is the only fence: Write on a set lets Confire write it (b1-tools spec §5.4).
- It lives in `@confire/db` beside `pipeline`, so the server and the app read one rule.
- Tested (`sap-access.test.ts`): precedence, owner, fallback, Write on any set.

### Data (`packages/db/src/schema/sap-access.ts`, one migration)

```
sap_access_role   tenant_id text, role text ('admin'|'member'), fallback text, levels jsonb,
                  updated_at — PK (tenant_id, role)
sap_access_user   member_id text PK → member.id ON DELETE CASCADE, tenant_id text,
                  levels jsonb (exceptions only), updated_at
```

- jsonb documents loaded and saved whole (the repo's convention for configuration objects).
- Keyed on `member.id`, so removing someone from the workspace drops their exceptions; a role change
  keeps them (they are that person's exceptions).
- Drop `assistant_settings.b1_off`.
- `apps/server/src/access/sap-access.ts` is the only reader/writer of both tables.

### Enforcement (oRPC v2)

- `userProcedure` (`orpc/base.ts`) adds `sapAccess: () => Promise<SapAccess>` to the context: lazy and
  memoized per call, so a procedure that never touches SAP costs nothing and one that checks several
  sets costs one read (role row + member's override row, one query joined on `member`).
- **`requireSap(level)`** — a middleware with typed input, placed after `.input` so the entity is
  validated, adapted per procedure: `.use(requireSap("read").adaptInput((i) => i.entity))`.
- **`assertSap(context, level, ...entities)`** — the same check for entities known only inside a
  handler. Refusal: `FORBIDDEN`, `t("ENTITY_FORBIDDEN", names)`, naming every refused set at once.

| Procedure | Check |
|---|---|
| `entities.metadata/rows/one/neighbor/print` | read `entity` (middleware) |
| `entities.update/create/close` | write `entity` (middleware) |
| `entities.copyDraft/copy`, `b1.copy` | read source + write target |
| `b1.find` | lists only readable sets |
| `b1.schema/read` | read; `b1.write` write |
| `b1.post` | re-checks the proposal's entities (read source, write target) |
| `reports.set/run` | read on every set the definition names; `reports.tiles` hides a tile whose sets are not all readable |
| `masterdata.entities` (filters), `fields`, `queryPage` (b1 target) | read — admins can be restricted |
| `configs.quoteDraft/createQuote` (staff and requests) | write Quotations |
| `home` open-count tiles | only readable sets are answered |

- `assertSapOn`, `fromAi`'s SAP use, `sapOff`, `ADMIN_ONLY_READS`, `assertReadable`, `readableBy` are
  deleted. The assistant and MCP need nothing of their own: their tools call the procedures as the user.
- The Quotations→Orders copy's item creation (`duplicateItem`) is part of the copy: Orders write is
  enough; it does not also need Items write.

### Groups (`packages/b1/src/entity-groups.ts`)

- `entityGroup(ref: Pick<B1EntityRef, "name" | "entityClass">): EntityGroup` — pure, not stored in the
  SAP cache (so cached `entity_list` entries need no refill).
- Data copied from SAP's map in `b1-mcp-server/src/tools/b1-category-mappings.ts` (FP2608), each
  entity in **one** group: the first category it appears under in SAP's order (so BusinessPartners →
  Business partners, not Master data; SalesOpportunities → Sales, not CRM).
- Groups: Sales, Purchasing, Business partners, Inventory, Production, Finance, Banking, Service, CRM,
  HR, Master data, Reporting, Administration (SAP's system + customization + ui), Localization,
  User-defined tables (`udt`), User-defined objects (`udo`), Beas (`BEAS_ENTITIES`), Other (anything
  unmapped). Labels are i18n keys (`SAP_GROUP_<ID>`), en/es/eu.

### Who edits (adminProcedure, `orpc/routers/access.ts`)

- `access.get` → both presets (stored or default), staff members (`staffOf`: id, name, email, role,
  `member.id`, exception count) and the entity list (B1's cached list + Beas' sets, each with group).
- `access.saveRole({ role, fallback, levels })` — `admin` only by the **owner**.
- `access.saveUser({ memberId, levels })` — the target must be staff of this tenant; an owner target is
  refused; an admin target (the caller included) only by the owner.
- `access.setRole({ memberId, role: "admin" | "member" })` — **owner only** (it makes or unmakes an
  admin); never on the owner's row. Writes `member.role` directly (Better Auth's
  `update-member-role` stays disabled), and keeps the member's SAP exceptions.
- `access.resetUsers({ memberIds })` — clears exceptions (one user's "Reset to role", or the preset
  page's "Clear exceptions of N users"); same rules.
- Each save validates every entry (known level) and answers `access.get`.
- An admin may edit the Member preset beyond their own access: admins own the Member preset, so this is
  deliberate — the owner restricts admins, not what admins hand members.
- `me` answers the caller's resolved `sap: SapAccess` (sessionProcedure resolves it itself).

### UI — Settings → Users (`?tab=users`, admin-only)

The Assistant tab loses `SapEntitiesCard`. A new tab, master–detail inside one `Block`. Selecting a
user shows, above the matrix, their role (a `Select` Admin/Member for the owner, text otherwise) and a
read-only "This role includes" line listing the Confire areas of that role (from one `ROLE_AREAS`
constant the nav also reads, so the two cannot drift). Selecting a role shows the same line for it.

```
┌ Permissions ─────────────────────────────────────────────────────────────────┐
│ Roles                │ Member — preset                    [🔍 Search       ] │
│  🔒 Owner  Full      │ Everything else: (None|●Read|Write)                     │
│  Admin               │ 3 users have exceptions  [Clear exceptions]             │
│ ●Member              │─────────────────────────────────────────────────────────│
│ Users                │ ▾ Sales            12/27 write   (None|Read|Write)  ◐   │
│  Ana  · Owner  🔒    │     Quotations      Quotations   (None|Read|●Write)     │
│  Jon  · Admin        │     Orders          Orders       (None|Read|●Write)     │
│  Miren · Member  ²   │     Activities      Activities   (None|●Read|Write)     │
│  …                   │ ▸ Purchasing       0/18          (None|●Read|Write)     │
│                      │ ▸ HR               none          (●None|Read|Write)     │
└──────────────────────┴─────────────────────────────────────────────────────────┘
User view adds a "From role" column (the preset's level, muted) and, on an exception, a
reset icon; header actions "Reset to role". Owner and (for an admin caller) admins open read-only.
```

- Left: UI5 `List` with two `ListItemGroup`s (Roles, Users); a user's description is their role, a
  counter their exception count.
- Right: `AnalyticalTable` with `isTreeTable` (virtualized: ~360 B1 sets + UDTs/UDOs), group rows with
  `subRows`; the Access cell a `SegmentedButton` (None / Read / Write on every row); a group row's button
  shows no selection when mixed and sets every child. Search filters the tree data itself (tree tables
  have no global filter).
- Saves on change, like the other Settings blocks (one in flight, toast); each save sends the whole
  document. Errors as the block's `MessageStrip`.
- The SAP entity list comes from the cached list; if SAP was never reachable, a strip says so and only
  "Everything else" is editable.

### App, after `me.sap`

- Side nav, global search, home tiles: B1 features filtered by `canRead`.
- `/b1/$entity` and `/b1/$entity/$key` `beforeLoad`: none → the not-found page.
- Object Page: Edit/Create/Close hidden without `canWrite`; *Copy to* lists only writable targets;
  the configurator's *Review and post* and the Configurations list's *Copy to → Quotation* need
  Quotations write.
- A value help on a set the user cannot read stays a plain input (the server refuses the help).

## Tests

- `sap-access.test.ts` (pure rule).
- Router: member with `none` on Orders → `entities.rows`, `b1.read`, `reports.run` FORBIDDEN;
  `b1.find` omits it; owner always passes; admin `saveRole("admin")` and `saveUser(<admin>)` FORBIDDEN,
  owner allowed; owner target refused; deleting a member drops its row.
- Existing tests over `b1Off` / `ADMIN_ONLY_READS` rewritten to the new rule.

## Docs

CLAUDE.md (the assistant's SAP tools paragraph, "Reads cover every entity set but ADMIN_ONLY_READS",
Settings description), b1-tools spec pointer to this one.

## Calls made (not discussed — check these)

1. Levels None/Read/Write. Write can be set on any entity set from the screen (user, 2026-11-27); since 2026-12-02 it is the only answer to whether Confire writes a set.
2. Member default keeps today's behaviour (read all, write the curated four + copy targets, HR/security none).
3. A schema read needs Read (today HR schemas are readable to all).
4. Copy to Orders creating items needs Orders write only, not Items write.
5. ~~Customer value help follows BusinessPartners Read~~ — **user: every staff member may pick a
   customer.** `entities.rows` on BusinessPartners passes without Read when the query is the
   customer help's own shape: `CardType eq cCustomer` among its filters and `select` ⊆ {CardCode,
   CardName, City} (the probe included). Anything wider needs Read. The BP link beside the field
   still follows Read.
6. Exceptions survive a role change; removed with the membership.
7. Save on change (no Save button), whole document per save.
8. Background/system SAP reads are exempt.
9. Changing a role is owner-only; removing a member waits for staff invitations.
10. The tab is named Users (it is where a person's role and access live), not Permissions.
