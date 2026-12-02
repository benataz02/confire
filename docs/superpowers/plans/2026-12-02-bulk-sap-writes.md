# Bulk SAP writes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tool call and one confirmation for the same change to up to 200 SAP records, in the chat and over MCP, with every record shown before → after.

**Architecture:** A new `b1.writeMany` procedure turns a list (`writes`) or a rule (`where` + `set`) into one compact `ManyProposal` by running each record through the existing `prepareWrite`; a new `b1.postMany` (never a tool) posts its rows one by one through `prepareWrite` + `postWrite` and reports per-row failures. The chat gets a `b1_write_many` tool and a card; MCP gets a `b1_write_many` tool that elicits once.

**Tech Stack:** Bun, oRPC v2 (load the `orpc` skill), zod v4, @tanstack/ai tools, React + UI5.

**Spec:** `docs/superpowers/specs/2026-12-02-bulk-sap-writes-design.md` (read it, and `2026-11-02-b1-tools-design.md` §5).

## Global Constraints

- Work on branch `bulk-sap-writes`. **Never commit on `main`: a commit on main deploys.**
- `BATCH_CAP = 200` records per call; one entity set per call; updates only.
- Every write goes through `prepareWrite`/`postWrite` (`entity-write.ts`, single writer). No new SAP URL building.
- Write access (`canWrite(c.access, entity)`) is checked before any SAP read, the rule's list read included.
- `b1.postMany` is never in a tool set or the MCP surface.
- Over MCP auto mode never applies; in the chat `autoWrite(context, { target: entity })` decides, unchanged.
- Server texts in `apps/server/src/platform/i18n/{en,es,eu}.ts`; card texts in `apps/app/src/features/assistant/assistant.{en,es,eu}.properties`. All three languages.
- Imports with explicit `.ts`; `import type` for types.
- Tests: `bun test <file>` from the repo root (needs Postgres: `docker compose up -d db`, then `bun run db:test`). Gates: `bunx tsc -p apps/server/tsconfig.json --noEmit`, `bunx tsc -p apps/app/tsconfig.json --noEmit`, `bun --cwd apps/app build`.

## Review Focus

- The same key twice in `writes` → refused (`B1_MANY_DUPLICATE`), not posted twice. Test in Task 1.
- A member without Write on the set asks for a rule → `FORBIDDEN` before the list is read (no before-image leaks). Test in Task 2.
- SAP drops mid-batch → the rows after it are in `failed`, `written.count` says how many went through, and a second `writeMany` with the same input proposes only the rest (posted rows are unchanged). Test in Task 1.
- A rule whose `from` names a field that does not exist → refused with the closest names, nothing read beyond the schema. Test in Task 2.
- A card's *Post all* clicked twice → one `postMany` in flight (button disabled while pending). Checked by hand in Task 4.

---

### Task 1: `b1.writeMany` (list form) and `b1.postMany`

**Files:**
- Modify: `apps/server/src/entities/b1-router.ts` (beside `ProposalZ`/`proposalOf` and the `write`/`post` procedures)
- Modify: `apps/server/src/platform/i18n/{en,es,eu}.ts`
- Modify: `docs/superpowers/specs/2026-11-02-b1-tools-design.md` (§5.7 "Bulk writes": two lines pointing at the new spec)
- Test: `apps/server/src/entities/b1-tools.test.ts`

**Interfaces:**
- Produces (exported from `b1-router.ts`):
  - `BATCH_CAP = 200`
  - `ManyProposalZ = z.object({ op: z.literal("updateMany"), entity: EntityZ, title: z.string(), fields: z.array(z.string()).min(1), rows: z.array(z.object({ key: KeyZ, etag: z.string(), before: z.array(z.unknown()), after: z.array(z.unknown()) })).min(1).max(BATCH_CAP) })`; `type ManyProposal`
  - `type ManyPosted = { written: { entity: string; count: number }; failed: { key: Key; code: string; message: string }[] }`
  - procedure `writeMany`: input `{ entity, writes?: { key, etag?, data }[] (1..BATCH_CAP), where?, set? }` (Task 2 adds `where`/`set`; declare them now, refuse them with `B1_MANY_ONE_FORM` until then is fine); answers `{ proposal: ManyProposal } | { unchanged: number; note: string } | ManyPosted`
  - procedure `postMany`: input `{ proposal: ManyProposalZ }` → `ManyPosted`
  - internal helper Task 2 reuses: `proposeMany(context, c: WriteCtx, entity: string, writes: { key: Key; etag?: string; data: Record<string, unknown> }[])` — runs every write through `prepareWrite(c, "schema", { op: "update", … }, { readBefore: true })` sequentially, drops rows whose every field equals `before`, then auto-posts or returns the proposal.
- i18n keys (en wording; es/eu equivalents):
  - `B1_TITLE_UPDATE_MANY: "Change {0} {1}: {2}"` (count, entity, fields joined ", ")
  - `B1_MANY_SAME_FIELDS: "Every write in one call sets the same fields. Split them into calls by field."`
  - `B1_MANY_DUPLICATE: "{0} appears twice. One write per record."`
  - `B1_MANY_ONE_FORM: "Give either writes, or where and set — not both, not neither."`
  - `B1_MANY_UNCHANGED: "Nothing to change: all {0} records already have these values."`

- [ ] **Step 1: Write the failing tests** (in the existing `describe` that has `world()`, `agent.store`, `order()`, `autoOn`)

```ts
test("writeMany: one proposal for many records, unchanged ones left out", async () => {
  agent.store.Orders = [1, 2, 3].map((i) => ({ ...order(), DocEntry: i, Comments: i === 3 ? "x" : "old" }));
  const w = await world();
  const out = await call(router.b1.writeMany, { entity: "Orders", writes: [1, 2, 3].map((key) => ({ key, data: { Comments: "x" } })) }, w.staff);
  expect("proposal" in out && out.proposal).toMatchObject({
    op: "updateMany", entity: "Orders", fields: ["Comments"], title: "Change 2 Orders: Comments",
    rows: [{ key: 1, before: ["old"], after: ["x"] }, { key: 2, before: ["old"], after: ["x"] }],
  });
  expect(agent.store.Orders!.map((o) => o.Comments)).toEqual(["old", "old", "x"]);
});

test("writeMany refuses mixed fields, a key twice, and nothing to change", async () => {
  agent.store.Orders = [1, 2].map((i) => ({ ...order(), DocEntry: i }));
  const w = await world();
  const many = (writes: object[]) => call(router.b1.writeMany, { entity: "Orders", writes } as never, w.staff);
  expect(await message(many([{ key: 1, data: { Comments: "a" } }, { key: 2, data: { NumAtCard: "b" } }]))).toContain("same fields");
  expect(await message(many([{ key: 1, data: { Comments: "a" } }, { key: 1, data: { Comments: "b" } }]))).toContain("twice");
  expect(await many([{ key: 1, data: { Comments: "old" } }])).toMatchObject({ unchanged: 1 });
});

test("postMany posts every row; a stale one fails alone; a retry proposes only the rest", async () => {
  agent.store.Orders = [1, 2, 3].map((i) => ({ ...order(), DocEntry: i }));
  const w = await world();
  const input = { entity: "Orders", writes: [1, 2, 3].map((key) => ({ key, data: { Comments: "new" } })) };
  const { proposal } = (await call(router.b1.writeMany, input, w.staff)) as { proposal: ManyProposal };
  await call(router.b1.write, { entity: "Orders", key: 2, data: { Comments: "meanwhile" } }, autoCtx); // changes row 2's etag
  const r = await call(router.b1.postMany, { proposal }, w.staff);
  expect(r).toMatchObject({ written: { entity: "Orders", count: 2 }, failed: [{ key: 2, code: "CONFLICT" }] });
  const again = await call(router.b1.writeMany, input, w.staff);
  expect("proposal" in again && again.proposal.rows.map((x) => x.key)).toEqual([2]);
});

test("writeMany in auto mode posts at once; FORBIDDEN without Write", async () => { /* autoOn(w) → ManyPosted; a Read-only member → code FORBIDDEN, store untouched */ });
```

(`autoCtx`: change row 2 the way the existing "auto" test does — `autoOn(w)` on a second world member, or write `agent.store` and bump its etag directly if the mock keeps etags per row; use whichever the mock supports.)

- [ ] **Step 2: Run them to see them fail**

Run: `bun test apps/server/src/entities/b1-tools.test.ts -t "writeMany|postMany"`
Expected: FAIL, `router.b1.writeMany` is undefined.

- [ ] **Step 3: Implement `ManyProposalZ`, `proposeMany`, `writeMany` (list form), `postMany` and the i18n keys**

`writeMany`: check `canWrite` first (`ORPCError("FORBIDDEN", t("ENTITY_FORBIDDEN", entity))`), then same-fields/duplicate checks (compare keys with `JSON.stringify` of `coerce`d key is overkill — `JSON.stringify(key)` is enough), then `proposeMany`. `fields` = the first write's `data` keys in order. `postMany`: for each row `prepareWrite(c, "schema", { op: "update", entity, key, etag, data: zip(fields, after) })` (no `readBefore`) then `postWrite`; catch per row, `code` = `ORPCError.code` else `"INTERNAL_SERVER_ERROR"`, `message` = its message. Add `// ponytail: sequential; a small pool if 200 rows prove too slow over the agent.` Give both procedures `openapi` meta; `writeMany`'s description ends with `WRITE_NOTE` like `write`'s so `b1Gist` strips it.

- [ ] **Step 4: Run the tests**

Run: `bun test apps/server/src/entities/b1-tools.test.ts`
Expected: PASS (all, old ones too).

- [ ] **Step 5: Type-check and commit**

Run: `bunx tsc -p apps/server/tsconfig.json --noEmit` → no output.
```bash
git add apps/server/src/entities/b1-router.ts apps/server/src/platform/i18n apps/server/src/entities/b1-tools.test.ts docs/superpowers/specs
git commit -m "feat(b1): writeMany/postMany — many records, one proposal"
```

### Task 2: the rule form (`where` + `set`)

**Files:**
- Modify: `apps/server/src/entities/b1-router.ts` (`writeMany`)
- Modify: `apps/server/src/platform/i18n/{en,es,eu}.ts`
- Test: `apps/server/src/entities/b1-tools.test.ts`

**Interfaces:**
- Consumes: `proposeMany`, `BATCH_CAP` (Task 1); `checkQueryNames`, `unknownNames`, `readRows`, `FilterCondZ`, `FilterScalarZ` (existing).
- Produces: `writeMany` input `where: z.array(FilterCondZ).min(1)`, `set: z.record(z.string(), z.union([FilterScalarZ, z.null(), z.object({ from: z.string() })]))`.
- i18n: `B1_MANY_TOO_MANY: "{0} records match; at most {1} at once. Narrow the filter."`

- [ ] **Step 1: Write the failing tests**

```ts
test("writeMany rule: copies one field into another on every match", async () => {
  agent.store.Orders = [1, 2, 3].map((i) => ({ ...order(), DocEntry: i, NumAtCard: `R${i}`, Comments: i === 3 ? "R3" : "old", CardCode: i === 2 ? "C2" : "C1" }));
  const w = await world();
  const out = await call(router.b1.writeMany, { entity: "Orders", where: [{ field: "CardCode", op: "eq", value: "C1" }], set: { Comments: { from: "NumAtCard" } } }, w.staff);
  expect("proposal" in out && out.proposal.rows).toEqual([expect.objectContaining({ key: 1, before: ["old"], after: ["R1"] })]); // 2 filtered out, 3 unchanged
});

test("writeMany rule refuses an unknown field, too many matches, and a member without Write before reading", async () => {
  // unknown from → message names the closest field (unknownNames)
  // BATCH_CAP + 1 matching rows → message contains "201 records match"
  // a Read-only member → code FORBIDDEN, and the agent saw no list request for Orders
});
```

(Mock filter supports `eq '<string>'` and `ne <number>` only: keep test filters to those.)

- [ ] **Step 2: Run them to see them fail**

Run: `bun test apps/server/src/entities/b1-tools.test.ts -t "rule"`
Expected: FAIL.

- [ ] **Step 3: Implement the rule branch**

`canWrite` first; names checked with `checkQueryNames(schema, { select: [...setKeys, ...fromFields], filter: where, orderby: [] })`; `readRows(c.b1, schema, entity, { query: { select: [...schema.keys, ...setKeys, ...fromFields], filter: where, orderby: [] }, pageSize: BATCH_CAP + 1, count: true }, { tenantId, key: "b1-tool" })`; more than `BATCH_CAP` rows → `BAD_REQUEST` `B1_MANY_TOO_MANY` with `total`. Each row → `{ key: row's key(s), data: set with each `{ from }` replaced by `row[from]` }` → `proposeMany`. Exactly one of `writes` / (`where` and `set`), else `B1_MANY_ONE_FORM`. Refusing a `from` between fields of different schema `type` is the builder's call (spec "Left to the builder").

- [ ] **Step 4: Run the tests**

Run: `bun test apps/server/src/entities/b1-tools.test.ts` → PASS.

- [ ] **Step 5: Type-check and commit**

`bunx tsc -p apps/server/tsconfig.json --noEmit`, then `git commit -m "feat(b1): writeMany rule form — where + set, from another field"`.

### Task 3: the tools — chat `b1_write_many` and MCP `b1_write_many`

**Files:**
- Modify: `apps/server/src/assistant/tools.ts` (`B1_WRITES`, the chat tool map near line 294, `mcpTools`, `MCP_TOOL_NAMES`, `HINTS`, new `manyMessage` + `confirmedB1Many` beside `confirmedB1`)
- Modify: `apps/server/src/assistant/pages.ts` (tool list line 22; SYSTEM line 110)
- Modify: `docs/superpowers/specs/2026-10-24-ai-assistant-design.md` §4.10 (one line: `b1_write_many`, one confirmation)
- Test: `apps/server/src/assistant/mcp.test.ts`, `apps/server/src/entities/b1-tools.test.ts` (`CHAT_TOOLS`, `proposed`)

**Interfaces:**
- Consumes: `b1Router.writeMany`, `b1Router.postMany`, `ManyProposal`, `ManyPosted` (Task 1).
- Produces:
  - `B1_WRITES` = `{"b1_write", "b1_copy", "b1_write_many"}` (so `proposed()` in `route.ts` ends the run; no route change).
  - Chat entry `b1_write_many: t("b1.writeMany", b1Router.writeMany, { name: "b1_write_many", describe: b1Gist(b1Router.writeMany as AnyProcedure) })` — explicit, since the `B1_TOOLS` map derives router keys from the name.
  - `export function manyMessage(p: ManyProposal): string` — `${p.title} — post to SAP?` then one line per row: `• ${key} · ${field}: ${shown(before)} → ${shown(after)}` (several fields joined ` · `). No cut.
  - MCP tool `b1_write_many`: description `${b1Gist(writeMany)} ${CONFIRM_NOTE}`; `writeMany` → no `proposal` = return as is → `confirmed(toolCall, manyMessage(p))` → `postMany`. Hint `POSTS`. Appended to `MCP_TOOL_NAMES` after `"b1_copy"`.
- SYSTEM addition (after the b1_write sentence): `For the same change to several records of one set, call b1_write_many once instead: \`where\` + \`set\` when every new value is a literal or another field of the same record ({ "from": "Field" }), else \`writes\`, each setting the same fields. Up to 200 records.`

- [ ] **Step 1: Write the failing tests**

In `mcp.test.ts`: add `"b1_write_many"` to the `writes` list at line 25 and the expected names; then

```ts
test("b1_write_many: one confirmation listing every record; decline posts nothing; accept posts all", async () => {
  agent.store.Orders = [1, 2, 3].map((i) => ({ ...order(), DocEntry: i }));
  const w = await world();
  const many = tool("b1_write_many");
  const input = { entity: "Orders", writes: [1, 2, 3].map((key) => ({ key, data: { Comments: "new" } })) };
  expect(await many.execute(input, run(w, "decline"))).toEqual({ posted: false, note: "Not posted: the user declined." });
  expect(asks).toHaveLength(1);
  expect(asks[0]!.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(3);
  expect(agent.store.Orders!.every((o) => o.Comments === "old")).toBe(true);
  expect(await many.execute(input, run(w, "accept"))).toMatchObject({ written: { entity: "Orders", count: 3 }, failed: [] });
});
```

In `b1-tools.test.ts`: `CHAT_TOOLS` contains `"b1_write_many"`; `proposed(turn("b1_write_many", { proposal: { op: "updateMany" } }))` is `true`.

- [ ] **Step 2: Run them to see them fail**

Run: `bun test apps/server/src/assistant/mcp.test.ts apps/server/src/entities/b1-tools.test.ts` → FAIL (no such tool).

- [ ] **Step 3: Implement the entries above**

- [ ] **Step 4: Run the tests** → PASS. Also `bun test scripts/architecture.test.ts` → PASS.

- [ ] **Step 5: Type-check and commit**

`bunx tsc -p apps/server/tsconfig.json --noEmit`, then `git commit -m "feat(assistant): b1_write_many in the chat and over MCP — one confirmation"`.

### Task 4: the chat card

**Files:**
- Create: `apps/app/src/features/assistant/cards/B1WriteManyCard.tsx`
- Modify: `apps/app/src/features/assistant/cards/registry.tsx` (name list line 63; a `case "b1_write_many"` beside line 201)
- Modify: `apps/app/src/features/assistant/steps.ts` (`DECISION` adds `"b1_write_many"`)
- Modify: `apps/app/src/features/assistant/ChatView.tsx:349` (the proposal check includes `b1_write_many`)
- Modify: `apps/app/src/features/assistant/assistant.{en,es,eu}.properties`
- Test: `apps/app/src/features/assistant/steps.test.ts`

**Interfaces:**
- Consumes: `orpc.b1.postMany`; tool output `{ proposal: ManyProposal } | ManyPosted | { unchanged, note }` (Task 1); `ObjectCard`, `CardCtx` as `B1WriteCard` uses them.
- Produces: `export function B1WriteManyCard({ out, ctx }: { out: unknown; ctx: CardCtx })`.
- Card keys (en): `ASSISTANT_B1_POST_ALL=Post all {0}`, `ASSISTANT_B1_POSTED_MANY=Posted {0} of {1} {2}`, `ASSISTANT_B1_FAILED_MANY={0} failed: {1}` (list `key (reason)` joined ", "); reuse `ASSISTANT_B1_PROPOSAL`, `ASSISTANT_B1_DISCARD`, `ASSISTANT_B1_DISCARDED`.

- [ ] **Step 1: Write the failing test** — in `steps.test.ts`, a `b1_write_many` call with a `proposal` output counts as a decision, like the existing `b1_write` case.

- [ ] **Step 2: Run it**: `bun test apps/app/src/features/assistant/steps.test.ts` → FAIL.

- [ ] **Step 3: Implement the card**

Same shape as `B1WriteCard`: `ObjectCard` with title and `ASSISTANT_B1_PROPOSAL` subtitle; body a grid (key column, then per field `before → after` with `MUTED` before), `maxHeight: "20rem"; overflow: "auto"`; actions *Post all {n}* (Emphasized, disabled while `ctx.busy || posting.isPending`) and *Discard*. On success `ctx.send(POSTED_MANY [+ " " + FAILED_MANY when any])` and show that text in place of the actions. A `ManyPosted` output (auto mode) renders the same result line; `{ unchanged }` renders its note.

- [ ] **Step 4: Run the tests and gates**

`bun test apps/app/src/features/assistant/steps.test.ts` → PASS; `bunx tsc -p apps/app/tsconfig.json --noEmit` → no output; `bun --cwd apps/app build` → succeeds.

- [ ] **Step 5: Check by hand** (`bun run dev` is the user's — don't start a second Vite): in a chat, ask to set `Comments` on three orders → one card with three rows; *Post all* clicked twice quickly posts once; the result line lands as the user's message.

- [ ] **Step 6: Commit** — `git commit -m "feat(assistant): B1WriteManyCard — post all, per-row failures"`.

### Task 5: whole-branch check

- [ ] `bun test` from the root → no new failures (compare with `main`; some server tests already fail there).
- [ ] `bun run dead` → exit 0.
- [ ] Live, on tenant `hera` (the real SAP), with the user's go-ahead: the 131-item copy over MCP; record how long preparing and posting took in the spec's Risks section.
