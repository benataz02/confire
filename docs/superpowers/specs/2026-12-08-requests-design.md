# Requests: a portal customer's unposted quotation is its own record

> Amends `2026-12-06-quotations-design.md` (§5.1, §5.4, §5.7, §5.8) and `2026-12-07-configure-lines-design.md`
> (§5.2, §5.8). Decided with the founder, 2026-12-08.

## 1. Intent

Staff never store an unposted quotation: they quote in SAP's create form and Save posts it. The only unposted
quotation is a portal customer's. It stops being a `quotation` row at step `draft` and becomes a **Request**: its
own table, its own pages (`/Requests`, both apps) and its own API (`requests.*`). `quotation` is then only
Confire's side of a SAP quotation.

## 2. Decided

- **Data.** `request` (new): `id`, `tenant_id`, `card_code` (the fence: the creating company's, locked),
  `card_name`, `sales_person_code`, `header` and `lines` (SAP's field names, no price), `status`
  (`private` · `submitted` · `declined`), `created_by`, `created_at`, `updated_at`.
  `quotation_event`, `quotation_file` and `configuration` gain `request_id` (cascade); `quotation_event.quotation_id`
  becomes nullable. An event, file or configuration belongs to a request or to a quotation, never both.
- `quotation` loses `draft` and `client_private`; `from_portal` stays (posted from a request: the customer answers
  it). The lifecycle loses step `draft`: a quotation starts at `quoted`.
- The migration **drops** every unposted quotation (dev data; the branch is unmerged).
- **Request rules** (`@confire/db/lifecycle`): the customer edits, configures and deletes its request while
  `private`; Submit `private → submitted`; Withdraw `submitted → private` while nothing happened since; staff Decline
  `submitted → declined`. Staff never edit its header or lines (they post it from SAP's create form), but its
  configurations are theirs once sent, as they configure its lines while posting.
- **Posting** (`quotations.post` with `requestId`): the quotation side is created at `quoted` (`from_portal`), the
  request's events, files and configurations move to it in the same transaction, and the request row is deleted.
- **Writers.** `requests/requests.ts`: a request's header, lines, its configurations' link (the customer's drafts its
  lines name, configure-lines spec §5.8), lines copy and delete, its deletion.
  `lifecycle.ts` stays the only writer of `quotation_event` and files, and writes `request.status` (create, submit,
  withdraw, decline).
- **URLs**, every one on SAP's `/<Entity>` pattern:
  - staff: `/Requests` (submitted and declined), `/Requests/<id>` (SAP's create form filled from it: Save posts it,
    Decline declines it); no staff create.
  - portal: `/Requests`, `/Requests#create` (a new request's form, as the staff create forms: nothing is stored until
    its Save, `requests.create` with the reference, comments and lines, which opens its page), `/Requests/<id>`
    (`?config=<cid>`: the configurator over the form, configure-lines spec §5.7); `/Quotations`, `/Quotations/<DocEntry>`. Gone: `/quotations/new`,
    `/quotations/<id>`, `/quotations/sap/<DocEntry>`, staff `/Quotations?quotation=<id>#create`.
- Quotations lists (both apps) are SAP's quotations only, Confire's step joined by DocEntry; DocumentStatus `draft`
  goes.
