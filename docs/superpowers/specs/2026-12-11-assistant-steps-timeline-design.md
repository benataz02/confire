# Assistant steps as a timeline (2026-12-11)

## Intent

The agent's work between its words (`Steps.tsx`: its thinking and each non-decision tool call) is redrawn
like claude.ai's tool timeline, in plain HTML: no UI5 web components in the steps or in what they found.
The look is calmer and lighter than a stack of Fiori cards; it stays in the SAP theme through its CSS
variables.

## Goals, non-goals

- Goal: the run's header folds and unfolds the run; inside, a timeline (an icon per step, joined by a thin
  line) where nothing is clickable but the results.
- Goal: a step's results drawn under its line, always (no per-step expander). A result row is clickable only
  when it is a record with a page: a quotation opens `/Quotations/<DocEntry>`, a request `/Requests/<id>`, a
  SAP document or partner its page when the reader may open it (`documentItems`' `canOpen`). "Open all N"
  under a list that has more.
- Non-goal: the decision cards (`steps.ts` `DECISION`: read_request, extract_values, ask_user,
  post_quotation, b1_write, b1_copy, masterdata_propose) keep UI5 and `cards/kit.tsx`.
- Non-goal: no change to what a step says (`stepSummary`, the i18n texts) or how parts become blocks.
- Anti-goal: raw request/response JSON (claude.ai's connector view): staff can't read it.

## Approaches

- **A (picked): plain result box.** Lists become compact rows; one object (a configuration, the month
  overview, the values written) label/value lines. Reuses the `data.ts` row builders.
- B: the UI5 cards inside the new timeline. Smallest, but UI5 stays in the steps.
- C: request/response JSON. Rejected above.

## The look

```
live:    ⟳ Looking up quotations…                 (label shimmers)
folded:  Read SAP · Wrote the values · +2   ›     (muted; chevron turns when open)
open:    ◯ Thought
         │  muted italic text, scrolls past ~12rem
         ⊙ Looked up quotations          5 read
         │  ╭───────────────────────────────╮
         │  │ Q-1042  Acme S.L.     1.240 € │   rows clickable: they open the quotation
         │  │ Open all 38                   │
         │  ╰───────────────────────────────╯
         ⊙ Wrote the values             4 written
         │  ╭───────────────────────────────╮
         │  │ Width   1200   RFQ.pdf p.1    │   not clickable
         │  ╰───────────────────────────────╯
```

- Header: while live, the running step's progress text with a shimmer; folded, the last two step labels
  joined by ` · ` and `+N` for the rest (no sentence grammar, safe in en/es/eu). Open while live, folded
  once it answers, the user's own fold kept (as today).
- Icons: plain `<svg>` from `@ui5/webcomponents-icons/dist/v5/<name>.js` `pathData`/`viewBox` (SAP's
  shapes, no `ui5-icon`). Running: a CSS spinner ring. Error: the step's line and its text in
  `--sapNegativeTextColor`. Stopped: the stop glyph.
- Result box: `--sapList_Background`, `--sapList_BorderColor` hairline, `--sapTile_BorderCornerRadius`;
  rows title + muted description + right-aligned info (its state colour); hover/focus background on
  clickable rows only (`--sapList_Hover_Background`), which are `<button>`s for the keyboard. Five rows,
  then "Show N more" inside the box.
- Motion: `features/assistant/assistant.css` (like `crm.css`) holds the shimmer and spinner keyframes;
  `prefers-reduced-motion` stops both.

## Results per tool (the box)

| Tool | Box |
|---|---|
| requests_rows, entities_rows | rows from `requestItems` / `documentItems`, linked; Open all |
| configs_queryPage, configs_similar, configs_models | rows, not linked |
| configs_get, configs_select | lines: missing, lowest unit price per quantity, picked total |
| configs_calculate | lines: each value written and its source |
| home_overview | lines: the four home figures |
| timeline_list | rows: the last five events (date, what happened), not linked |
| configs_create, anything else | no box |

The UI5 cards only steps used (`ConfigCard`, `ChangedCard`, `OverviewCard`, `HistoryCard`, the list and
object cases in `ToolCard`) are deleted; `renderTool` keeps the decision cards.

## Left to the builder

Exact spacing, the icon per tool family (search, read, write, think), row text truncation.
