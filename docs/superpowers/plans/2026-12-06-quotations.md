# Quotations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the configuration-as-record model with the quotation as Confire's one record for
sales work: one form (header + item, new-item and configured-block lines) for staff and portal, a
draft in Confire until posted, SAP's quotation after, one lifecycle, the SAP sales employee as
assignee.

**Architecture:** A new `quotation` table carries step, timeline, files and the SAP link; a
configuration becomes a block's content (`configuration.quotation_id`). Drafts are a jsonb
document validated by zod; posting expands blocks through the existing `buildQuoteLines` and writes
through `entity-write.ts`. Every SAP quotation appears in one list, with Confire's side created
lazily. One pure lifecycle in `@confire/db/lifecycle`; `lifecycle.ts` stays the only step writer.

**Tech Stack:** Bun, TypeScript, Drizzle + Postgres 17, oRPC v2 (load the `orpc` skill before
touching procedures), zod, React 19 + UI5 Web Components React, TanStack Router/Query, SAP B1
Service Layer through the agent.

**Spec:** `docs/superpowers/specs/2026-12-06-quotations-design.md`

## Global Constraints

- Big bang, no backward compatibility: no redirects from `/configurations`, `/requests`,
  `/projects`; no data migration; old notification type ids are not kept.
- One branch `quotations`, merged once (a commit on `main` deploys).
- **Never `bun run db:push`** during this work (the dev `confire` DB is shared with the user's
  live stack). Use `bun run db:test` after every schema change; ship migrations via
  `bun run db:generate`.
- Never start `bun run dev` or a second Vite; the user runs the stack.
- Type-check per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for
  `packages/{b1,config-engine,db,ui}`, `apps/{server,app,portal,admin}`. `bun test` from the root.
- Imports use explicit `.ts`; `import type` for types; env read with `||`.
- oRPC v2: no `ORPCError.status`; error codes only.
- Texts in en, es, eu; Basque without hyphenated compounds; es "Ofertas", eu "Eskaintzak".
- Single writers after this work: `quotation.step`, `quotation.client_private`, `quotation_event`,
  `quotation_file` → `lifecycle/lifecycle.ts`; `quotation` (draft, list fields), `configuration`
  rows' create/remove → `quotations/drafts.ts`; configuration content → `configurator/`
  procedures; SAP quotation writes → `quotations/post.ts` through `entity-write.ts`.
- Every SAP read page-capped (no `readAll`); ETag on updates (412 → `CONFLICT`), `U_CF_Key` on
  creates.
- Comments explain why; `// ponytail:` / `shortcut:` comments for known limits.

## Review Focus

1. **Portal fence on SAP-made quotations**: a customer opening another company's DocEntry gets
   NOT_FOUND, from a live SAP read, never from the mirrored list fields. Test in Task 10.
2. **SAP down while drafting**: get / patch / addBlock / calculate on a draft make no SAP call and
   succeed with the agent stopped. Test in Task 6.
3. **Crafted portal submit**: a line whose ItemCode is not in the company's ordered-before (or is
   another company's item) is refused naming the line. Test in Task 10.
4. **Block rewrite after posting keeps everything else**: plain lines and other blocks come back by
   `LineNum`; an edit made in the SAP client between read and write is a `CONFLICT`. Test in
   Task 7.
5. **Lazy side race**: two first writes on the same SAP-made quotation create one Confire side.
   Test in Task 8.

---

### Task 1: Branch and the items table

**Files:**
- Merge: branch `items-table-mandatory` (commit `aa7cc4b`)

- [ ] **Step 1: Create the branch from `main`**

Run: `git switch -c quotations main`
Expected: `Switched to a new branch 'quotations'`. The working tree's unrelated changes
(`.gitignore`, `webcomponents-react.eu.properties`, `.refactor`) stay uncommitted and untouched.

- [ ] **Step 2: Merge the items-table branch**

Run: `git merge --no-ff items-table-mandatory -m "merge: items table mandatory (quotations spec §5.11)"`
Expected: clean merge.

- [ ] **Step 3: Verify**

Run: `bun run db:test && bun test apps/server/src/configurator packages/config-engine`
Expected: PASS (the branch's own tests).

---

### Task 2: One lifecycle (`@confire/db/lifecycle`)

**Files:**
- Modify: `packages/db/src/lifecycle.ts`
- Test: `packages/db/src/lifecycle.test.ts` (rewrite)

**Interfaces:**
- Produces:
  - `type StepKey = "draft" | "quoted" | "accepted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation" | "declined"`
  - `const LIFECYCLE: readonly Step[]` in that order (`declined` last, outcome `lost`)
  - `type Lifecycle = { steps: Step[] }`; `lifecycleOf(o: { beas: boolean; at?: string }): Lifecycle`
  - `type QuotationState = { step: string; clientPrivate: boolean; fromPortal: boolean; posted: boolean; entered: { by: "staff" | "client" | "sap"; from: string; since?: boolean } | null; submitted: { since: boolean } | null }`
  - `movesFor(lc, s: QuotationState, actor: Turn): { to: StepKey; kind: MoveKind }[]`,
    `allowedMove(lc, s, actor, to): boolean`
  - `canSubmit(s: QuotationState, actor: Turn): boolean`, `canWithdraw(s: QuotationState, actor: Turn): boolean`
  - `canEdit(lc, s: Pick<QuotationState, "step" | "clientPrivate">, actor: Turn): boolean`
  - `fixedTarget`, `stepInfo`, `stepState`, `stepColor`, `journeyOf(lc, s)` keep their names on
    the one lifecycle
- Removed: `LifecycleKind`, `LIFECYCLES`, `kindOf`, `ConfigState`, `TRANSITIONS` as a record
  (becomes `TRANSITIONS: readonly Transition[]`), step keys `submitted`, `in_review`, `lost`.

- [ ] **Step 1: Write the failing tests**

```ts
test("one lifecycle, draft first, declined last", () => {
  expect(LIFECYCLE.map((s) => s.key)).toEqual(
    ["draft", "quoted", "accepted", "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
});
test("draft is the customer's while private, staff's otherwise", () => {
  const lc = lifecycleOf({ beas: true });
  expect(canEdit(lc, { step: "draft", clientPrivate: true }, "client")).toBe(true);
  expect(canEdit(lc, { step: "draft", clientPrivate: true }, "staff")).toBe(false);
  expect(canEdit(lc, { step: "draft", clientPrivate: false }, "staff")).toBe(true);
  expect(canEdit(lc, { step: "draft", clientPrivate: false }, "client")).toBe(false);
  expect(canEdit(lc, { step: "quoted", clientPrivate: false }, "staff")).toBe(false);
});
test("submit and withdraw", () => {
  const s = { step: "draft", clientPrivate: true, fromPortal: true, posted: false, entered: null, submitted: null };
  expect(canSubmit(s, "client")).toBe(true);
  expect(canSubmit(s, "staff")).toBe(false);
  const sent = { ...s, clientPrivate: false, submitted: { since: false } };
  expect(canWithdraw(sent, "client")).toBe(true);
  expect(canWithdraw({ ...sent, submitted: { since: true } }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, posted: true }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, fromPortal: false }, "client")).toBe(false);
});
test("the customer answers a quoted quotation; staff reopen it", () => {
  const lc = lifecycleOf({ beas: false });
  const q = { step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null };
  expect(movesFor(lc, q, "client").map((m) => m.to).sort()).toEqual(["accepted", "draft"]);
  expect(movesFor(lc, q, "staff").map((m) => m.to)).toEqual(["draft", "accepted", "declined"]);
});
test("Beas steps only with Beas, kept when standing on one", () => {
  expect(lifecycleOf({ beas: false }).steps.some((s) => s.key === "in_production")).toBe(false);
  expect(lifecycleOf({ beas: false, at: "in_production" }).steps.some((s) => s.key === "in_production")).toBe(true);
});
test("journey labels and next", () => {
  const lc = lifecycleOf({ beas: false });
  const base = { clientPrivate: false, fromPortal: true, posted: false, entered: null, submitted: null };
  expect(journeyOf(lc, { ...base, step: "draft", clientPrivate: true }).next).toBe("finish");
  expect(journeyOf(lc, { ...base, step: "draft" }).next).toBe("review");
  expect(journeyOf(lc, { ...base, step: "quoted", posted: true }).next).toBe("answer");
  expect(journeyOf(lc, { ...base, step: "draft" }).labels.map((s) => s.key))
    .toEqual(["draft", "quoted", "accepted", "ordered", "delivered", "invoiced"]);
});
```

Keep and adapt the existing `fixedTarget`, `stepState`, `stepColor` and reclamation-overlay tests
to the one lifecycle (`lost` → `declined`).

- [ ] **Step 2: Run, expect failure**

Run: `bun test packages/db/src/lifecycle.test.ts`
Expected: FAIL (`LIFECYCLE` not exported).

- [ ] **Step 3: Implement in `packages/db/src/lifecycle.ts`**

`draft` is `custom("draft", "staff")`; `quoted` fixed with turn `client`; `accepted` and
`declined` staff customs. `TRANSITIONS` = `staffMoves(LIFECYCLE)` plus client
`{ quoted → accepted, forward }` and `{ quoted → draft, back }`. `canEdit` ignores `Step.turn` on
`draft` and uses `clientPrivate ? "client" : "staff"`. `canWithdraw` = client, `draft`, not
private, `fromPortal`, not `posted`, `submitted` set with `since: false`. `journeyOf` `next`:
`finish` on a private draft, `review` on a staff-visible draft, `answer` on `quoted`, then as today.

- [ ] **Step 4: Run, expect pass**

Run: `bun test packages/db/src/lifecycle.test.ts && bunx tsc -p packages/db/tsconfig.json --noEmit`
Expected: PASS; tsc clean for `packages/db` (other projects break until later tasks).

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/lifecycle.ts packages/db/src/lifecycle.test.ts
git commit -m "feat(lifecycle): one quotation lifecycle; draft is every unposted quotation"
```

---

### Task 3: Schema, migrations and the test harness

**Files:**
- Create: `packages/db/src/schema/quotation.ts`
- Modify: `packages/db/src/schema/configurator.ts` (configuration columns; event/file tables
  removed from here), `packages/db/src/schema/crm.ts` (`dealQuotation`),
  `packages/db/src/schema/index.ts` (re-export), `packages/db/src/schema/assistant.ts` (unchanged
  FK; verify it still points at `configuration`)
- Create: `packages/db/drizzle/0040_*.sql`, `packages/db/drizzle/0041_*.sql` (generated, then
  hand-edited as below)
- Modify: `apps/server/test/harness.ts`
- Test: `packages/db/src/schema/quotation.test.ts`

**Interfaces:**
- Produces (from `@confire/db`):
  - `quotation` table: `id uuid pk`, `tenantId text`, `fromPortal boolean not null default false`,
    `draft jsonb $type<QuotationDraft>()` (nullable), `clientPrivate boolean not null default false`,
    `cardCode text`, `cardName text`, `salesPersonCode integer`, `docNum integer`,
    `docTotal numeric(18,4)`, `currency text`, `step text not null`, `stepAt timestamptz not null default now()`,
    `b1DocEntry integer`, `b1Company text`, `quotedAt timestamptz`, `sapStepAt date (string)`,
    `createdBy text` (nullable: a lazily created side may come from a SAP read), `createdAt`, `updatedAt`.
    Indexes: `(tenantId, step)`, `(tenantId, cardCode)`, unique `(tenantId, b1Company, b1DocEntry)`
    where `b1DocEntry is not null`.
  - `quotationEvent` (columns of today's `configuration_event`, `quotationId` cascade, plus
    `configurationId uuid` nullable, references `configuration.id` on delete set null),
    `QUOTATION_EVENT_KINDS = ["created","moved","submitted","withdrawn","revised","comment","file","document_sent"]`
  - `quotationFile` (today's `configuration_file` columns with `quotationId` nullable cascade;
    null = branding logo)
  - `configuration`: `+ quotationId uuid not null references quotation.id on delete cascade`;
    `- customer, step, stepAt, clientPrivate, portalCardCode, assigneeId, b1DocEntry, b1Company, quotedAt, sapStepAt`;
    index `(quotationId)`
  - `dealQuotation` (`tenantId`, `dealId` cascade, `quotationId` cascade, pk `quotationId`)
  - zod and types:

```ts
export const QuotationHeaderZ = z.object({
  CardCode: z.string().min(1).max(15).optional(),
  CardName: z.string().max(100).optional(),
  DocDate: z.iso.date().optional(),
  DocDueDate: z.iso.date().optional(),
  Comments: z.string().max(254).optional(),
  SalesPersonCode: z.number().int().optional(),
  DocCurrency: z.string().max(3).optional(),
  NumAtCard: z.string().max(100).optional(),
}).strict();
export const PortalHeaderZ = QuotationHeaderZ.pick({ NumAtCard: true, Comments: true });
export const DraftLineZ = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("item"), ItemCode: z.string().min(1).max(50), ItemDescription: z.string().max(100), Quantity: z.number().positive(), UnitPrice: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal("new"), ItemDescription: z.string().min(1).max(100), Quantity: z.number().positive(), code: z.string().max(50).optional(), UnitPrice: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal("block"), configId: z.uuid() }).strict(),
]);
export const QuotationDraftZ = z.object({ header: QuotationHeaderZ, lines: z.array(DraftLineZ).max(500) });
export type QuotationDraft = z.infer<typeof QuotationDraftZ>;
export type DraftLine = z.infer<typeof DraftLineZ>;
export type BlockLine = { ItemCode: string; ItemDescription: string; Quantity: number; UnitPrice: number | null; LineTotal: number | null; alternative: boolean };
export type ViewLine =
  | { kind: "item" | "new"; lineNum: number | null; ItemCode: string | null; ItemDescription: string; Quantity: number; UnitPrice: number | null; LineTotal: number | null; code: string | null }
  | { kind: "block"; configId: string; name: string; modelId: string; calculated: boolean; lines: BlockLine[] };
```

  Moved from `configurator.ts` to `quotation.ts`: `MoveRef`, `QuotedPayload`, `SapStepPayload`,
  `DocumentSentPayload`, `PortalPrice`, `RevisionDiff`, renamed `ProjectEventPayload` →
  `QuotationEventPayload`; frozen `inputs` / `prices` become `Record<string, ProjectInputs>` /
  `Record<string, PortalPrice[]>` keyed by configuration id. `assigned` payload removed.
- Harness (`apps/server/test/harness.ts`), replacing `placed` and `asRequest`:
  - `makeQuotation(tenantId: string, o?: { fromPortal?: boolean; cardCode?: string; step?: string; clientPrivate?: boolean; lines?: DraftLine[]; b1DocEntry?: number; b1Company?: string; salesPersonCode?: number; createdBy?: string }): Promise<{ id: string }>`
    (inserts a row directly; `draft` = `{ header: { CardCode: cardCode }, lines }` unless posted)
  - `makeBlock(tenantId: string, quotationId: string, modelId: string, o?: Partial<typeof configuration.$inferInsert>): Promise<{ configId: string }>`
    (inserts the configuration and appends its `{ kind: "block" }` line to the draft)

- [ ] **Step 1: Write the failing schema test**

```ts
test("a draft line is item, new or block", () => {
  expect(DraftLineZ.safeParse({ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }).success).toBe(true);
  expect(DraftLineZ.safeParse({ kind: "item", ItemCode: "BI-120", ItemDescription: "x", Quantity: 0 }).success).toBe(false);
  expect(DraftLineZ.safeParse({ kind: "new", ItemDescription: "", Quantity: 1 }).success).toBe(false);
  expect(DraftLineZ.safeParse({ kind: "block", configId: "not-a-uuid" }).success).toBe(false);
});
test("the portal edits its reference and comments only", () => {
  expect(PortalHeaderZ.safeParse({ CardCode: "C2" }).success).toBe(false);
  expect(PortalHeaderZ.safeParse({ NumAtCard: "PO-8812" }).success).toBe(true);
});
```

- [ ] **Step 2: Run, expect failure**

Run: `bun test packages/db/src/schema/quotation.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Write the schema files and re-export them**

- [ ] **Step 4: Generate migration A (additions only)**

Temporarily keep the old columns and tables in the schema (comment out their removal) so the diff
has no drops, then run `bun run db:generate`. Expected: one new file `0040_*.sql` with
`CREATE TABLE "quotation"`, `"quotation_event"`, `"quotation_file"`, `"deal_quotation"` and
`ALTER TABLE "configuration" ADD COLUMN "quotation_id"`. Hand-edit 0040: before the
`ADD COLUMN`, insert

```sql
DELETE FROM "notification";
DELETE FROM "assistant_thread" WHERE "configuration_id" IS NOT NULL;
DELETE FROM "configuration";
```

and after `quotation_file` exists, before anything drops `configuration_file`:

```sql
INSERT INTO "quotation_file" ("id","tenant_id","quotation_id","event_id","name","mime","size","data","uploaded_by","visibility","created_at")
SELECT "id","tenant_id",NULL,NULL,"name","mime","size","data","uploaded_by","visibility","created_at"
FROM "configuration_file" WHERE "configuration_id" IS NULL;
```

(The branding logo rows are the only files kept. `DELETE FROM notification` is deliberate: no
old type id survives.)

- [ ] **Step 5: Generate migration B (drops only)**

Remove the old columns and tables from the schema for real; run `bun run db:generate`. Expected:
`0041_*.sql` with `DROP TABLE "configuration_event"`, `"configuration_file"`,
`"deal_configuration"` and the `configuration` column drops, and no rename prompt (nothing is
added in this diff).

- [ ] **Step 6: Port the harness**

Replace `placed` / `asRequest` with `makeQuotation` / `makeBlock`; `TEST_ITEMS` and `TEST_MODEL`
stay.

- [ ] **Step 7: Verify**

Run: `bun run db:test && bun test packages/db/src/schema/quotation.test.ts && bunx tsc -p packages/db/tsconfig.json --noEmit`
Expected: PASS; `confire_test` migrated through 0041. Server tests are expected to fail until
Task 4–12 port them.

- [ ] **Step 8: Commit**

```bash
git add packages/db apps/server/test/harness.ts
git commit -m "feat(db): quotation record; a configuration is a block of one quotation"
```

---

### Task 4: `lifecycle.ts` on the quotation

**Files:**
- Modify: `apps/server/src/lifecycle/lifecycle.ts`, `apps/server/src/lifecycle/lifecycle-sql.ts`
- Test: `apps/server/src/lifecycle/lifecycle.test.ts` (new; absorbs the lifecycle cases of
  `configurator/config-process.test.ts`, `portal/portal-projects.test.ts`,
  `lifecycle/migrate-lifecycle.test.ts`, which is deleted)

**Interfaces:**
- Consumes: Task 2's pure rules; Task 3's tables.
- Produces (all keyed by `quotationId`):
  - `type Actor = { userId: string; side: Side; cardCode?: string }` (unchanged)
  - `staffVisible` (SQL: `quotation.client_private = false`), `stepIs(step)`
  - `lifecycleFor(q: DbOrTx, tenantId: string, row: { step: string }): Promise<Lifecycle>`
  - `stateOf(q: DbOrTx, row: QuotationRow): Promise<QuotationState>`
  - `createQuotation(tenantId: string, actor: Actor, values: { fromPortal: boolean; draft: QuotationDraft; cardCode?: string | null; salesPersonCode?: number | null }, via?: "assistant" | "mcp", q?: Tx): Promise<{ id: string }>`
    (row at `draft`, `clientPrivate = fromPortal && actor.side === "external"`, `created` event)
  - `type ListFields = { cardCode: string | null; cardName: string | null; salesPersonCode: number | null; docNum: number | null; docTotal: string | null; currency: string | null }`
    and `listFieldsOf(header: Record<string, unknown>): ListFields` (from a draft header or a SAP
    quotation row)
  - `adoptPosted(tenantId: string, company: string, docEntry: number, list: ListFields, userId: string | null): Promise<string>`
    (the lazy side: insert at `quoted` on conflict do nothing, then select; one `created` event
    only for the inserting call)
  - `move(tenantId, quotationId, to, actor, o?: { note?: string | null; payload?: (row) => Record<string, unknown> })`
  - `submit(tenantId, quotationId, actor, o: { expectUpdatedAt: Date; prices?: Record<string, PortalPrice[]> }): Promise<{ eventId: string }>`
    (freezes every block's inputs in the `submitted` payload; refuses `CONFLICT` with
    `CONFIG_CHANGED_WHILE_CHECKING` when `updatedAt` moved)
  - `withdraw(tenantId, quotationId, actor): Promise<{ eventId: string }>`
  - `enterFixed(tenantId, quotationId, key, doc: SapStepPayload | QuotedPayload, userId, set?: Partial<Pick<Quotation, "b1DocEntry" | "b1Company" | "quotedAt" | "draft"> & ListFields>): Promise<boolean>`
  - `assertWritable(tenantId, quotationId, actor, q?): Promise<{ step: string; posted: boolean; fromPortal: boolean }>`
  - `addComment`, `addFile`, `addDocumentSent`, `quotationFileFor(tenantId, fileId, actor)`
    (same contracts, quotation-keyed)
  - Fence: external actors see a row when `fromPortal && draft.header.CardCode === actor.cardCode`
    (drafts) or, posted, only through `portal/orpc/quotations.ts`' live SAP check (Task 10);
    `lifecycle.ts`' `fenced` takes an optional `cardCode` the caller proved.
  - Removed: `assign`, `createConfiguration`, `revise` per configuration (now per block inside
    `enterFixed(quoted)` and `move` to the customer's turn).
  - `lifecycle-sql.ts`: `stepFields()`, `stepViewOf(r: { step: string })`, `perStepSql` on the one
    lifecycle; `staffEditable` removed (callers use `canEdit`).

- [ ] **Step 1: Write the failing tests** (`apps/server/src/lifecycle/lifecycle.test.ts`)

```ts
test("a portal draft is private until submitted, then staff's", async () => {
  const { tenantId } = await makeTenant();
  const client = { userId: "u1", side: "external" as const, cardCode: "C1" };
  const { id } = await createQuotation(tenantId, client, { fromPortal: true, draft: { header: { CardCode: "C1" }, lines: [] }, cardCode: "C1" });
  expect((await row(id)).clientPrivate).toBe(true);
  await expect(assertWritable(tenantId, id, { userId: "s1", side: "internal" })).rejects.toThrow(); // NOT_FOUND for staff
  const { updatedAt } = await row(id);
  await submit(tenantId, id, client, { expectUpdatedAt: updatedAt });
  expect((await row(id)).clientPrivate).toBe(false);
  expect((await assertWritable(tenantId, id, { userId: "s1", side: "internal" })).step).toBe("draft");
});
test("withdraw only right after the submit", async () => { /* submit, then a staff comment, then withdraw → CONFLICT */ });
test("submit refuses a stale page", async () => { /* expectUpdatedAt older than row.updatedAt → CONFLICT CONFIG_CHANGED_WHILE_CHECKING */ });
test("the customer answers: accept is final, changes go back to draft", async () => { /* quoted → accepted; second accept → CONFLICT QUOTE_ALREADY_ANSWERED */ });
test("enterFixed(quoted) freezes every block's inputs and clears the draft", async () => {
  /* makeQuotation + two makeBlock; enterFixed(quoted, { docEntry: 7, ... }, set: { draft: null, b1DocEntry: 7 }) →
     row.draft === null; the moved event's payload.inputs has both configIds */
});
test("adoptPosted is one side per SAP quotation", async () => {
  const { tenantId } = await makeTenant();
  const [a, b] = await Promise.all([adoptPosted(tenantId, "SBO_A", 41, LIST, null), adoptPosted(tenantId, "SBO_A", 41, LIST, null)]);
  expect(a).toBe(b);
  expect(await eventsOf(a, "created")).toHaveLength(1);
});
```

(`row`, `eventsOf`, `LIST` are file-local helpers; fill the commented bodies with the calls they
name.)

- [ ] **Step 2: Run, expect failure**

Run: `bun test apps/server/src/lifecycle/lifecycle.test.ts`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement**

`move` writes `clientPrivate = false` always (a private draft is left only by `submit`), and a
client's `quoted → draft` freezes nothing. `revise` diffs each block against its frozen inputs in
the last `submitted` or `quoted` payload and appends one `revised` event per changed block with
`configurationId` set. `enterFixed` keeps today's `sapStepAt` rules.

- [ ] **Step 4: Run, expect pass**

Run: `bun test apps/server/src/lifecycle/lifecycle.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/lifecycle
git commit -m "feat(lifecycle): the quotation is the subject; submit/withdraw; lazy SAP side"
```

---

### Task 5: Notifications by sales employee

**Files:**
- Modify: `apps/server/src/notifications/notify.ts`, `apps/server/src/notifications/notifications.ts`,
  `apps/server/src/portal/portal-mail.tsx`, `apps/server/src/views/ui-views.ts` (comment only)
- Test: `apps/server/src/notifications/notify.test.ts` (new; absorbs `portal/portal-notify.test.ts`,
  deleted)

**Interfaces:**
- Consumes: Task 4's events (`submitted`, `withdrawn`, `moved`, `comment`, `file`, `document_sent`).
- Produces:
  - `NOTIFICATION_TYPES` ids: staff `quotation.moved` (submitted, answered), `quotation.comment`,
    `quotation.file`, `reclamation.opened`, `client.onboarded`; client `quotation.client.moved`,
    `quotation.client.quoted`, `quotation.client.comment`, `quotation.client.file`,
    `quotation.client.order`, `quotation.client.production`, `quotation.client.delivery`,
    `quotation.client.invoice`; the document-mail type unchanged. `request.assigned` gone.
  - `salesStaff(tenantId: string, salesPersonCode: number | null): Promise<Person[]>`: members
    whose `ui_user_state` `b1:salesPerson.code` equals it; none (or null code) → every eligible
    staff member.
  - Client audience: posted quotations of a portal company notify that company's seats
    (`fromPortal` or not); drafts only when `fromPortal`.

- [ ] **Step 1: Write the failing tests**

```ts
test("a submit tells the quotation's sales employee, else all staff", async () => {
  /* two staff users; user A picks sales employee 5 (setUserState b1:salesPerson {code:5});
     portal draft with SalesPersonCode 5 submitted → bell rows for A only;
     same with SalesPersonCode 9 (nobody) → both A and B */
});
test("a staff-made posted quotation reaches the portal company", async () => {
  /* makeQuotation({ fromPortal: false, cardCode: "C1" }) + seat for C1; enterFixed(quoted) →
     one quotation.client.quoted bell row for the seat */
});
test("a staff draft never notifies the portal", async () => { /* comment on staff draft → no client rows */ });
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/notifications/notify.test.ts` → FAIL.
- [ ] **Step 3: Implement** — `assigneeOrStaff` → `salesStaff`; the quotation's code is
  `quotation.sales_person_code`; mail and bell texts use `quotation` wording (keys in Task 16).
- [ ] **Step 4: Run, expect pass** — same command → PASS; `await notificationsSettled()` in tests.
- [ ] **Step 5: Commit** — `git commit -am "feat(notifications): routed by the quotation's sales employee"`

---

### Task 6: Drafts and blocks (`quotations/drafts.ts`)

**Files:**
- Create: `apps/server/src/quotations/drafts.ts`
- Modify: `apps/server/src/configurator/router.ts` (block content procedures: `get`, `update`,
  `calculate`, `select`, `similar`, `queryPage`, `models` read the block's quotation for
  `assertWritable`; `rows`, `create`, `duplicate`, `move`, `progress`, `progressMany`, `remove`,
  `sync`, `quoteDraft`, `createQuote` deleted), `apps/server/src/configurator/config-patch.ts`,
  `apps/server/src/configurator/config-project.ts`, `apps/server/src/configurator/config-view.ts`
- Test: `apps/server/src/quotations/drafts.test.ts`

**Interfaces:**
- Consumes: `createQuotation`, `assertWritable` (Task 4); `QuotationDraftZ` (Task 3).
- Produces:
  - `createDraft(tenantId: string, actor: Actor, o: { cardCode?: string; fromPortal: boolean }, via?: "assistant" | "mcp"): Promise<{ id: string }>`
    — header `{ CardCode, CardName, SalesPersonCode, DocDate: today, DocDueDate: today + 30 }`;
    `SalesPersonCode` = the BP's (`BusinessPartners.SalesPersonCode`, one read, failure → unset)
    for portal, `salesPersonOf(tenantId, userId)` for staff.
  - `patchDraft(tenantId: string, id: string, actor: Actor, patch: { header?: Partial<QuotationHeader>; lines?: DraftLine[]; expectUpdatedAt: Date }): Promise<{ updatedAt: Date }>`
    — `lines` replaces the array whole; block lines must name configurations of this quotation,
    each once; a block removed from `lines` is refused (use `removeBlock`); list fields rewritten
    from the header in the same UPDATE; portal patches validate with `PortalHeaderZ` and
    `CardCode` never changes on `fromPortal`.
  - `addBlock(tenantId, id, actor, o: { modelId: string; name: string; batches?: number[] }): Promise<{ configId: string }>`
    — one transaction: configuration row + appended `{ kind: "block", configId }`.
  - `removeBlock(tenantId, id, actor, configId)`, `duplicateBlock(tenantId, id, actor, configId): Promise<{ configId: string }>`
  - `deleteDraft(tenantId, id, actor)` — never posted (`b1DocEntry` null); staff may delete a
    staff-visible draft, a customer its private one.
  - `duplicateQuotation(tenantId, id, actor): Promise<{ id: string }>` — a new staff draft with
    the same header (posted: from SAP's header and plain lines, one read) and copies of the blocks.

- [ ] **Step 1: Write the failing tests**

```ts
test("SAP down: a draft is made, edited and given a block", async () => {
  const { tenantId } = await makeTenant();          // no agent connected
  const staff = { userId: (await makeUser("member", tenantId)).userId, side: "internal" as const };
  const { id } = await createDraft(tenantId, staff, { fromPortal: false });
  const { configId } = await addBlock(tenantId, id, staff, { modelId: await testModel(tenantId), name: "Fagor" });
  const { updatedAt } = await quotationRow(id);
  await patchDraft(tenantId, id, staff, { lines: [{ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }, { kind: "block", configId }], expectUpdatedAt: updatedAt });
  expect((await quotationRow(id)).draft!.lines.map((l) => l.kind)).toEqual(["item", "block"]);
});
test("a patch cannot drop or invent a block", async () => { /* lines without the block → BAD_REQUEST; block with a foreign configId → BAD_REQUEST */ });
test("a portal patch cannot change the customer", async () => { /* header { CardCode: "C2" } from external actor → BAD_REQUEST */ });
test("a stale patch is a conflict", async () => { /* expectUpdatedAt older → CONFLICT */ });
test("a posted quotation is not deleted", async () => { /* makeQuotation({ b1DocEntry: 7 }) → deleteDraft → BAD_REQUEST */ });
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/quotations/drafts.test.ts` → FAIL.
- [ ] **Step 3: Implement** `drafts.ts`; retarget the configurator content procedures
  (`assertWritable(tenantId, configuration.quotationId, actor)`), delete the procedures listed.
- [ ] **Step 4: Run, expect pass** — `bun test apps/server/src/quotations apps/server/src/configurator` → PASS
  (port `configurator.test.ts`, `config-process.test.ts`, `configs-rows.test.ts` cases that still
  apply; delete those that test removed procedures).
- [ ] **Step 5: Commit** — `git commit -am "feat(quotations): drafts with item, new-item and configured lines"`

---

### Task 7: Posting and updating (`quotations/post.ts`)

**Files:**
- Create: `apps/server/src/quotations/post.ts`
- Modify: `apps/server/src/configurator/config-quote.ts` (keeps `buildQuoteLines`,
  `effectiveSelection`, `pairMoney` use, `sapItemsOf`, `DEDUP_UDF`, `CONFIG_UDF`; loses
  `quoteDraft`, `createQuote`, `groupOf`, `assertPartial`, `loadQuotable`, merge rules),
  `packages/db/src/schema/sap.ts` (`sapConnection.newItemCode text`, nullable; its migration is
  generated in this task with `bun run db:generate` and `bun run db:test`),
  `apps/server/src/sap/router.ts` (`setNewItemCode`, beside `setPrintEngine`),
  `apps/server/src/entities/doc-copy.ts` (refusal text for a new-item line with no code), the staff
  app's Settings → SAP page (one value-help field over Items)
- Test: `apps/server/src/quotations/post.test.ts` (absorbs `configurator/merged-quote.test.ts`,
  deleted)

**Interfaces:**
- Consumes: `enterFixed` (Task 4), drafts (Task 6), `buildQuoteLines(project, model, lookups, sapItems)`.
- Produces:
  - `quotationCommandId(input: { tenantId: string; quotationId: string; draft: QuotationDraft; blocks: { configId: string; candidates: ConfigCandidate[]; selection: ConfigSelection[]; tables: TableRows }[]; replaces?: number }): string`
  - `buildPayload(tenantId: string, b1: B1Transport, q: Quotation, blocks: ConfigurationRow[]): Promise<{ body: Record<string, unknown>; totals: Map<string, { value: number; cost: number }> }>`
    — header as stored; `item` → `{ ItemCode, ItemDescription, Quantity, UnitPrice? }`; `new` →
    `{ ItemCode: newItemCode, ItemDescription, Quantity, UnitPrice?, U_CF_ItemCode: code? }`
    (refused `BAD_REQUEST NEW_ITEM_NOT_SET` when the workspace has no `newItemCode`); `block` →
    `buildQuoteLines` lines in place (each refusal named with the block's name).
  - `postQuotation(tenantId: string, userId: string, input: { id: string; commandId: string; notify?: boolean }): Promise<{ docEntry: number; docNum: number | null; mail: MailAnswer }>`
    — staff only, `assertWritable` on a staff-visible draft, `CardCode` required
    (`QUOTE_NEEDS_CUSTOMER`), `prepareWrite` Quotations create, `U_CF_Key` check-then-create,
    `enterFixed(quoted, …, set: { draft: null, b1DocEntry, b1Company, quotedAt, list fields })`,
    blocks' `quotedValue` / `quotedCost` / `selection` frozen; mail as today for non-portal
    quotations (`afterPost`).
  - `updateQuotation(tenantId: string, userId: string, input: { id: string; commandId: string; header?: Partial<QuotationHeader>; lines?: { lineNum: number; Quantity?: number; UnitPrice?: number; ItemDescription?: string }[]; add?: DraftLine[] }): Promise<{ docEntry: number; mode: "updated" | "created" }>`
    — on a reopened (`draft`, posted) quotation: reads SAP whole with ETag; plain lines patched
    by `LineNum`; every block's lines replaced by its fresh `buildQuoteLines`; lines not owned by a
    block nor named are sent back as `{ LineNum }`; `B1S-ReplaceCollectionsOnPatch`; 412 →
    `CONFLICT` unless the key is ours; SAP-closed quotation → a new SAP quotation (today's §7.3);
    then `enterFixed(quoted)`.
  - `sapRouter.setNewItemCode({ itemCode: string | null })` (`adminProcedure`): the item must
    exist in SAP (one `Items` read, else `BAD_REQUEST`), stored on `sap_connection.new_item_code`.

- [ ] **Step 1: Write the failing tests** (mock agent: `startMockAgent`, `connectTenant`)

```ts
test("post expands blocks in place and tags them", async () => {
  /* draft: item BI-120 ×200, block (TEST_MODEL, two batches), new item "soporte" (newItemCode GEN-NEW);
     postQuotation → agent received one Quotations POST whose DocumentLines are
     [BI-120, ...block lines with U_CF_Config = configId (second batch dlt_Alternative), GEN-NEW with U_CF_ItemCode];
     row.step === "quoted", row.draft === null, row.b1DocEntry === created DocEntry */
});
test("a lost response is not a second quotation", async () => { /* first POST lands, response dropped by the mock; retry → no second POST, same docEntry */ });
test("no customer, no post", async () => { /* draft without CardCode → BAD_REQUEST QUOTE_NEEDS_CUSTOMER */ });
test("a reopened block rewrite keeps every other line", async () => {
  /* posted quotation with lines 0 (item), 1-2 (block A), 3 (block B); edit block A's inputs; updateQuotation →
     PATCH body DocumentLines = [{LineNum:0},{LineNum:3}, ...A's new lines] with replaceCollections; step back to quoted */
});
test("an edit in the SAP client meanwhile is a conflict", async () => { /* mock bumps the ETag before PATCH → CONFLICT, step stays draft */ });
test("a new-item line without a code cannot be copied to an order", async () => { /* doc-copy part line with empty U_CF_ItemCode on newItemCode → BAD_REQUEST naming the line */ });
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/quotations/post.test.ts` → FAIL.
- [ ] **Step 3: Implement** `post.ts`; trim `config-quote.ts`; add `newItemCode`.
- [ ] **Step 4: Run, expect pass** — same command, plus `bun test apps/server/src/entities` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(quotations): post a draft to SAP; update a reopened quotation"`

---

### Task 8: The walk and the lazy SAP side

**Files:**
- Modify: `apps/server/src/lifecycle/doc-chain.ts`
- Move: `apps/server/src/configurator/config-timeline.ts` → `apps/server/src/quotations/timeline.ts`
  (use `bun scripts/move.ts`)
- Modify: `apps/server/test/mock-agent.ts` (`chainSqlRows` keyed by root)
- Test: `apps/server/src/lifecycle/doc-chain.test.ts`, `apps/server/src/quotations/timeline.test.ts`

**Interfaces:**
- Produces:
  - `quotationChain(b1: ChainTransport, roots: { quotationId: string; docEntry: number }[], o?: { beas?: B1Transport; onBeasFailure?: (e: unknown) => void }): Promise<Map<string, ChainDoc[]>>`
    (replaces `lineChain`; every line of a root is the quotation's; `lineOwners`,
    `QuotationOwners` deleted; `CHAIN_SQL` unchanged unless it filtered on `U_CF_Config`)
  - `advanceSapSteps(tenantId: string, quotationIds: string[]): Promise<void>` (moved, retargeted)
  - `timelineEvents(tenantId, quotationId, actor)`, `quotationDocuments(tenantId, quotationId, actor)`,
    `quotationProgress(tenantId, quotationId, actor): Promise<{ changed: boolean }>`
  - `sideFor(tenantId: string, docEntry: number, userId: string | null): Promise<string>` —
    reads the SAP quotation's list fields (one read), `adoptPosted`, then `advanceSapSteps([id])`
    so it starts at the step its documents reached.

- [ ] **Step 1: Write the failing tests**

```ts
test("an order of any line moves the whole quotation", async () => {
  /* root DocEntry 7 with lines 0..3; an order copying line 3 only → quotationChain(...).get(qid) has the order;
     advanceSapSteps → step "ordered" */
});
test("a SAP-made quotation's side starts where its documents are", async () => {
  /* mock: Quotations 41 (no Confire row) with a delivery descending → sideFor → step "delivered" */
});
test("two first writes, one side", async () => { /* Promise.all([sideFor(t, 41, a), sideFor(t, 41, b)]) → same id, one created event */ });
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/lifecycle/doc-chain.test.ts apps/server/src/quotations/timeline.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — same command → PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(lifecycle): the walk roots at the quotation; SAP-made quotations get a side on demand"`

---

### Task 9: Staff API (`quotations` router) and licenses

**Files:**
- Create: `apps/server/src/quotations/view.ts`, `apps/server/src/quotations/router.ts`
- Modify: `apps/server/src/orpc/router.ts` (`quotations: quotationsRouter`; remove `requests`,
  `timeline`), `apps/server/src/orpc/base.ts` (`requireLicense("requests")` and
  `requestsProcedure` removed), `packages/db/src/license.ts` (`LicenseNeed` loses `"requests"`;
  `allows`), `apps/server/src/entities/b1-router.ts` / `entity-read.ts` (the Quotations row's
  `ConfigName`/`ConfigId` join replaced by `QuotationId`/`Step`)
- Delete: `apps/server/src/configurator/requests-router.ts`
- Test: `apps/server/src/quotations/router.test.ts`; `packages/db/src/license.test.ts`

**Interfaces:**
- Produces:
  - `type QuotationView = { id: string | null; docEntry: number | null; docNum: number | null; posted: boolean; open: boolean; header: QuotationHeader & { DocTotal?: number; DocumentStatus?: string }; lines: ViewLine[]; step: string | null; clientPrivate: boolean; fromPortal: boolean; commandId: string | null; etag: string | null; updatedAt: string | null; moves: { to: StepKey; kind: MoveKind }[] }`
  - `quotationView(tenantId: string, actor: Actor, ref: { id: string } | { docEntry: number }, o?: { prices?: "all" | "indicative" }): Promise<QuotationView>`
    — draft: no SAP call (blocks priced through `liveEngine`, which reads `sap_cache` only);
    posted: SAP read, lines grouped by `U_CF_Config` into blocks (an unknown tag shows as plain
    lines), list fields refreshed.
  - `quotationsRouter` (all `userProcedure` unless noted; block ones `configuratorProcedure`):
    `rows({ query: ListQuery })` (page 1 prepends staff-visible drafts; then SAP Quotations via
    the existing list path with `Step` and `QuotationId` joined by DocEntry; a `step` filter reads
    Confire sides only), `board({ filter? })`, `get({ id } | { docEntry })`, `create({ cardCode? })`,
    `patch({ id, header?, lines?, expectUpdatedAt })`, `addBlock`, `removeBlock`, `duplicateBlock`
    (configurator), `remove({ id })`, `duplicate({ id })`, `move({ id, to, note? })`,
    `post({ id, commandId, notify? })`, `update({ id, commandId, header?, lines?, add? })`,
    `progress({ id })`, `sync({ ids })`, `timeline.list({ id })`, `timeline.comment({ id, note, internal })`,
    `timeline.documents({ id })`. A write on a `{ docEntry }` with no side calls `sideFor` first.

- [ ] **Step 1: Write the failing tests**

```ts
test("rows: drafts first, then SAP's quotations with their step", async () => {
  /* one staff draft + one private portal draft + mock Quotations 41, 42 (41 has a side at "accepted");
     rows page 1 → [draft (staff-visible only)], then 42 and 41, 41.Step === "accepted", 42.Step === null */
});
test("a comment on a SAP-made quotation creates its side", async () => { /* timeline.comment({ docEntry: 42 }) → a quotation row with b1DocEntry 42 */ });
test("blocks need the Configurator, quotations do not", async () => {
  /* tenant with configuratorSince null: create/patch/post OK; addBlock → FORBIDDEN license error */
});
test("staff never read a private portal draft", async () => { /* get({ id: private }) → NOT_FOUND */ });
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/quotations/router.test.ts` → FAIL.
- [ ] **Step 3: Implement**; delete `requests-router.ts`; update `license.ts` and its tests.
- [ ] **Step 4: Run, expect pass** — `bun test apps/server/src/quotations packages/db` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(quotations): staff API, one list over SAP and drafts; licenses per line kind"`

---

### Task 10: Portal API

**Files:**
- Create: `apps/server/src/portal/orpc/quotations.ts`, `apps/server/src/portal/ordered-before.ts`
- Modify: `apps/server/src/portal/orpc/router.ts` (`quotations`, `blocks`, `orderedBefore`;
  `projects` removed), `apps/server/src/portal/orpc/docs.ts` (Quotations dropped from the
  entities; `ConfigName` join removed), `apps/server/src/portal/orpc/home.ts`,
  `apps/server/src/portal/journey.ts`, `apps/server/src/portal/orpc/timeline.ts`,
  `apps/server/src/portal/projection.ts` (unchanged fence, called per block),
  `apps/server/test/mock-agent.ts` (`orderedBeforeRows(store, card)`)
- Delete: `apps/server/src/portal/orpc/projects.ts`
- Test: `apps/server/src/portal/portal-quotations.test.ts` (absorbs `portal-projects.test.ts`,
  `portal-journey.test.ts`, `portal-internal.test.ts` cases; those files deleted or trimmed),
  `apps/server/src/portal/ordered-before.test.ts`

**Interfaces:**
- Produces:
  - `ORDERED_BEFORE_SQL` and `ORDERED_BEFORE_CODE = "CF_OB_<sha1 8>"` (stored SQLQueries query,
    parameters `:card`, `:since`; the `CHAIN_SQL` install pattern), selecting per order line
    `ItemCode, Dscription, Quantity, DocDate` from `ORDR`/`RDR1` joined `OITM` where
    `ORDR.CardCode = :card`, `ORDR.CANCELED = 'N'`, `ORDR.DocDate >= :since`,
    `OITM.validFor = 'Y'`, `OITM.frozenFor = 'N'`, `OITM.SellItem = 'Y'` (verify the columns on
    hera before trusting them; Global Constraints' no-`BETWEEN`, no-parameter-in-`IN`).
  - `orderedBefore(tenantId: string, cardCode: string): Promise<{ ItemCode: string; ItemDescription: string; lastDate: string; lastQuantity: number }[]>`
    — grouped per ItemCode, latest first, generic items (models' `quoteItemCode`, `newItemCode`)
    dropped, capped at 1000 rows with a `shortcut:` comment.
  - Portal procedures (`portalMemberProcedure` reads, `portalBuyerProcedure` writes; every one
    refuses the supplier's own staff as today):
    `quotations.rows({ query })` (the company's drafts, then SAP Quotations of the session's
    CardCode read live as `docs.ts` does, `Step` joined), `quotations.get({ id } | { docEntry })`
    (posted: live SAP read, `CardCode` must equal the session's, else NOT_FOUND; fields through
    `doc-fields.ts`; prices only once posted, or `indicative` blocks), `quotations.create()`,
    `quotations.patch({ id, header?: PortalHeader, lines?, expectUpdatedAt })`,
    `quotations.addBlock`, `quotations.removeBlock` (Configurator too), `quotations.remove({ id })`
    (private draft), `quotations.submit({ id, expectUpdatedAt })`, `quotations.withdraw({ id })`,
    `quotations.answer({ id } | { docEntry }, accept: boolean, note?: string)`,
    `quotations.progress`, `quotations.timeline.*`, `blocks.get|update|calculate|queryPage`,
    `orderedBefore()`, `models.list` (published models; Configurator).
  - Submit validation (server, `quotations.submit`): at least one line (`QUOTE_EMPTY`), every
    `item` line's ItemCode in `orderedBefore(tenantId, session card)` (`QUOTE_ITEM_NOT_ORDERED`
    naming it), blocks calculated (`QUOTE_NEEDS_CALCULATION` naming the block), then
    `submit(...)` with the indicative prices frozen per block.

- [ ] **Step 1: Write the failing tests**

```ts
test("another company's SAP quotation is not found", async () => {
  /* seat for C1; mock Quotations 41 with CardCode C2 → quotations.get({ docEntry: 41 }) → NOT_FOUND,
     quotations.answer({ docEntry: 41 }) → NOT_FOUND, and no quotation row created */
});
test("submit refuses an item the company never ordered", async () => {
  /* mock ordered-before for C1 = [BI-120]; draft lines [BI-120, XZ-9] → submit → BAD_REQUEST mentioning XZ-9 */
});
test("submit refuses another company's item", async () => { /* XZ-9 ordered by C2 only → refused */ });
test("a staff-made posted quotation can be accepted in the portal", async () => {
  /* makeQuotation({ fromPortal: false, cardCode: "C1", b1DocEntry: 41, step: "quoted" }) → answer accept → step accepted */
});
test("Documents no longer lists quotations", async () => { /* docs entity list excludes Quotations */ });
test("ordered-before groups per item, newest first, drops generic items", () => {
  /* pure grouping over fixture rows: two BI-120 lines → one row with the latest date and its quantity; GEN-NEW dropped */
});
```

- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/portal` → FAIL on the new tests.
- [ ] **Step 3: Implement**; delete `projects.ts`.
- [ ] **Step 4: Run, expect pass** — `bun test apps/server/src/portal` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(portal): quotations from ordered-before items; staff quotations answered in the portal"`

---

### Task 11: Assistant and MCP

**Files:**
- Modify: `apps/server/src/assistant/tools.ts`, `pages.ts`, `skills.ts`, `model-guide.ts`,
  `intake.ts`, `auto.ts`, `files.ts`, `route.ts`, `actions.ts` (`MCP_WRITES`: `post_quotation`
  stays as the tool name), `mcp.ts`, `chat-eval.ts`
- Test: `apps/server/src/assistant/assistant-tools.test.ts`, `mcp.test.ts`,
  `assistant-route.test.ts` (ported)

**Interfaces:**
- Produces tool set: `quotations_rows` (`quotations.rows`, capped), `quotations_get`,
  `quotations_create` (`{ cardCode?, block?: { modelId, name } }` → draft, plus block when
  given; `via` recorded), `quotations_patch`, `configs_models`, `configs_get`,
  `configs_calculate`, `configs_select`, `configs_similar`, `configs_queryPage` (block content),
  `post_quotation` (→ `quotations.post`: a proposal in chat, MCP elicitation; never auto for
  portal-origin quotations), `timeline_list` (→ `quotations.timeline.list`). Removed:
  `configs_rows`, `configs_create`, `requests_rows`.
- `read_request` (intake) proposes model, customer and name; its Create calls `quotations_create`
  with a block, and the thread adopts the block's configuration (`assistant_thread.configuration_id`).
- Skills and model-guide texts say "quotation" and "configured product" where they said
  "configuration" or "request".

- [ ] **Step 1: Update the failing tests first** — tool names in `assistant-tools.test.ts` /
  `mcp.test.ts` expect the set above; `post_quotation` still needs MCP elicitation.
- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/assistant` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — `bun test apps/server/src/assistant` → PASS (evals not run:
  they cost money).
- [ ] **Step 5: Commit** — `git commit -am "feat(assistant): tools on quotations; post_quotation posts a draft"`

---

### Task 12: CRM, home, reports, document mail, files

**Files:**
- Modify: `apps/server/src/crm/crm.ts`, `deals.ts`, `router.ts` (`dealQuotation`; a deal lists
  its quotations with step and list fields), `apps/server/src/home/router.ts`,
  `apps/server/src/reports/confire.ts`, `apps/server/src/documents/document-mail.ts`,
  `apps/server/src/files/files.ts`, `scripts/seed-demo.ts`
- Test: `apps/server/src/crm/*.test.ts`, `apps/server/src/home/home.test.ts`,
  `apps/server/src/documents/document-mail.test.ts`, `apps/server/src/reports/*.test.ts` (ported)

**Interfaces:**
- Home figures (staff): `myDrafts` (staff-visible drafts with `sales_person_code` = mine),
  `newFromPortal` (submitted portal drafts, any sales employee), `awaitingCustomer` (`quoted`,
  mine), `accepted` (mine, to copy to an order). Removed: `myInReview`, `newRequests`.
- Reports: the Confire dataset `configurations` becomes `quotations` (step, customer, sales
  employee, doc total, created/quoted dates); blocks are not a dataset.
- Document mail: `document_sent` lands on the quotation behind the sent document
  (`quotationsBehind` → the quotation row by `b1_doc_entry`, `sideFor` when none).
- Files: `GET /files/:id` serves `quotation_file`; the logo row unchanged.
- `seed-demo.ts` creates demo quotations: one staff draft with an item and a block, one posted.

- [ ] **Step 1: Port the failing tests** to the new figures and tables.
- [ ] **Step 2: Run, expect failure** — `bun test apps/server/src/crm apps/server/src/home apps/server/src/documents apps/server/src/reports apps/server/src/files` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — same command → PASS; then `bun test apps/server` → PASS
  except UI-free failures noted in memory as pre-existing (list them in the commit body if any).
- [ ] **Step 5: Commit** — `git commit -am "feat: CRM, home, reports, mail and files on quotations"`

---

### Task 13: `@confire/ui` — the lines section and the overview

**Files:**
- Create: `packages/ui/src/quotation/QuotationLines.tsx`, `packages/ui/src/quotation/lines.ts`,
  `packages/ui/src/quotation/lines.test.ts`
- Modify: `packages/ui/src/source.tsx` (comment only: the portal plugs `blocks.queryPage` into
  `client.configs`, as it plugged `projects.queryPage`), `packages/ui/src/project/ProjectOverview.tsx` and `packages/ui/src/timeline/*` (quotation-keyed
  types; `stepView` on the one lifecycle), `packages/ui/src/journey/JourneyBar.tsx`,
  `packages/ui/src/i18n/*` (UI texts)
- Test: `packages/ui/src/quotation/lines.test.ts`, `packages/ui/src/timeline/stepView.test.ts`

**Interfaces:**
- Produces:
  - `editableLines(view: ViewLine[]): DraftLine[]` and `withLine(lines: DraftLine[], add: DraftLine, at?: number): DraftLine[]`
    (pure, in `lines.ts`), `moveLine(lines, from, to)`
  - `<QuotationLines lines={ViewLine[]} editable={boolean} prices={boolean} onChange={(lines: DraftLine[]) => void} onAddItem={() => void} onAddNew={() => void} onAddBlock={(() => void) | undefined} onOpenBlock={(configId: string) => void} />`
    — a block draws a group row (name, model, Edit) over its read-only lines; alternative lines
    marked; `onAddBlock` undefined hides the button (no Configurator). Registered by the apps as
    the `lines` section template of the Quotations object page.

- [ ] **Step 1: Write the failing tests**

```ts
test("a view goes back to draft lines with blocks as placeholders", () => {
  expect(editableLines([
    { kind: "item", lineNum: null, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, UnitPrice: null, LineTotal: null, code: null },
    { kind: "block", configId: ID, name: "Fagor", modelId: M, calculated: true, lines: [] },
  ])).toEqual([{ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }, { kind: "block", configId: ID }]);
});
test("moving a line keeps every block once", () => { /* moveLine over 3 lines → same multiset */ });
```

- [ ] **Step 2: Run, expect failure** — `bun run test:ui` → FAIL.
- [ ] **Step 3: Implement** (`impeccable` skill for the group row's look if needed; UI5 `Table`
  as the object page's grids use).
- [ ] **Step 4: Run, expect pass** — `bun run test:ui && bunx tsc -p packages/ui/tsconfig.json --noEmit` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(ui): quotation lines with configured blocks"`

---

### Task 14: Staff app

**Files:**
- Create: `apps/app/src/routes/$slug/quotations/index.tsx` (List | Board),
  `new.tsx` (creates a draft, replaces to `$id`), `$id.tsx`, `sap.$docEntry.tsx`,
  `$id_.configurations.$cid.tsx`; `apps/app/src/features/quotations/QuotationPage.tsx`,
  `quotations.ts` (the declared Quotations feature reused from `features/b1/documents.tsx` with
  the `lines` section template), `quotation.<locale>.properties`
- Move: `apps/app/src/features/configurator/board/*` → `apps/app/src/features/quotations/board/*`
  (`bun scripts/move.ts`)
- Delete: `apps/app/src/routes/$slug/configurations/*`, `routes/$slug/requests/index.tsx`,
  `routes/$slug/configs.$.tsx`, `features/configurator/QuoteCreatePage.tsx`,
  `RequestOverview.tsx`, `copyToQuote.ts` (+ test)
- Modify: `features/configurator/ConfigProcessPage.tsx` (opens on a block; back goes to its
  quotation), the side nav / search (`Quotations` replaces Configurations, Requests and the SAP
  Quotations entry), `routes/$slug/b1/$entity.tsx` and `$entity_.$key.tsx` (Quotations redirect to
  `/quotations` and `/quotations/sap/$docEntry`), `routes/$slug/crm/deals/$id.tsx`, home tiles,
  `features/assistant/*` route contexts (`quotation`, `configuration` of a block)

**Interfaces:**
- Consumes: Task 9 procedures; Task 13 components.
- `QuotationPage({ id } | { docEntry })`: `ObjectPage` over `quotations.get`; Save in a draft →
  `quotations.patch`; Save on a reopened posted quotation → `quotations.update`; header actions:
  Post to SAP (draft, staff-visible, `commandId` from the view), Move menu (`view.moves`), Copy to
  (posted, existing `CopyTo`), Close (existing `CloseQuotations`); `ProjectOverview` under it for
  journey and timeline.

- [ ] **Step 1: Build** — `bun --cwd apps/app build` → FAIL until routes exist; then implement.
- [ ] **Step 2: Type-check** — `bunx tsc -p apps/app/tsconfig.json --noEmit` → clean.
- [ ] **Step 3: Unit tests** — `bun test apps/app` → PASS (`configMessages`, `runView`, board tests ported).
- [ ] **Step 4: Probe the page headless** (memory: headless-browser-probe; never start a second
  Vite — ask the user to run the stack or use their running one): create a draft, add an item,
  add a block, calculate, post against the mock or hera test company; screenshot the form.
- [ ] **Step 5: Commit** — `git commit -am "feat(app): Quotations replace Configurations and Requests"`

---

### Task 15: Portal app

**Files:**
- Create: `apps/portal/src/routes/$slug/quotations/index.tsx`, `new.tsx`, `$id.tsx`,
  `sap.$docEntry.tsx`, `$id_.configurations.$cid.tsx`; `apps/portal/src/features/quotations/QuotationPage.tsx`,
  `OrderedBeforeDialog.tsx` (search + quantity + Add)
- Move: `apps/portal/src/features/projects/{Board,Journey}.tsx` → `features/quotations/`
- Delete: `apps/portal/src/routes/$slug/requests/*`, `routes/$slug/projects/$.tsx`
- Modify: `routes/$slug/index.tsx` (home figures on quotations), `shell/PortalShell.tsx` (nav
  Home · Quotations · Documents · Company), `features/documents/documents.ts` (+ test: no
  Quotations), `routes/$slug/docs/$entity_.$key.tsx`

**Interfaces:**
- `QuotationPage`: draft → lines editable while `clientPrivate`, Submit / Withdraw / Delete;
  posted → read-only SAP view with prices, Accept / Request changes on `quoted`; New quotation and
  Add configured product shown only with the Configurator (`me.license` / `models.list`).

- [ ] **Step 1: Build** — `bun --cwd apps/portal build` → FAIL until routes exist; then implement.
- [ ] **Step 2: Type-check** — `bunx tsc -p apps/portal/tsconfig.json --noEmit` → clean.
- [ ] **Step 3: Unit tests** — `bun test apps/portal` → PASS.
- [ ] **Step 4: Probe headless** (portal :5180): a buyer adds an ordered-before item, submits;
  a viewer sees no Add buttons.
- [ ] **Step 5: Commit** — `git commit -am "feat(portal): Quotations: drafts from ordered-before items, answers to every quotation"`

---

### Task 16: Texts, docs and the ratchets

**Files:**
- Modify: `apps/server/src/platform/i18n/{en,es,eu}.ts` (new: `QUOTE_EMPTY`,
  `QUOTE_ITEM_NOT_ORDERED`, `QUOTE_NEEDS_CUSTOMER`, `NEW_ITEM_NOT_SET`; removed:
  `ASSIGN_ONLY_REQUESTS`, `ASSIGN_ONLY_STAFF`, `REQUEST_ACCEPT_FIRST`, `QUOTE_MERGE_*`,
  `QUOTE_REQUEST_OWN_BP`), both apps' `.properties` (nav, notifications `NOTIF_QUOTATION_*`,
  steps without `submitted`/`in_review`/`lost`), `CLAUDE.md` (domain map: Lifecycle, Portal;
  single writers table; licensing line; layout: `quotations/`), the licensing spec's packaging
  table (`docs/superpowers/specs/2026-12-03-licensing-design.md` §3, a dated note),
  `scripts/architecture.test.ts` (`TWO_WAY` may only lose lines)
- Test: `bun test scripts/architecture.test.ts`, the i18n key-parity tests

- [ ] **Step 1: Run the ratchets** — `bun test scripts/architecture.test.ts` → fix any new
  two-way pair by moving the import, never by adding a line; delete lines for pairs that went away.
- [ ] **Step 2: Keys** — every removed key gone from en/es/eu; i18n parity tests PASS.
- [ ] **Step 3: Commit** — `git commit -am "docs: quotations in CLAUDE.md, texts in en/es/eu"`

---

### Task 17: The whole gate

- [ ] **Step 1: Type-check every project**

Run: `for p in packages/b1 packages/config-engine packages/db packages/ui apps/server apps/app apps/portal apps/admin; do bunx tsc -p $p/tsconfig.json --noEmit || echo "FAIL $p"; done`
Expected: no `FAIL` line.

- [ ] **Step 2: Tests**

Run: `bun run db:test && bun test && bun run test:ui`
Expected: PASS (any pre-existing failure named in memory is re-checked against `main`).

- [ ] **Step 3: Dead code**

Run: `bun run dead`
Expected: exit 0 (no leftover `requests-router`, `QuoteCreatePage`, `lineOwners` exports).

- [ ] **Step 4: Grep for the old world**

Run: `grep -rn "portalCardCode\|assigneeId\|requestsProcedure\|in_review\|configurationEvent\|configs\.createQuote" apps packages --include=*.ts --include=*.tsx | grep -v node_modules | grep -v "deal\.assigneeId\|deals\.ts\|crm"`
Expected: no output.

- [ ] **Step 5: Hand back** — the branch is ready for review; merging to `main` deploys, so the
  merge is the user's call.
