# Editing a SAP document's lines, and the configurator's Edit/Save

Date: 2026-12-08. Status: draft for the founder's approval.
Touches: `2026-12-06-quotations-design.md` (§5 "After posting"), `2026-12-07-configure-lines-design.md` (its non-goal
"Configuring after posting" is reversed here), `2026-10-30-object-page-unification-design.md` (the "lines only on a
new document" rule is lifted).

## 1. Intent

Pressing Edit on a SAP document today lets a user change its header only: the lines grid stays read-only unless the
document is new (`useObjectRecord.ts` `isTableEditable`). Salespeople fix quotations and orders line by line, so Edit
has to open the lines too: change cells, add rows, delete rows, all committed by the one Save. On a quotation, a
configured line is part of that: its cells edit as in the create form, and Configure reconfigures it.

The configurator's autosave goes. It works the way SAP documents do: display, Edit, Save or Cancel.

## 2. Goals, non-goals, anti-goals

**Goals**
- Edit on an Order or a Quotation: every line cell the grid declares editable, Add line, Delete, saved by Save in
  one SAP request with the ETag.
- A posted quotation's page is the quotation form (the create form's machinery) on the SAP document: in edit mode
  its configured lines edit as in create, Configure opens the configurator, and Save writes SAP.
- The configurator (staff and portal) has Edit / Save / Cancel; nothing is stored until Save.

**Non-goals**
- DeliveryNotes and Invoices: still made by copy only, never edited from their pages.
- The assistant's and MCP's writes (`b1.write`, `post_quotation`): they keep merging lines by `LineNum` and never
  delete one. Lines deleted by a tool are a later decision.
- Reordering lines.
- A timeline event or a customer notification for an edit of a posted quotation; no lifecycle step change on Save
  (a posted quotation stays on its step).

**Anti-goals** (a failure even if it works)
- Deleting or changing a line that has moved on to another document. SAP does not stop it (§4): Confire must.
- A price on a line the user did not see: changing a line's item must not leave the old price on screen while SAP
  saves another.
- Two writers of a SAP quotation: the quotation page saves only through `quotations/post.ts`.
- A cleared cell that comes back after Save.

## 3. Decided with the founder (2026-12-08)

1. Edit opens the lines: add, delete, edit rows.
2. A configured line on a posted quotation: **every cell editable, as in create**; a typed `UnitPrice` is kept
   (already the rule: `priceLines` keeps a price that differs from `U_CF_CalcPrice`, in the form and at posting).
3. **Reconfiguring happens in the quotation's edit mode** (Configure on its lines).
4. **The configurator loses autosave and gets Edit / Save** like SAP documents, **staff and portal**.
5. Configure from a posted quotation's edit: **the configurator's Save stores the configuration and goes back to the
   quotation**, whose own Save writes SAP.
6. A posted quotation's configuration opened on its own (not from the quotation's Edit): **view only**.
7. **Delete on a configured line removes the document line, not the configuration.**
8. The probe of §4 was run on hera's test company with the founder's OK (a quotation and an order copy).

## 4. What the Service Layer does (probe, hera `ALUMIGRAF_TEST_260925`, b1s/v2, 2026-12-08)

Quotation 8391 (DocNum 261314, closed after) and order 38902 (DocNum 263518, left open: the agent allows Close on
Quotations only).

| Request | Result |
|---|---|
| `PATCH` lines `[{LineNum:0, UnitPrice:11}]`, no header | merged: line 0 updated, the other lines kept |
| `PATCH` + `B1S-ReplaceCollectionsOnPatch: true`, lines `[{LineNum:0}, {LineNum:2, Quantity:7}, {new}]` | line 0 kept **unchanged** (price, FreeText, warehouse), line 1 **deleted**, line 2 updated, the new line got LineNum 3; VisualOrder renumbered 0..2 |
| replace, `{LineNum:0, ItemCode:<other>}` | allowed; description follows the item, FreeText kept, **UnitPrice re-priced from the price list** (0 here) |
| replace, a line already copied to an order (`bost_Close`) left out | **accepted: SAP deleted it**; the order's line still names `BaseLine` 2 of a quotation line that no longer exists |
| replace, a `LineNum` the document no longer has | treated as a new line: `-5002 Falta el número de artículo; especifique uno [DocumentLines.ItemCode][line: 3]` |
| replace, a line added on a closed quotation | `-1029 [OQUT.VatSum] , 'No puede actualizarse campo (ODBC -1029)'` |
| header `PATCH` (Comments) on a closed quotation | allowed |

A line has **moved on** when `LineStatus` is `bost_Close` or `RemainingOpenQuantity < Quantity` (a partial copy:
open orders on hera show 13 open of 30). The Service Layer's line has no target fields (only `POTarget*`), so these two
are the signal.

## 5. Approaches

**Writing the lines**
- Merge `PATCH` (no header): adds and edits, never deletes. Not enough.
- `PUT` the whole document: resets every field not sent. Rejected.
- **Replace `PATCH` (picked):** every kept line sent (an untouched one as `{ LineNum }` alone), new lines without
  `LineNum`, the rest deleted, in one request under `If-Match`. Already wired: `B1Transport.updateEntity`'s
  `replaceCollections`, the agent's header allowlist, the mock agent.

**Reconfiguring a posted quotation**
- A. A working copy of the configuration, swapped in by the quotation's Save, discarded by its Cancel.
- B. Edit the posted configuration in place, with the configurator's autosave.
- **C. The founder's (picked):** the configurator gets Edit/Save; its Save stores the configuration and returns to
  the quotation form, whose Save writes SAP. The cost: see §6.7.

## 6. Design

### 6.1 The lines grid on a document page

- In edit mode the lines grid is editable when the collection is (`Editable`, i.e. `editableCollections`), for an
  existing record too: `isTableEditable` drops its `isNew` condition.
- **Locked rows**: on an existing record, a line that has moved on (§4) is read-only and cannot be deleted (a create
  form's lines are never locked: a duplicate's or a copy's may carry their source's status). `EditGrid` takes a row
  rule (`rowLocked(row)`), declared once in `documents.tsx` for the B1 documents; a locked row's cells render as read mode
  and Delete is disabled while the selection holds one. A closed document (`DocumentStatus = bost_Close`) has every
  line closed, so every row is locked; Add line is off too.
- **Item change**: picking another item on an existing line clears its `UnitPrice` on screen; SAP prices it on Save,
  as it does a new line. A price typed after the change is sent and kept.
- **Cleared cells**: on an existing line a cleared cell is sent (a string as `""`, as the header does), not stripped
  as a new line's empty cells are.

### 6.2 The server: one lines update

One function in `entity-write.ts` turns the lines the page holds into the replace `PATCH`, against a fresh read of
the document (`readBefore`):

- each sent line with a `LineNum` becomes `{ LineNum, ...the fields whose value differs from the document's }`; SAP's
  derived fields are never sent (post.ts' `DERIVED` set, moved beside it); a line without `LineNum` is sent as new;
- refused, naming the line (`VisualOrder + 1`): a `LineNum` the document does not have (a stale page; SAP would add a
  line), a moved-on line missing or with a changed field;
- posted with `replaceCollections: true` and the page's ETag (412 → `CONFLICT`).

`entities.update` uses it whenever its profile-rule payload carries a collection (Orders). It no longer takes
`Quotations`: the quotation page saves through `quotations.update` (§6.4). The tools (`schema` rule) are untouched.

### 6.3 A posted quotation's page

`/Quotations/<DocEntry>` renders the quotation form (QuotationCreate's machinery, made to serve an existing record)
instead of the generic object page: display mode, Edit, Save, Cancel; the header actions it has today (Print,
Duplicate, Copy to with the portal answers, Close).

- In edit mode: the lines grid as §6.1, Configure on its toolbar (Configurator licence), and `usePricedLines`.
- A configuration with any line moved on is frozen: its lines locked, Configure refused on them, never re-priced.
- Configure keeps the form in session storage for the trip, as create does, now with what an edit needs to resume:
  the record, its baseline and its ETag. The trail back says the quotation's number, not "New quotation".
- Prices are put on a configuration's lines only when that configuration changes during the edit (a recalculation,
  or the configurator's Save), never on opening: a posted quotation opens with SAP's prices. The first answer for
  each configuration on opening, whatever it says (a read may recalculate a stale one), is the baseline. The create
  form keeps pricing every configuration as it does today (a portal draft and a duplicate carry no prices).

### 6.4 `quotations.update` (post.ts, the one writer of SAP quotation updates)

Input: `docEntry`, `etag`, the changed header fields, the whole lines as the form holds them.

1. Write on Quotations (`staffAccessOf`), as `postQuotation`.
2. Read the document; the §6.2 checks (unknown `LineNum`, moved-on lines).
3. The configurations the lines name: each this tenant's, of no quotation (one made by Configure during this edit)
   or of this quotation's side; then `checkedConfigs`' checks (current, lines equal to its copy, a design picked).
   **The prices are the form's, not re-priced here** (unlike the post): the form keeps SAP's prices until a
   configuration changes during the edit (§6.3), and a configuration may have been recalculated meanwhile (a price
   sync), so re-pricing here would save a price nobody saw. The post keeps its `priceLines`, where the form prices
   every configuration as it goes. A configuration with a moved-on line is not checked: it is frozen.
4. The §6.2 replace `PATCH` with the header, under `If-Match`.
5. The side (`sideFor`, which makes one for a SAP-made quotation) gets the new configurations linked, and every
   configuration on the lines gets its figures frozen again from the lines as saved (`quotedFigures`). A configuration
   whose lines were all deleted stays linked, untouched.
6. The side's list fields refreshed from the re-read document (`refreshListFields`: `DocTotal` moves with the lines).

### 6.5 Configured lines in edit mode

As in create: every cell editable, a change in an engine field sends the configuration its lines
(`configs.calculate`, stored at once, as today) and re-prices it, a typed price stays. Delete removes the line; a
configuration left with fewer lines is sent them as any change; one left with none is not sent anything and stays as
it is.

### 6.6 The configurator: Edit / Save (staff `ConfigProcessPage`, portal `BlockPage`)

- **Display** shows the configuration as stored. **Edit** (where the configuration is writable) starts a buffer: the
  page's edits and the design pick accumulate in it, and each change asks the server for a **preview**, which
  propagates and calculates the buffer laid over the stored configuration **without writing**
  (`configs.preview`, portal `blocks.preview` through `portal/projection.ts`). The answer has `configs.calculate`'s
  shape, so the page draws it unchanged.
- **Save** stores the buffer in one write, conditional on the version the edit started from (a change meanwhile →
  `CONFLICT`); **Cancel** drops it (asking when there are changes); leaving with changes asks, as an object page does.
  `usePatchQueue` keeps queueing previews (one in flight); it no longer writes.
- Save is one action: the buffer's inputs and its pick together (one procedure, or the two writes in order; the
  builder's call), so a stored configuration never has the new inputs with the old pick.
- Opened from a quotation form (`?form`): the page opens in edit mode; Save stores and returns to the form; Cancel
  returns to it. A configuration made by Configure in an edit that is then cancelled stays unlinked and goes with
  `configs.create`'s existing clean-up of unposted configurations.
- A posted quotation's configuration opened on its own: view only, with the way to the quotation.
- **Writable, server side**: a configuration of a posted quotation becomes writable by staff with Write on Quotations
  (today `assertWritable` refuses once `b1DocEntry` is set). The change is in the configuration's own rule
  (`writableConfig`, `liveProject`'s `writable`), not in `assertWritable`, which also fences a portal draft and must
  keep refusing a posted one. That is what Save from the quotation's edit and the form's `configs.calculate` need; the
  "view only" of a standalone opening is the page's.
- The assistant's chip (`QuestionCard`, `configs.calculate`) keeps writing directly: a person picked it.

### 6.7 The known limit (decision 5)

The configurator's Save stores the configuration before the quotation is saved. If the user then cancels the
quotation's edit, SAP keeps the old lines and the configuration the new inputs. The next edit of that quotation
brings them back together: the form sends each configuration the lines SAP has. A price is re-put only on a
configuration that changes during that edit. This goes in the code as a `ponytail:` comment where the configurator
returns to the form.

## 7. Constraints

- ETag on every write; SAP access (`prepareWrite`, `staffAccessOf`) on every path.
- CLAUDE.md's single-writers table: "SAP quotation posts and updates" names `quotations.update` beside the post;
  `entities.update` no longer writes Quotations. The UI section's two ways to save: the configurator is no longer
  autosave.
- The configure-lines spec's non-goal "Configuring after posting" and the object-page spec's "lines only on a new
  document" are marked superseded by this spec.
- i18n en/es/eu for every new text (a moved-on line refused, the trail's quotation number, Edit/Save in the
  configurator); Basque without hyphenated compounds.
- Order 263518 on hera's test company was left open by the probe; the founder closes it in the SAP client.

## 8. Left to the builder

- The names: `rowLocked`, the lines-update function, `configs.preview` / `blocks.preview`, i18n keys.
- How the quotation form is shared between create and an existing record (one component with a mode, or two
  thin ones over shared parts).
- How the preview computes in memory: `liveProject`'s derive and `recalculate`'s enumerate/outputs over an
  overlaid row, without the write.
- Where the form keeps each configuration's baseline so the configurator's round trip does not take the changed
  configuration as a new baseline on return (§6.3): with the form in session storage is the obvious place.
- The value comparison of §6.2 normalises what the grid reformats (a date as `YYYY-MM-DD` against SAP's form).

## 9. Checks

- Server (mock agent): the lines update sends `{ LineNum }` for untouched lines, the changed fields only, new lines
  without `LineNum`, with the replace header; refuses an unknown `LineNum` and a moved-on line dropped or changed;
  `entities.update` refuses Quotations; `quotations.update` links a configuration made during the edit, re-freezes
  figures, refreshes list fields, keeps a typed price.
- The configurator: preview writes nothing (row and `updated_at` unchanged); Save stores the buffer; a Save after a
  concurrent write is `CONFLICT`; a posted quotation's configuration is writable by staff with Write on Quotations
  and refused to a customer.
- UI (`bun run test:ui`): a locked row has no editor and blocks Delete; an existing record's lines grid is editable.
- Live (hera, with the founder's OK): one quotation edited end to end through the page.
