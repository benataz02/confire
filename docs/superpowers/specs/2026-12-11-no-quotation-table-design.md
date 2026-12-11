# No quotation table: SAP keeps quotations, the portal request keeps its story

> Amends `2026-12-06-quotations-design.md` (§5.1 the side, §5.4 the lifecycle, §5.8 lists and board),
> `2026-12-08-requests-design.md` (posting deletes the request), `2026-12-07-configure-lines-design.md`
> (a configuration's quotation link) and `2026-11-02-b1-tools-design.md` §5.3 (auto mode). Decided with the founder,
> 2026-12-11.

## 1. Intent

Confire stores no SAP quotation data. Today every SAP quotation Confire touches gets a `quotation` row: a copy of
SAP's list fields (`card_code`, `card_name`, `sales_person_code`, `doc_num`, `doc_total`, `currency`), a step the
walk derives from SAP documents, and a uuid every API exposes beside SAP's DocEntry (`QuotationId`). The row
existed so a configuration's timeline could carry on past posting. That story belongs to the **portal request**
alone: it stays after posting, keeps its timeline, and is the one place that records where the customer's order
stands, so the customer can always see it. A quotation staff create in Confire is a plain SAP quotation: no row,
no timeline, no step.

With it goes the assistant's **auto mode**: every SAP write by the assistant is a proposal the user posts.

## 2. Goals, non-goals, anti-goals

- **Goals.** Drop `quotation`. One key for a SAP quotation everywhere: its DocEntry. A portal request carries its
  full lifecycle, kept current by Confire's own copies and by a walk of SAP's documents when the request is opened.
  Remove auto mode and what only it needed.
- **Non-goals.** No change to posting itself (pricing, `U_CF_Key` dedup, configured lines), the create form,
  `sap_cache`, or the document chain query (`doc-chain.ts`).
- **Anti-goals.** Any store of SAP quotation fields (a "cache table" by another name). Lifecycle state for anything
  but a portal request. A request's portal fence weakened.

## 3. Approaches

- **A. The request stores the whole lifecycle after posting** (picked, after first choosing B). Lists filter on any
  status; the steps past `accepted` are SAP progress recorded on the request alone, which is the point: the
  customer sees where its order is.
- **B. The request stores Confire's own facts only** (`quoted`, `accepted`, `declined`), SAP's progress read live.
  Chosen first, then amended by the founder: the customer must see its request's progress and be notified of it.
- **C. Keep `quotation` as a thin key table** (uuid, DocEntry, step). Still a row per SAP quotation and two ids.
  Rejected.

## 4. Design

### 4.1 Data

- `quotation`: **dropped**.
- `request`:
  - gains `b1_doc_entry integer` and `b1_company text` (null until posted; set together, check constraint), a
    unique index on `(tenant_id, b1_company, b1_doc_entry)` where posted, `quoted_at`, `status_at`, and
    `sap_status_at date` (the DocDate of the document behind the furthest progress status: the walk's window and the
    portal's sub-line, as `quotation.sap_step_at` was).
  - `status`: `draft` · `submitted` · `quoted` · `accepted` · `declined` · `ordered` · `in_production` ·
    `delivered` · `invoiced`, and `reclamation` (an overlay: on while a Beas reclamation is open, back to the
    furthest status after). `private` is **renamed** `draft` (data and code).
  - A DocEntry is a pointer to SAP's record, not a copy of it.
- `quotation_event`, `quotation_file`: drop `quotation_id`; `request_id` becomes NOT NULL except for files with
  neither (the branding logo row). Table names stay (renaming is churn).
- `configuration`: `quotation_id` is replaced by `b1_doc_entry` + `b1_company` (the SAP quotation it was posted
  on): what "postable" (`post.ts`) and an update's "mine" (`updateQuotation`) test. `quoted_value` / `quoted_cost`
  stay: Confire's engine figures frozen at posting.
- `deal_quotation`: `quotation_id` is replaced by `(b1_company, b1_doc_entry)`; primary key
  `(tenant_id, b1_company, b1_doc_entry)`.
- `assistant_settings.b1_auto_write`: dropped; the `assistant:autoWrite` user state key is no longer read.
- Migration (generated, committed): existing `quotation` rows and their events, files and deal links are
  **dropped** (dev and the confire.ai demo VM only; a request-born quotation's request was deleted at posting and
  cannot be rebuilt). Configurations on a dropped quotation keep their row with `b1_doc_entry`/`b1_company` filled
  from it. `request.status = 'private'` becomes `'draft'`.

### 4.2 Rules (`@confire/db/lifecycle`)

The quotation lifecycle becomes the request's. One list fixed in code:

```
draft → submitted → quoted → accepted | declined → ordered → in_production → delivered → invoiced
                                                    reclamation (overlay)
```

- Customer: edit, configure, delete while `draft`; Submit `draft → submitted`; Withdraw `submitted → draft` while
  nothing happened since; Accept or Decline `quoted → accepted | declined` (accepting is final).
- Staff: Decline `submitted → declined`; Post `submitted → quoted` (in the post's transaction); record the
  customer's answer `quoted → accepted | declined`.
- Documents only (`fixedTarget`, as today): `ordered`, `in_production` (Beas), `delivered`, `invoiced`,
  `reclamation`. From `quoted`, `accepted` or `declined` (an order on a declined quotation still makes it ordered),
  from a document status only forward; `reclamation` in and out as an overlay. Beas statuses only with Beas.
- A quoted request's header and lines are frozen as sent: SAP holds the quotation from then on.
- `QuotationState`, `SAP_MADE`, `fromPortal` go (every request is a portal customer's). Step views, colours and
  labels (`stepState`, `stepColor`, `requestStepView`) are one set over the request's statuses.

### 4.3 How a request learns its progress

Both paths call one writer, `lifecycle.ts` (the only writer of `request.status`), which appends a `moved` event and
notifies, exactly as `enterFixed` does today:

1. **Confire's copy** (immediate): a successful copy in `entity-write.ts` already finds the quotations behind its
   sources (`quotationsBehind`, entity-write.ts:352). It walks the posted requests with those DocEntries (by the
   copying user). Best effort after the SAP write: a failure is logged, never fails the copy.
2. **Opening a request** (catch-up): the request page, staff's and the portal's, walks it once on open (the board's
   `sync` pattern: off the page's path, the page refetches when the status moved). This catches what was done in
   the SAP client, Beas production and reclamations. `advanceSapSteps` (`walk.ts`) is kept, retargeted from
   quotation sides to posted requests; its actor is `sap` unless the copy path names the user.

Only the request's customer's documents count: the request's history always shows to that customer, so a walk skips
a request whose SAP quotation's CardCode is now another's and credits only chain documents with the request's
CardCode (today's timeline shows a customer "of the documents only its own CardCode's"). A sent document lands on
the request (§4.4 Document mail) under the same rule.

Nothing walks a staff-made quotation; nothing walks in the background (no job runner).
`ponytail:` a status moves only when someone opens the request or Confire copies; a scheduled walk if customers
miss notifications.

### 4.4 Server

- **Posting** (`quotations/post.ts`): with `requestId`, the request moves to `quoted` and records DocEntry/company
  and the posted SalesPersonCode (the value Confire sent); nothing moves, nothing is deleted. Configurations get
  `b1_doc_entry`/`b1_company`. `adoptPosted`, `sideFor`, `sidesOf`, `refreshListFields`, `listFieldsOf` go. Returns
  `{ docEntry, docNum, mail }` (no `id`).
- **Quotations API** (`quotations/router.ts`): `rows` is SAP's list, live, `Key` = DocEntry, nothing joined; the
  Confire-only filters (`Step`, `FromPortal`, `outcome`, `turn`, `inStep`, `ours`) go. `board`, `sync`, `get`,
  `move`, `moves`, `timeline.*` go. `documents({ docEntry })` (the live chain: what it became) stays for the staff
  quotation page. `duplicate`, `post`, `update`, `priceLines` stay.
- **Requests API** (`requests/router.ts`, portal `portal/orpc/requests.ts`): lists filter on every status;
  `answer({ id, to: "accepted" | "declined", note? })` for the customer and for staff recording it; `progress({ id })`
  the walk on open; `get` includes `docEntry` once quoted, and the page reads SAP's quotation and its chain live by
  it. The portal shows the SAP part only when both `request.card_code` and SAP's live CardCode (`portal/proof.ts`)
  are the customer's; the request's own history always shows.
- **Portal quotations** (`portal/orpc/quotations.ts`): SAP's quotations for the customer's CardCode, live (the
  `portal/proof.ts` fence). A row posted from one of its requests carries that request's `id` and status, joined by
  DocEntry from `request`. `timeline.*` and `progress` by DocEntry go. `/Quotations/<DocEntry>` of a request-born
  quotation opens `/Requests/<id>`.
- **`b1.read` / `entities.rows`**: no `QuotationId` / `Step` on quotation rows.
- **Notifications** (`notify.ts`, `notifications.ts`): the same types, now off request events (`quoted`, `accepted`,
  `declined`, `quotation.client.order` / `.production` / `.delivery` / `.invoice`, `reclamation.opened`), routed by
  `request.sales_person_code` and the request's customer. Links point at `/Requests/<id>`.
- **Document mail** (`document-mail.ts`): `document_sent` and its PDF land on the request whose quotation the sent
  document comes from (the chain, as today); a document of a staff-made quotation leaves no record.
- **Portal blocks fence** (`portal/orpc/blocks.ts:169`): `coalesce(request.card_code, configuration.card_code)`.
- **Configurations** (`config-project.ts` `writableConfig`, `duplicate.ts`): a posted configuration
  (`b1_doc_entry` set) is staff's through `updateQuotation`, whatever its request's status; the request never writes it.
- **Home** (`home/router.ts`, `portal/orpc/home.ts`): staff tiles "awaiting customer" and "accepted" count requests
  (mine: `request.sales_person_code`); "my quoted value this month" goes. Portal home reads requests only.
- **Reports** (`reports/confire.ts`): the quotation dataset becomes the request dataset (status, dates, customer as
  the request holds it), gated by Quotations read. A stored report on the old dataset is refused by the existing
  unknown-dataset path.
- **CRM** (`crm/crm.ts`, `deals.ts`, `crm/router.ts`): `link` / `unlink` take `docEntry`; a deal's quotations are
  read live from SAP by DocEntry (one read, `DocEntry in (…)`, page-capped); the search reads SAP.
- **Assistant / MCP**:
  - Tools `quotations_get`, `quotations_rows`, `timeline_list` go. Quotations are read with `b1_read`; a request's
    history comes with `requests_get`. Prompt text naming `QuotationId` / `Step` is rewritten (`pages.ts`,
    `skills.ts`, tool descriptions).
  - **Auto mode goes**: `assistant/auto.ts`, the client-content taint (`route.ts` `Taint`, `readsClientContent`,
    `chatHasClientContent`, the `clientContent` message metadata), the workspace switch and the chat box's toggle.
    `b1.write` / `b1.copy` from the assistant always answer a proposal; MCP keeps its elicitation.

### 4.5 Frontends

- **Staff** (`apps/app`): the Quotations list is SAP's, no Step column; `features/docs/quotations/board/` goes
  (`?view=board` with it). The quotation page has no timeline, files or answer buttons. `/Requests` is a list over
  every status; its page shows, once quoted, SAP's quotation (link by DocEntry), its chain, the timeline and the
  answer action, and walks on open. Home tiles link to `/Requests` filtered by status. The chat box loses the auto
  toggle; Settings → Assistant loses the workspace switch; `ChatView.tsx`' quotation timeline reads the request when
  there is one.
- **Configurator** (`ConfigProcessPage.tsx`): a posted configuration links to `/Quotations/<DocEntry>`.
- **Portal** (`apps/portal`): the Quotations list is SAP's for the customer, no Step filters. The board
  (`features/quotations/Board.tsx`) moves to the **Requests list**, a column per status. The request page carries
  the posted quotation (live), its chain, timeline, Accept/Decline, and walks on open.
- i18n: texts for removed things go; `private` texts become `draft`; the three locales stay equal.

## 5. Left to the builder

- Order of work and file moves (`quotations/timeline.ts`, `lifecycle/walk.ts` toward `requests/`). Auto mode's
  removal is independent: its own commit, first or last.
- The exact shape of the live reads (which fields the request page and CRM list select).
- Test rewrites: every test asserting `QuotationId`, `Step`, sides, `private`, auto mode.
- Docs: operator guides in `docs/*.md` that describe steps, the board or auto mode; `CLAUDE.md`'s single-writer
  table and domain map (Quotations, Lifecycle, Portal, Assistant: "SAP writes are proposals unless auto mode").
