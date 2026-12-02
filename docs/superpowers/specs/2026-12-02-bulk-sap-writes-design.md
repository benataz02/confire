# Bulk SAP writes — design

*2026-12-02. Extends `2026-11-02-b1-tools-design.md` §5 (writes, proposals, MCP) and the assistant spec §4.10.*

*Amended 2026-12-02 (after the first merge):* there is **no `b1_write_many` tool and no `b1.writeMany`**.
`b1.write` (tool `b1_write`) takes one of three forms: `data` (one record, as before), `writes`, or
`where` + `set`; the last two answer the `ManyProposal` below and everything else here holds. The chat
card and MCP pick the bulk path by the answer (`op: "updateMany"`). Also since: `postMany` no longer
re-reads a record after its PATCH (BusinessPartners aside), so one SL call a row; the rule reads every
page; a rule's targets must be ordinary non-key fields and a `from` must have the target's type; an
ETag `*` is refused in `prepareWrite`; `b1.postMany` refreshes the lists (`freshness.ts`).

## Why

The user asked an AI (over MCP) to copy field A into field B on 131 Items. Confire answered with 131
confirmations: every `b1_write` call asks once, and in the chat every proposal ends the run. The user
wants to **accept the whole change with one confirmation, having seen every record it touches**. It
should also cost far fewer tokens: today the AI spends one model round trip per record.

## Goals

- One tool call, one confirmation, for a repeated change to up to **200** records of one entity set.
- The confirmation lists **every** record, before → after, built by the server from SAP, never from the
  AI's words (as `proposalMessage` does).
- Two forms of input:
  - **List** (`writes`): `[{ key, etag?, data }]`, each setting **the same fields**. Covers any
    repeated change, including values the AI computed.
  - **Rule** (`where` + `set`): the server finds the records by a filter and sets each field to a
    literal or to another field of the same record (`{ from: "U_A" }`). Costs about 50 output tokens
    whatever the count, and the AI never copies a value, so it cannot mistype one.
- Chat and MCP both. Same posting path, same SAP-access fence (`prepareWrite`), same ETag rule.

## Non-goals

- Creates and copies in bulk. Updates are idempotent, so a retry after a partial failure is safe; a
  create has no command id yet (b1-tools §5.2 ponytail). Bulk creates come with that id.
- Unticking single rows in the confirmation. Decline and ask the AI to leave some out.
- A review page in Confire for MCP clients that cannot elicit (the existing ponytail stays).
- Expressions beyond "literal" and "another field" in the rule (no arithmetic, no string functions):
  those changes go through the list form.

## Anti-goals

- A confirmation that hides records ("… and 91 more"). The cap is 200 so every line fits.
- Any write that passes without the user's accept over MCP, or outside auto mode in the chat.
- The model approving its own batch: `b1.postMany` is never a tool, like `b1.post`.

## Approaches considered

1. **One call for many records (picked).** A list or a rule in, one proposal out, one confirmation,
   then the records posted one by one. Reuses today's prepare/post path.
2. **"Accept the rest without asking" on the first confirmation.** Rejected: the user reviews one record
   and approves 130 unseen, and the AI could send something different afterwards.
3. **Pending-changes page in Confire.** Works for clients that cannot elicit and allows unticking rows,
   but needs a table and a page. Later, if needed.

Tokens: the model-side ways (Anthropic programmatic tool calling, TanStack code mode) were also
rejected: over MCP the model is the client's, which Confire does not run, and they do not reduce the
confirmations.

## Design

### Server (`apps/server/src/entities/b1-router.ts`)

- **`b1.writeMany`** (`userProcedure`): `{ entity, writes? , where?, set? }`, exactly one form.
  - List: up to 200 writes; every write's `data` has the same keys; no key twice.
  - Rule: `where` is the list filter (`FilterCondZ[]`, at least one condition); `set` maps a field to a
    scalar, `null` or `{ from: field }`. Field names checked against the schema like `b1.read`'s
    (`checkQueryNames` / `unknownNames`). The server reads the matching rows (keys plus the fields
    named) with a page of 201: more than 200 matches is refused, naming the count.
  - **Write access is checked before any SAP read**, the rule's list read included.
  - Each record goes through `prepareWrite(c, "schema", { op: "update", … }, { readBefore: true })`:
    the same field rule, ETag and access check as one write. Records whose every field already has the
    new value are left out (and counted). Nothing left = a plain answer saying so, no proposal.
  - Answer: `{ proposal: ManyProposal }`, or in auto mode (`autoWrite`, unchanged rules) posted at
    once, answering `ManyPosted`.
- **`ManyProposal`**, compact so the chat's model reads ~25 tokens a row:
  `{ op: "updateMany", entity, title, fields: string[], rows: { key, etag, before: unknown[], after: unknown[] }[] }`,
  `before`/`after` in `fields` order. Title e.g. "Change 131 Items: U_B".
- **`b1.postMany`** (`userProcedure`, never a tool, never in the MCP filter): `{ proposal: ManyProposal }`.
  Posts row by row with `prepareWrite` (`readBefore: false`: the row's ETag goes in If-Match, a stale
  one is B1's 412 → `CONFLICT`) then `postWrite`. A failing row does not stop the others. Answer
  `ManyPosted = { written: { entity, count }, failed: { key, code, message }[] }`.
  Sequential (ponytail: a small pool if 200 rows prove too slow).

### Chat

- Tool `b1_write_many` beside `b1_write`/`b1_copy` in the same tool sets (`pages.ts`), in
  `B1_WRITES` so its proposal ends the run (`proposed()` already keys on `proposal`).
- SYSTEM: for the same change to several records, one `b1_write_many` — a rule when every value is a
  literal or another field of the record, else a list.
- Card `B1WriteManyCard`: title, a scrolling table (key, then before → after per field), *Post all* /
  *Discard*. After posting: "Posted 128 of 131 Items; 3 failed: …" with each failure's reason, sent as
  the user's next message so the model can retry only those.

### MCP

- Tool `b1_write_many` (hint POSTS): `b1.writeMany` → one elicitation whose message is the title and
  one line per record (`• A0001 · U_B: — → 12`) → `b1.postMany`. Decline/none: nothing posted,
  same notes as `b1_write`. Spec 2026 elicitation runs the tool twice; preparing only reads.

## Constraints

- 200 records per call (`BATCH_CAP`). One entity set per call.
- Writes stay single-writer through `entity-write.ts` (`prepareWrite`/`postWrite`).
- Server texts in `platform/i18n/{en,es,eu}.ts`; card texts in `assistant.{en,es,eu}.properties`.

## Left to the builder

- Exact copy of the refusals and card texts (three languages).
- Whether `from` between fields of different types is refused up front or left to SAP (per-row
  failures). Prefer up front if the schema types make it cheap.
- Table layout of the card within the existing `ObjectCard` kit.

## Later: if posting proves too slow

Measure the live run first (plan Task 5). Then, in this order:

1. **Skip the re-read in `postMany`.** `postWrite` re-reads every updated record for its new ETag;
   a batch result does not need it (except BusinessPartners, whose portal language is synced from the
   row). Halves the round trips, no agent change.
2. **Service Layer `$batch`, one changeset per call.** From the 9.3 manual ("Working with SAP Business
   One Service Layer", §3.9, §5): requests run sequentially (the gain is round trips, not SAP time);
   outside a changeset the batch stops at the first failure; a changeset is atomic, rolled back whole,
   with one error for the whole set. So it would make a bulk write all-or-nothing. Prerequisites:
   - `allow.go` today refuses `POST $batch`. The agent must parse the multipart body and run every
     part through `allow()`, or a leaked secret could smuggle any call inside a batch. Agent rollout
     to every customer.
   - A batch method on `B1Transport` (`packages/b1`) and in the mock agent.
   - A live probe on hera: does `If-Match` work inside a changeset (a stale part → 412, whole set
     rolled back)? The manual does not say; nor does it document any size limit.
   - Decide all-or-nothing vs today's per-row result (one record changed meanwhile cancels the rest).
   - Beas: not affected (bulk writes target B1 only; Beas `$batch` is read-only).

## Risks

- Time: preparing reads each record once (×2 over MCP with spec 2026 elicitation), posting does a PATCH
  and a re-read. 131 records ≈ 400–650 SL calls. Not measured; if an MCP client times out, lower the cap
  or add a pool.
