---
version: 1
slug: "src-routes-slug-crm"
primary_target: "src/routes/$slug/crm"
related_targets: ["src/components/crm"]
---

# CRM (staff app, /crm)

Scope: the CRM's staff screens — calling desk, companies, people, deals (list + board), company and deal
object pages, CRM → Pipelines with the canvas editor; phase 2: the review queue, Runs, Settings → CRM, Fit
and intent, Find direct phone, Fill from notes / Draft follow-up. Mode: **Operate**. Spec:
docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md §5.3–5.4.

Audience: the founder (later a tenant's salespeople) cold-calling SME manufacturers on SAP B1, a few dozen
calls a day, on a laptop beside a phone. Task: call, log the outcome in seconds, follow up. Constraints:
UI5 Web Components for React only (no graph lib), Horizon variables only, texts through the bundle,
nothing sends — `tel:` / `mailto:` only.

## Direction contract

THESIS: The desk is a working queue, not a dashboard: the left column is today's calls in order, the
right column is the one call in hand, and the outcome row is the only thing a caller's hand needs. Refuses
the KPI-tile CRM home and the modal "log a call" form.

OWN-WORLD: The app's Horizon world, inherited whole: ListReport/ObjectPage shells, Card + Tag + ObjectStatus,
tabular figures, no shadows but popovers. The canvas: n8n's dotted ground as a radial-gradient of
--sapList_BorderColor on --sapBackgroundColor, step nodes as UI5 Cards, svg connectors in
--sapList_BorderColor with arrowheads, lost exits dashed. Violet only for an AI fact's ✦ (phase 2).

STORY: A caller opens the desk, sees how many calls today, takes the first, reads the brief (switchboard,
people, facts, last touch), dials the `tel:` link, presses one outcome; the next call is already open.

MEMORABLE MOMENT: Logging an outcome slides the queue on: the row leaves, the next brief is in hand.

STATES: empty desk (taught: add a company, or nothing due today), a refused channel says why inline, a
first contact asks for the art. 14 notice, a parked company shows until when.

QUALITY BAR: Fiori-native density; every control keyboard reachable; outcome row usable without the mouse.

FIRST VIEWPORT: the desk opens on the queue (count in the bar) beside the first call's brief; on a phone, the
queue alone, a tapped call full screen with its way back.

FORM: Fiori list–detail (FlexibleColumnLayout) for the desk and the review queue (same thesis: proposals by
fit beside the one in hand, A accepts, 1–6 reject with a reason, the next comes into hand); Fit and intent as
two lists side by side — status, rule, the quote with its ✦ link (assistant violet toward the title colour) —
never one number; ListReport / ObjectPage for the records; the
canvas as an ordered chain, the settings column opening only while a step is selected.

seed: none (pinned) — the structure was chosen by the user (queue + brief side by side); the canvas is
pinned by the spec's mock.
