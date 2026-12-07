# Configurations → Quotation: Copy to, merged quotations, line-level links

Date: 2026-11-16. Status: approved approach (A), design for review.

## Intent

A configuration is the step before a SAP Sales Quotation, the way a quotation is the step before an
order. Staff should be able to go from the Configurations List Report straight to a quotation — and
put **several configurations of one customer into one quotation**, the usual "offer for everything the
customer asked about". Today a configuration and a quotation are 1:1, and the link lives only in
Confire (`config_project.b1DocEntry`); SAP itself knows nothing about configurations.

## Goals

- Configurations list: a **Copy to ▾ → Quotation** action on the selection (1…n rows), the look of
  the B1 documents' `CopyTo` (`apps/app/src/features/docs/documents.tsx`).
- Configurations list: a **Picked** column (yes/no) — whether the configuration's candidates are
  picked. A lone candidate counts as picked (nothing to choose; see below).
- **n configurations → 1 quotation.** Every quotation line says which configuration it came from:
  a line UDF **`U_CF_Config`** (the project's uuid) on QUT1.
- **Progress per line.** A configuration moves to ordered/delivered/invoiced only when a document
  descends from *its own* lines. An order of configuration A's lines out of an A+B quotation moves A,
  not B.
- **Re-quoting one configuration** of a merged quotation rewrites only its own lines.
- **Clean up** what the change makes obsolete (listed under *Removed*).

## Non-goals

- Adding a configuration to an existing open quotation. A merged quotation is made in one go.
- Merging client requests (portal projects). The Configurations list shows internal configurations
  only (`isNull(portalCardCode)`), and the server refuses a portal project in an n > 1 quote. A
  request is still quoted alone from its page, as today.
- Carrying `U_CF_Config` onto order/delivery/invoice lines. Not needed (approach A follows
  `BaseLine`); not done.

## Anti-goals

- A re-quote that silently deletes another configuration's lines.
- A configuration shown as ordered because a *sibling* on its quotation was ordered.
- A second document walk beside the old one: the per-line walk replaces the per-document one.
- Losing track of quotations posted before this change (untagged lines).

## Approaches considered

- **A — walk SAP's own line links (picked).** Every copied line carries `BaseType`/`BaseEntry`/
  `BaseLine`, whether Confire or the B1 client made the copy. Only quotation lines are tagged; the
  walk follows (quotation, LineNum) → order lines → delivery/invoice lines. Robust to copies made
  outside Confire; replaces the per-document walk rather than adding one.
- **B — carry `U_CF_Config` onto every copied line and query it.** Simpler reads, but a copy made in
  the B1 client, or before this change, would lose track. Rejected.

## Design

### SAP: the line UDF

- `CONFIRE_UDFS` (`agent-pairing.ts`) gains `{ TableName: "QUT1", Name: "CF_Config", Type: "db_Alpha",
  Size: 36, Description: "Confire configuration" }`; `ensureUdfs` makes it like the others (B1 adds a
  lines UDF to every lines table — verified for `U_CF_ItemCode`).
- `config-quote.ts` exports `CONFIG_UDF = "U_CF_Config"` beside `DEDUP_UDF`.
- `buildQuoteLines` puts `[CONFIG_UDF]: project.id` on every line it builds.
- **Ownership rule** (one function, used by every reader): a quotation line belongs to configuration
  P if `U_CF_Config = P.id`, or if `U_CF_Config` is empty and P names that quotation (a quotation
  posted before this change: exactly one project ever named it).

### Selection: the effective picks

`effectiveSelection(project)` in `config-quote.ts`: the stored `selection` if non-empty, else — when
there is exactly one candidate — that candidate at every batch quantity
(`candidates[0].perBatch.map(b => ({ candidateIdx: 0, batchQty: b.batchQty }))`), else `[]`.
`buildQuoteSeed`'s checks, `buildQuoteLines` and the commandId all read it. `createQuote` writes it to
`selection` in the transition's `set`, so a quoted project's picks are stored as before.

### Server: quoting n projects

`configs.quoteDraft` and `configs.createQuote` take **`projectIds: uuid[]` (1…20)** instead of
`projectId`. The one-id call behaves exactly as today (incl. the reopened re-quote).

`loadQuotable` loads all of them (tenant, `internalVisible`), each with a calculation. For n > 1:

- every project is a **draft with no quotation in the connected company** (`!quotationIn(p, company)`),
  not a portal project — else `BAD_REQUEST` naming the project;
- one customer: every `customer.cardCode` equal — else `BAD_REQUEST` (B1 takes one BP per document);
- each passes `buildQuoteSeed`'s existing checks (complete, no broken rule, effective picks exist),
  the message prefixed with the project's name.

**Lines** are each project's `buildQuoteLines` concatenated in the `projectIds` order. Each project's
first (candidate, batch) pair is regular and its others alternative, as today — so DocTotal is the sum
of each configuration's regular pair, and each project's `quotedValue`/`quotedCost` is its own regular
pair's (unchanged meaning). `ItemDescription` stays as today.

**commandId** (`configDocumentCommandId`): hashes `tenant | canonicalJson([{ projectId, sel, tables }
… sorted by projectId], replaces)`. The one-project hash changes shape; harmless — a stored key only
matters to a retry of a lost response, and a reopened project's mismatching key just means "patch".

**Post** (create path): check-then-create on `U_CF_Key` as today, one `Quotations` create. Then one
`transition("quote")` per project, each with the same `docEntry` (`b1DocEntry`, `b1Company`,
`quotedAt`, its own totals, its effective `selection`). A project already `quoted` with that docEntry
is skipped, so a retry after a partial failure finds the quotation by key and transitions the rest.
**Mail**: one `afterPost` with `projects: () => projectIds`.

**Re-quote** (one reopened project, `here`): `readQuotation` reads the whole quotation; `open` = header
`bost_Open` and every line **owned by this project** not `bost_Close` (the existing caution, narrowed to
its lines). Open → one PATCH with `B1S-ReplaceCollectionsOnPatch`, `DocumentLines` = every line *not*
owned by this project sent back as `{ LineNum }` (kept), followed by this project's new lines (added);
the key rewritten as today. `// ponytail: unverified (spec §16)` — that a `{ LineNum }`-only line is
kept unchanged under ReplaceCollections. Not open → a new quotation with only this project's lines (as
today; its old lines stay on the closed document). The header `CardCode` stays out of the PATCH as
today.

### Server: the per-line walk (`doc-chain.ts`)

One walk replaces `documentChain` and `furthestSteps`' per-document crediting:

`lineChain(b1, quotations: { docEntry; owners: (line) => projectId[] }[])` →
`Map<projectId, { docs: ChainDoc[] /* per quotation */, furthest?: FurthestStep }>`, or two thin
exports over it — the builder's call. The mechanics:

1. Read the quotations' lines: one `$crossjoin(Quotations, Quotations/DocumentLines)` per chunk of
   25 (as `CHUNK` today) selecting `DocEntry`, `LineNum`, `U_CF_Config`; credit each
   `(23, docEntry, LineNum)` to its owners (the ownership rule).
2. Each hop (`chainQuery`) also selects `LineNum` and `BaseLine`; a target line is credited with the
   owners of `(BaseType, BaseEntry, BaseLine)`, and its own `(type, docEntry, LineNum)` carries them to
   the next hop. Invoice from order (17) or delivery (15), as today.
3. A document counts for a project when any of its lines is credited to it — for the timeline's chain
   and for the furthest step (latest of the highest step, as `record` does today).

The existing safety properties stay: credit only through a base in the previous hop's set (a reply
wider than the filter credits nothing), DocEntry is per document type, the `$top` ponytails.

Callers:

- `advanceSapSteps` — groups the open projects by quotation, walks, `advanceStep` per project.
- `projectDocuments` (timeline) — for each quotation in the project's `quoted` events, the chain
  credited to *this* project. Older quotations of the same project: their untagged lines are its own
  by the ownership rule (it named them in an event) — so the rule's "P names that quotation" means
  "P's `quoted` events name it", not only the current `b1DocEntry`.
- `stepAfterCopy` (`entity-write.ts`) — after a Copy to, `quotationsBehind` as today, then
  `advanceSapSteps(tenant, inArray(b1DocEntry, quotations) and b1Company, userId)`; the walk decides
  who moved. Its own crediting loop is deleted.

### App

- **Configs list** (`routes/$slug/configs/index.tsx`): `configs.rows` answers `picked` — SQL
  `jsonb_array_length(coalesce(selection,'[]')) > 0 or jsonb_array_length(candidates) = 1` → `'yes'|'no'`,
  an enum field in `configFields` so it filters and sorts. Column *Picked* (yes/no), visible.
- Toolbar **Copy to ▾** (menu: *Quotation*). Enabled when every selected row is `draft`, has no
  current quotation (`docEntry` null), is `picked`, and all share one non-empty `cardCode`; the tooltip
  says which rule failed (texts in the app's i18n bundle, like `ADMIN_COPY_ONE_PARTNER`). It navigates
  to `/configs/quote?ids=<id>,<id>`.
- **One quote page**: new route `routes/$slug/configs/quote.tsx` (`?ids=` search param, validated as
  uuids); `QuoteCreatePage` takes `projectIds`. Breadcrumb: one id → its configuration (as today); n →
  the Configurations list. After posting it invalidates each project's `get`/`timeline` and the list.
  **Deleted:** `routes/$slug/configs/$id_.quote.tsx`.
- **Process page** (`ConfigProcessPage.tsx`): Create quote navigates to `/configs/quote?ids=<id>`;
  the "pick every batch of a lone candidate on the way out" (`finalize`'s `pickNow` branch) is deleted —
  the server's effective selection does it.
- **Assistant**: `QuoteCard` navigates to the new route; `tools.ts`' `post_quotation` passes
  `projectIds: [projectId]`. `configs.quoteDraft`/`createQuote`'s procedure descriptions say n
  configurations of one customer may be merged. MCP's tools follow the procedures as ever.

### Removed (cleanup)

- `documentChain` and `furthestSteps`' per-document crediting (`linkedChain`/`credit` keyed by
  DocEntry) — replaced by the per-line walk.
- `stepAfterCopy`'s own `advanceStep` loop.
- `routes/$slug/configs/$id_.quote.tsx`.
- `ConfigProcessPage`'s lone-candidate pick on the way out (and `pickNow` if nothing else uses it).
- The `doc-chain.ts` header comment's "the only B1 link Confire stores" — rewritten: `b1DocEntry` is
  the project's way back; `U_CF_Config` on the lines says which lines are whose.
- CLAUDE.md's sentences that say quote ↔ configuration is 1:1 / "only B1 link" are updated
  (Writing to SAP, Portal projects' `advanceStep` paragraph, the UDF list).

### Tests

- `doc-chain.test.ts`: the per-line walk over a fake crossjoin — A+B quotation, an order of A's lines
  only → A ordered, B not; an invoice from a delivery; an untagged (legacy) quotation → its one owner;
  a reply wider than the filter credits nothing.
- `configurator.test.ts` (or beside it): merged quote posts one quotation whose lines carry each
  project's `U_CF_Config`, both projects `quoted` with the same docEntry; mixed customers / a portal
  project / a quoted project refused; retry after a partial transition reuses the quotation; a lone
  candidate with no picks quotes every batch and stores the selection; re-quote of one member PATCHes
  its lines and keeps the sibling's `{ LineNum }`.
- Existing tests that call `quoteDraft`/`createQuote` with `projectId` move to `projectIds`.
- Gates: `bunx tsc` for server, app, ui; `bun test` (server) on `confire_test`; `bun --cwd apps/app build`.

## Left to the builder

- Whether `lineChain` is one export or two thin ones over a shared core.
- The exact i18n keys and English texts (es/eu bundles get the same keys if they carry the
  neighbouring ones).
- Whether `QuoteCreatePage` shows the n configuration names above the lines (nice, not required).

## Calls made by Claude (not discussed)

- Max 20 configurations per quotation (the list's selection; a ponytail cap).
- A lone candidate counts as *Picked* and is quoted at every batch quantity (the process page's
  existing behaviour, moved to the server).
- Copy to accepts only drafts without a quotation; a reopened configuration re-quotes from its page.
- Lines in the order of the selection; no per-configuration heading line.
- Re-quote of a merged member when its own lines are closed posts a new quotation (today's rule).
