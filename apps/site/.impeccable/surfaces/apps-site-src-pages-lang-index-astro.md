---
version: 1
slug: "apps-site-src-pages-lang-index-astro"
primary_target: "apps/site/src/pages/[...lang]/index.astro"
related_targets: []
---

# Surface brief: the marketing landing page

- **Scope:** `apps/site`: the home page per language (en at `/`, `/es/`, `/eu/`), a Product menu, and one page per solution (owner, 2026-11-11, after factorial.es: one claim on top, breadth in the menu, a switcher and a page each, the demo action never out of reach). Mode: **Persuade**.
- **Audience and job:** a CEO, CTO or head of sales at an SME manufacturer on on-premise SAP Business One, arriving cold from an ad, search or an AI answer, often on a phone. They decide whether Confire is worth 30 minutes.
- **Action:** request the live demo (their own product modelled and quoted). The form qualifies first: ERP, quotations per month, role, what brought them; then contact details. Not on SAP Business One gets an honest "not yet"; every request reaches the inbox, tagged.
- **Proof:** the product shown working. No customers, logos, testimonials, measured figures or pricing exist; none are invented. Figures inside the document are illustrative and say so.
- **Sequence (home):** quotation hero (no sales video, owner 2026-11-11); compatibility strip (SAP Business One, Beas, Microsoft 365, Claude, ChatGPT; "not affiliated with SAP"; never customer logos); the problem (getting the quotation out, then nobody seeing where the project stands); the solution switcher; "Ask your SAP"; by role (CEO, sales, engineering, IT); how we work with you (demo on your product, security, setup); who is behind it (problems solved, no CV); FAQ; the quotation addressed to the visitor, which is the form.
- **Solutions (menu, switcher tab, own page each):** AI auto-configuration; configurator and model builder; quotations in SAP; customer portal (B2B); project follow-up, request to invoice; reports; Ask your SAP (assistant and MCP; reports are not an MCP tool); security and SAP connection. Each: a short headline, one paragraph, a "more about" link and a real product snapshot.
- **Example product (owner, 2026-11-11):** the sketch's conveyor, quoted from a customer's email, runs through the hero and every snapshot; invented company and figures, marked illustrative.
- **Snapshots:** captured by a script from the running app in Horizon, Morning and Evening, on a demo workspace with illustrative data (never tenant hera); English at launch. A solution page: keyword-plus-benefit H1, "see how it works" over a snapshot, three benefits with small snapshots, FAQ, the demo action.
- **Constraints:** static HTML and CSS, no UI5 Web Components; every colour a Horizon variable or a `color-mix()` of them; Morning and Evening by the OS; no tracking before consent; no JS-drawn content (the switcher is radio inputs and `:checked`, every tab's text in the HTML).

## Direction contract

THESIS: The page is one SAP sales quotation being written. The visitor's request goes in at the top and the posted document comes out at the bottom, and the last quotation on the page is addressed to them. It refuses the split hero with a screenshot, feature cards that show no product, and the dark security band: each solution is shown as the real screen it is, laid on the same ground as the sheet.

OWN-WORLD: A paper sheet on a deep ground mixed from Horizon brand blue and ink. Letterhead with a heavy ink rule, label-over-value header fields, a ruled line table with right-aligned figures, a totals block, a green posting stamp, attachments leaning on the sheet's edge. 72 Black for headline and totals. The assistant's violet appears only where the AI does the work; everything else is ink, brand blue and SAP's positive green. Every chapter keeps one order: what arrived, what Confire did, the figure.

STORY: The visitor recognises their own document, watches a customer's email become its lines, sees it priced from SAP data and posted once, follows it to order, delivery and invoice, then asks SAP about it. They believe it because it is the quotation SAP itself would hold. They accept the offer.

FIRST VIEWPORT: 1440 wide. Sheet 860 px, centred slightly right, running off the bottom edge. Letterhead "Sales Quotation · No. · SAP Business One"; the headline set on the sheet at about 48 px 72 Black, "In minutes." in brand blue; four header fields; a line table with two filled lines, one being written under a violet caret, one empty; total at 34 px. The customer's email leans on the sheet's left edge at a slight angle, its extracted values marked violet and tied to their lines. Right of the sheet on the ground: the offer in three lines, the primary action "Book a demo" and "See the product" beneath it, which scrolls to the solutions. Navigation sits on the ground, white.

FORM: the quotation document itself; position 1 on the ordered list, chosen by the owner over the roll's assignment (position 6, the planning board). seed:7b91050af06f9b65

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
