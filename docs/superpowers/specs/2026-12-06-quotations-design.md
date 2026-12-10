# Quotations: one record for sales work, configured lines inside it

> A portal customer's unposted quotation (the draft) is a request since `2026-12-08-requests-design.md`.

Date: 2026-12-06 · Status: for the founder's approval · Replaces the unwritten 2026-12-04 "portal
requests" design (a `request` record above configurations), which the founder dropped.

**Partly superseded** by `2026-12-07-configure-lines-design.md` (staff quote in SAP's create form, configured
lines on a model's quote item, no item grid, no staff drafts): §5.1–§5.3, §5.5 and §5.9–§5.11 below are history;
read that spec for them.

## 1. Intent

The quotation is the object salespeople already work in. On-prem they used SAP B1 with the Beas
configurator: one list of quotations, open one, add lines, configure the lines that need it.
Confire should work the same way instead of adding a layer of its own (a "configuration" or
"request" that later becomes a quotation).

So **the quotation becomes Confire's one record for sales work**, for staff and portal customers
alike. Both open the same quotation form and fill it with lines: an existing item, a new item, or a
configured product. A configuration stops being a top-level object: it is the content of a
configured block of lines inside one quotation. Every SAP quotation is in the one list, however it
was made; one not yet posted to SAP is a draft.

Big-bang rewrite, no backward compatibility: configurations, requests, their timelines and files
are dropped. Models, model versions and masterdata stay.

## 2. Goals, non-goals, anti-goals

**Goals**
- One quotation form (header + lines) for staff and portal, with three kinds of line (§5.2).
- A quotation holds any number of configured blocks beside plain lines.
- Draft in Confire, SAP from posting on (§4, approach C): one owner of a quotation's header and
  lines at any time.
- One Quotations list per app holding every SAP quotation plus Confire's drafts (§5.7, §5.8).
- One lifecycle for every quotation (§5.4). A posted quotation to a portal customer is answered by
  the customer in the portal, whoever made it.
- The step, timeline, files and SAP document walk belong to the quotation.
- The assignee is the quotation's SAP sales employee (`SalesPersonCode`); Confire's assignee goes.
- Portal customers quote only items their company has ordered before, plus new items and
  configured products.
- Licenses filter what a quotation may hold (§5.9): quotations are base, configured blocks need the
  Configurator, the portal needs the Portal.

**Non-goals** (not now)
- Prices to portal customers on a draft, except configured blocks on models set to show indicative
  prices (today's rule). A posted quotation shows SAP's prices.
- Orders straight from the portal. A reorder is a quotation; staff copy it to an order as today.
- Per-line progress. A quotation has one step, the furthest its documents reached.
- BP catalog numbers, special prices or SAP price lists on the draft: SAP prices plain lines on post.
- "Change and quote" from an ordered-before configured item; backlog; complaints.
- Migrating existing data.

**Anti-goals** (a failure even if it works)
- A customer seeing or quoting an item another company ordered, or another company's quotation.
  Fenced on the session's CardCode, read live from SAP for posted quotations.
- A customer's action writing to SAP. Staff post every quotation.
- Two owners of a quotation's lines at once (a Confire copy and SAP's).
- A configured block's lines edited apart from its configuration: the document and the
  configuration would disagree.
- A down SAP agent breaking drafting. Drafts are Postgres; SAP parts of a page fail on their own.
- An add-on reachable when it is off (staff app, portal, assistant, MCP, direct oRPC).

## 3. Decided with the founder

1. The quotation is the record; no request entity. Reason: it is what salespeople use, and it
   matches SAP B1 + Beas configurator on-prem.
2. Lines: existing item or new item, each configured or not; a quotation holds n configurations.
3. **A configured line is a block of lines** (option B): the configuration's items at each picked
   quantity, extra quantities as SAP alternative lines, all tagged with the configuration. Edit
   reopens the configurator and rewrites only that block.
4. **Assignee = the SAP sales employee** on the quotation. Reuse the SAP field and remove Confire's
   assignee code.
5. **Portal items: only what the company has ordered before**, for now.
6. **Approach C**: a draft in Confire, SAP from posting on.
7. **One list**: every SAP quotation shows in Confire, also those made in the SAP client; a
   quotation not posted to SAP is a draft.
8. **One lifecycle**: staff-made quotations reach the portal customer too, who accepts or asks for
   changes. "In review" becomes the draft status.
9. **Licensing**: quotations, step and timeline are base; configured blocks need the Configurator.

## 4. Approaches

Where a quotation lives:

- **A — Confire keeps a full copy and pushes it to SAP.** Drafting survives SAP being down, but two
  copies of every line exist, and edits made in the SAP client are overwritten or conflict. It is
  the extra layer the founder rejected.
- **B — The SAP quotation is the record from the start.** Purest, but a customer's draft would be
  written to SAP, SAP refuses a quotation without a customer, and nobody drafts while SAP is down.
- **C — A draft in Confire, SAP from posting on (picked).** The draft is stored in SAP's own
  Quotations shape; posting creates the SAP quotation, which from then on owns header and lines.
  Confire keeps step, timeline, files and configurations. One form, two sources behind one seam.

How a configured line maps to the document:

- **A — one line per configuration** (Beas): closest to SAP's flat grid, but hera's two-item runs
  and quantity breaks would not fit.
- **B — a block of lines (picked)**: keeps joint-cost runs and quantity breaks; SAP receives what
  it receives today.

Which quotations Confire lists: only its own (two lists called Quotations, rejected) or **every SAP
quotation with Confire's side joined (picked)**.

## 5. Design

### 5.1 Data (one migration, `db:generate`)

> Superseded by `2026-12-07-configure-lines-design.md`.

- **`quotation`** (new): Confire's side of a quotation. Step columns written only by
  `lifecycle.ts`; the rest only by the new `quotations/` module. A row exists for every draft, and
  for a quotation made in the SAP client from the first Confire write that needs one (a comment, a
  file, a block, a move, a portal answer); opening one writes nothing.
  - `id`, `tenant_id`
  - `from_portal` boolean: drafted in the portal. Its CardCode is the creating company's, locked.
  - `draft` jsonb: the quotation while unposted: a header with SAP's field names
    (`ENTITY_PROFILES.Quotations.editable`) and typed lines (`item`, `new`, `block`). The master
    until posted, then null. A configured block is one `{ kind: "block", configId }` line, which
    fixes its position among plain lines; its real lines are never stored (§5.3). The form reads one
    view shape for a draft and a posted quotation alike (plan Task 9, `QuotationView`).
  - `client_private`: the customer's draft not yet sent (today's meaning). Staff never see one.
  - Staff-side list fields: `card_code`, `card_name`, `sales_person_code`, `doc_num`, `doc_total`,
    `currency`. Before posting, written from `draft` in the same UPDATE; after, from every SAP read
    or write of the document Confire makes (post, update, form open, walk). Used by the staff board,
    home figures and notification routing, **never by the portal fence** (§5.7).
    `shortcut: an edit made in the SAP client shows on the board after Confire next reads that
    quotation; read the fields from sap_cache if that lag hurts.`
  - `step`, `step_at`, `created_by`, `created_at`, `updated_at`.
  - `b1_doc_entry`, `b1_company`, `quoted_at`, `sap_step_at`; unique on
    `(tenant_id, b1_company, b1_doc_entry)` where posted: one Confire side per SAP quotation.
  - No `name`: a quotation is called by its number once posted, "Draft" + date before, with the
    customer's reference (`NumAtCard`) beside it when set.
- **`configuration`** gains `quotation_id` (not null, cascade) and loses `customer`, `step`,
  `step_at`, `client_private`, `portal_card_code`, `assignee_id`, `b1_doc_entry`, `b1_company`,
  `quoted_at`, `sap_step_at`. It keeps `name` (the block's label), `model_id`, the inputs, the
  calculation, `selection`, `sources`, `quoted_value`, `quoted_cost`.
- **`configuration_event` → `quotation_event`**, keyed by `quotation_id`, plus `configuration_id`
  (nullable) for events about one block (`revised`). Frozen `inputs` / `prices` in `moved` and
  `quoted` payloads become a map by configuration id. The `assigned` kind goes; `submitted` and
  `withdrawn` are added (§5.4).
- **`configuration_file` → `quotation_file`**, keyed by `quotation_id`. **The tenant branding logo
  rows (`configuration_id` null) are kept by the migration.**
- **`deal_configuration` → `deal_quotation`**.
- `assistant_thread.configuration_id` stays: a thread is about one configured block.
- The migration drops every configuration, event, non-logo file, deal link, assistant thread tied
  to a configuration, and notification pointing at one.

### 5.2 The quotation form and its lines

> Superseded by `2026-12-07-configure-lines-design.md`.

One form for both apps: the declared Quotations object page (`features/docs/documents.tsx`, the
shared `ObjectPage`), its `UiSource` reading the Confire draft before posting and SAP after. Any
SAP quotation opens in it, however it was made.

```
Quotation · Draft 6 Dec 2026                      [ Post to SAP ]
Customer  Fagor Arrasate S.Coop.   Sales employee  Ane Etxeberria
Valid to  6 Jan 2027               Customer ref.   PO-8812
 #  Item                   Qty     Price
 1  BI-120 Bisagra inox    200      1.20
 2  New: soporte a medida   50       —                     (new item)
 ⚙ Fagor 38553-73-30-152 · ALUMIGRAF                     [ Edit ]
 3  38553-73-30              1    120.00
 4  38553-73-31              1     95.00
 5  38553-73-30             10     84.00   alternative
 6  38553-73-31             10     66.00   alternative
[ Add item ] [ Add new item ] [ Add configured product ]
```

- **Existing item**: an `ItemCode` and a quantity. Staff pick from SAP Items; portal customers
  from ordered-before (§5.7). Staff may type a price; an empty price is SAP's, set on post.
- **New item, not configured**: description, quantity, optional code, files on the timeline. It
  posts on the workspace's **generic new-item** (a new SAP setting beside the models' own
  `pricing.quoteItemCode`), its code in `U_CF_ItemCode`, so the existing Quotations → Orders copy
  creates the real item (`doc-copy.ts` part lines). A copy with a new-item line and no code is
  refused, naming the line.
- **Configured block**: Add configured product picks a model (portal: published models) and opens
  the configurator on a new configuration of this quotation. The block's lines are read-only in
  the form and rebuilt from the configuration whenever read (`buildQuoteLines`), as the quote page
  does today. Edit opens `…/quotations/drafts/$id/configurations/$cid` (today's `ConfigProcessPage`).
  Duplicate a block within its quotation; Remove deletes the configuration.
- Header: `ENTITY_PROFILES.Quotations.editable` as today (CardCode, dates, Comments,
  SalesPersonCode, DocCurrency, NumAtCard). A portal customer edits NumAtCard and Comments only.
- A staff draft may have no customer yet; posting requires one.
- A draft can be deleted (with its blocks); a posted quotation is cancelled or closed in SAP.

### 5.3 Posting and editing after posting

> Superseded by `2026-12-07-configure-lines-design.md`.

- **Post to SAP** (staff, on a staff-visible draft): the server builds the payload: the draft
  header, plain lines as stored, each placeholder expanded through `buildQuoteLines` (tagged
  `U_CF_Config`, extra quantities as `dlt_Alternative`). Then `entity-write.ts` create with the
  `U_CF_Key` check-then-create; `enterFixed(quoted)`; each block's `quoted_value` / `quoted_cost`
  frozen; `draft` set to null and the list fields taken from SAP's response.
  `configs.quoteDraft` / `configs.createQuote` and `QuoteCreatePage` are replaced by this.
- **After posting** the form reads the SAP quotation. Editing keeps today's reopen rule: staff move
  it back to Draft, edit, and **Update** sends the change and re-enters `quoted`. Header and plain
  lines: SAP update with ETag (412 → `CONFLICT`). A block: today's per-configuration rewrite
  (`B1S-ReplaceCollectionsOnPatch`, other lines kept by `LineNum`). Adding a block to a posted
  quotation appends its lines the same way. A quotation SAP has closed is re-quoted as a new SAP
  quotation (today's §7.3 rule). A reopened quotation is Draft while its SAP document stays open.
- The SAP access check (`prepareWrite`) applies to every post and update: Quotations create/update
  rights in Settings → Users.

### 5.4 One lifecycle (`@confire/db/lifecycle`)

`LIFECYCLES.request` / `internal`, `LifecycleKind` and `kindOf` go. Every quotation runs one list:

| Step | Turn | Entered by |
|---|---|---|
| `draft` | staff (the customer while `client_private`) | creation, a reopen, the customer asking for changes |
| `quoted` (fixed) | customer | posting (and Update after a reopen) |
| `accepted` | staff | the customer in the portal, or staff recording the customer's yes |
| `ordered`, `in_production`, `delivered`, `invoiced`, `reclamation` (fixed) | staff | SAP and Beas documents, as today |
| `declined` (outcome lost) | staff | staff (customer said no, or staff gave up; it replaces `lost`) |

- **Draft is every quotation not posted to SAP** (old `draft`, `submitted` and `in_review`). A
  customer's unsent draft is `client_private`. **Submit** clears `client_private` (event
  `submitted`, staff told); **Withdraw** sets it again while nothing has happened since (event
  `withdrawn`, today's undo rule). Both go through `lifecycle.ts`, the only writer.
- Customer moves: Submit / Withdraw on a draft of their own; on `quoted`, Accept or Request
  changes (→ `draft`). Allowed on any posted quotation to their CardCode, staff-made or SAP-made.
- Staff moves: today's (any custom step to any other, `quoted` → `draft` is a reopen); fixed steps
  only through `enterFixed`. `canEdit`: on `draft`, the customer while `client_private`, staff
  otherwise.
- A Confire side created for a SAP-made quotation starts at the step its documents reached
  (`quoted` when nothing descends from it).
- `movesFor`, `fixedTarget`, `journeyOf` (the journey: draft · quoted · accepted · ordered · …),
  `stepState`, `stepColor` and `lifecycle-sql.ts` take the one lifecycle. `move`, `enterFixed`,
  `assertWritable` take a quotation id. `assign` goes (§5.5).

### 5.5 Sales employee (the assignee)

> Superseded by `2026-12-07-configure-lines-design.md`.

- The quotation's `SalesPersonCode` is the assignee. A portal draft starts with the customer's
  default sales employee from SAP (the BP's `SalesPersonCode`, read on creation; none = empty). A
  staff draft starts with the creator's own sales employee (`salesPersonOf`, the user menu pick).
- Notifications for staff go to the members whose own sales employee equals the quotation's; when
  none match, to every eligible staff member (today's no-assignee fallback). "Mine" on lists and
  home figures is the quotation's `SalesPersonCode` = the user's (posted: `withMine` on the SAP
  list, as today; board and drafts: `sales_person_code`).
- Removed: `configuration.assignee_id`, `lifecycle.ts` `assign`, `requests.assign` /
  `assignable`, Reassign in `RequestOverview.tsx`, the `assigned` event and `request.assigned`
  notification, `assigneeOrStaff`, and their tests. Reassigning is changing the sales employee
  field on the form. The CRM's own `deal.assignee_id` is not part of this.
- The user's own sales employee stays their own pick (`ui-views.ts`); its comment changes, since it
  now routes notifications too.

### 5.6 The document walk (`doc-chain.ts`)

The root is the quotation's `b1_doc_entry` in `b1_company`. Every line of it belongs to the
quotation, so `lineOwners`, `QuotationOwners` and the untagged-line rule go: the walk follows all
lines' descendants (orders, deliveries, invoices, Beas work orders and reclamations) and the step is
`furthestOf` them. `U_CF_Config` stays on lines: block rewrites and the form's grouping need it.
`quotationsBehind` (a document → its quotation) is unchanged.

### 5.7 Portal

- **Quotations list**: the company's drafts (Confire: its own private ones and those it sent) plus
  every SAP quotation of the session's CardCode, read live from SAP as Documents reads them today
  (`portal/orpc/docs.ts`), with Confire's step joined by DocEntry. List and board by step.
  **Documents drops quotations** (orders, deliveries, invoices stay): they live under Quotations.
- **Fence**: a draft by its `draft.CardCode` (locked to the creating company); a posted quotation by
  a live SAP read checked against the session's CardCode (`portal/doc-fields.ts` filters fields).
  The CardCode is always the session's company (`portal/orpc/base.ts`), never an input. A staff
  draft is never visible in the portal, nor its history: what is written while it is an unposted staff draft
  (its creation, comments, files, moves) stays internal after posting, decided at write time (`lifecycle.ts`).
  Staff share a comment or file explicitly: the composer and the API default to internal, and an assistant
  drop is always internal. A customer's timeline names no SAP company.
- **Ordered before**: one stored SQL query (SQLQueries, the `CHAIN_SQL` / `open-counts.ts`
  pattern), parameters `:card` and `:since` (today minus 24 months): the lines of that CardCode's
  quotations, orders, deliveries and invoices (one UNION ALL branch each, 2026-12-10), documents not
  cancelled, items valid, not frozen, sales items. Grouped per `ItemCode` (description,
  last ordered date and quantity), latest first, minus every generic item (the models'
  `quoteItemCode` and the generic new-item). No price leaves the server. Read live with
  `retry: false`; page-capped with a `shortcut:` comment. Keep the live-verified SQLQueries limits
  in `doc-chain.ts` (no `BETWEEN`, no parameters inside `IN (…)`).
- **Drafting** (buyers and owners; viewers read): New quotation creates a private draft. Add item
  (ordered-before), Add new item, Add configured product (Configurator). **Submit is validated at
  the trust boundary**: at least one line, each plain line's ItemCode in ordered-before (one read),
  quantities > 0, blocks calculated; otherwise refused naming the line.
- **Posted**: the customer sees the SAP quotation with its prices and Accepts or Requests changes,
  whoever made it. A SAP-made quotation gets its Confire side on that answer.
- Pages: **Home · Quotations · Documents · Company**. `/requests/…` and `/projects/…` URLs are
  removed (no compatibility).

### 5.8 Staff app

- Nav: **Quotations** replaces Configurations, Requests and the SAP Quotations entity page: drafts
  first (Confire, `client_private` excluded), then every SAP quotation newest first (the existing
  B1 list). The list shows no step column: a draft's DocumentStatus is `draft`, Confire's value
  beside SAP's (Open, Closed); the seeded Open views list `draft` and Open, and SAP is never asked
  for `draft`. The step is on the board and the quotation's page. The API keeps a `Step` filter,
  which narrows the list to quotations with a Confire side; the board shows those only. Filters:
  status, customer, mine, from portal.
- The quotation page: the form, the progress bar and the timeline with files (the shared project
  page of `2026-11-06-client-project-page-design.md`). A block opens its configurator page.
  Staff see the timeline only when the customer is on the portal (`quotations.get`'s `onPortal`:
  made there, or its CardCode has a `portal_company`): a conversation needs someone on the other
  side. The progress bar keeps its dates either way.
- Gone: the standalone Configurations list, Copy to Quotation from it, `configurations/new`,
  `configurations/quote`, `QuoteCreatePage`, `RequestOverview`'s Reassign. Duplicating a quotation
  copies its draft (or, posted, its SAP header and plain lines) and blocks into a new draft.

### 5.9 Licenses

> Superseded by `2026-12-07-configure-lines-design.md`.

| What | Needs |
|---|---|
| Staff quotations: list, draft, item and new-item lines, post, step, timeline | base |
| Configured blocks (staff) | Configurator |
| Portal quotations: list, drafts, item and new-item lines, answers | Portal |
| Configured blocks on portal quotations | Portal + Configurator |

`requireLicense("requests")` and `LicenseNeed` `"requests"` go; adding or editing a block checks
Configurator, portal procedures check Portal. Off hides and refuses and deletes nothing (licensing
spec). The licensing spec's packaging table is updated: step and timeline move from Configurator
to base; "Configurator and Portal" becomes configured products in the portal.

### 5.10 Everything else that read a configuration

> Superseded by `2026-12-07-configure-lines-design.md`.

- **Assistant and MCP** (tools are the procedures): `configs_create` → create a draft quotation
  with a block; `configs_calculate`, `configs_get`, `configs_select`, `configs_similar`,
  `configs_queryPage` stay on a block; `post_quotation` → `quotations.post` (a SAP write: a
  proposal, MCP elicitation); `requests_rows` / `configs_rows` → `quotations.rows`; `read_request`
  proposes model and customer and creates a draft quotation with a block. `skills.ts` and
  `model-guide.ts` texts follow. Prompt prefix rule: the tool list changes with the deploy only.
- **CRM**: a deal lists its quotations (`deal_quotation`).
- **Home**, **reports** (`reports/confire.ts`), **notifications** (`notify.ts`; types `request.*`
  → `quotation.*`, links to quotations), **document mail** (`document_sent` on the quotation's
  timeline), **files** (`quotation_file`): read the quotation where they read the configuration.

### 5.11 Items table mandatory

> Superseded by `2026-12-07-configure-lines-design.md`.

Already built on branch `items-table-mandatory` (aa7cc4b): `check.ts` refuses a model without an
items table, `buildQuoteLines` has no one-line fallback, `QUOTE_NO_ITEMS` refuses a block with no
rows. Merged first; a block's lines are its items table.

### 5.12 Texts and docs

New keys in en, es and eu, both apps (es "Ofertas", eu "Eskaintzak"; Basque: no hyphenated
compounds). Portal mails reworded for quotations. CLAUDE.md: domain map (Lifecycle, Portal),
single writers (`quotation.step`, `client_private`, `quotation_event` → `lifecycle.ts`; `quotation`
and `configuration` → `quotations/`), licensing line, layout. `docs/*.md` operator guides that
mention requests or configurations.

## 6. Constraints that bind

- Tenancy: the membership join is the tenant boundary; portal reads are fenced by CardCode; staff
  queries filter out external roles.
- The server is the one source of every figure: block lines and prices are built server-side.
- SAP writes: ETag on updates, `U_CF_Key` on creates, SAP access in `prepareWrite`; the assistant
  proposes and MCP elicits.
- No `readAll`; every SAP read is page-capped.
- Architecture test: no feature imports another's router; `platform/` imports no feature; the list
  of folder pairs importing each other may only shrink.
- `bun run db:generate` migration committed; the deploy refuses a schema without one.

## 7. Plan order (one branch, merged once)

1. Merge `items-table-mandatory`.
2. Schema and migration; the one lifecycle in `@confire/db/lifecycle` and `lifecycle.ts`; the
   `quotations/` module (draft writes, post, update, lazy Confire side); the walk.
3. Staff app: the Quotations list/board, the form with the three line kinds, block pages.
4. Portal: Quotations list/pages, Documents without quotations, ordered-before, submit validation.
5. Sales employee routing; assistant, MCP, CRM, home, reports, notifications, mail ported.
6. Licenses, texts, CLAUDE.md and operator docs.

About 113 non-test files reference `configuration` or `portalCardCode` today; their tests are
ported with them.

## 8. Left to the builder

- Folder layout (`quotations/` beside `configurator/` and `lifecycle/`) and procedure names.
- How the `UiSource` seam switches between draft and SAP, and how the list joins Confire's columns
  onto a SAP page (the `docs.ts` per-page join is the pattern).
- The shape of per-configuration `inputs` / `prices` in event payloads.
- The ordered-before page cap, and whether it groups in SQL or in Confire (whichever SQLQueries on
  hera accepts).
- Verify on hera: the `OITM` validity columns; B1 PATCH appending lines without `LineNum`.

## 9. Calls made without the founder (check these)

- **Reading of "in review becomes draft"**: every unposted quotation is `draft`; `submitted` and
  `in_review` go, and a customer's unsent draft is `client_private`. Submit / Withdraw flip it.
- `declined` replaces the internal lifecycle's `lost`.
- Documents in the portal drops quotations; they live under Quotations.
- Quotations drop `name`; a draft is "Draft" + date, a posted one its number.
- Staff may type a price on a plain line; empty = SAP's price on post.
- A generic new-item SAP setting; a new-item line needs a code before it can be ordered.
- After posting, editing follows today's reopen rule; Update re-enters `quoted`.
- A portal draft's sales employee defaults to the BP's; a staff draft's to the creator's.
- No notification when the sales employee changes (the `assigned` notification goes).
- Staff-side list fields mirrored from SAP on Confire's own reads (the `shortcut:` in §5.1).
- Portal texts: "Ofertas" / "Eskaintzak".
