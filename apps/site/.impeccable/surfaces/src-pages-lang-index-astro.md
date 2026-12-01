---
version: 1
slug: "src-pages-lang-index-astro"
primary_target: "src/pages/[...lang]/index.astro"
related_targets: []
---

# Surface brief: the marketing landing page

- **Scope:** `apps/site`: the home page per language (en at `/`, `/es/`, `/eu/`), the Product menu, one page per solution, and search-intent pages in English and Spanish (owner, 2026-12-01: "Home + SEO pages", "both at once"). Mode: **Persuade**.
- **Audience and job:** a CEO, CTO or head of sales at an SME manufacturer on on-premise SAP Business One, arriving cold from an ad, search or an AI answer, often on a phone. They decide whether Confire is worth 30 minutes.
- **Action:** request the live demo (their own product modelled and quoted). The form qualifies first: ERP, quotations per month, role, what brought them; then contact details. Not on SAP Business One gets an honest "not yet"; every request reaches the inbox, tagged.
- **Proof:** the product shown working, drawn as recomposed UI (never raw screenshots, owner 2026-12-01). A named pilot customer with an approved quote (owner, 2026-12-01). Its name, logo and words are the owner's to supply; until then the slot renders nothing. No other customers, figures or pricing; figures in product visuals are illustrative and say so.
- **Owner's verdict on the previous page (2026-12-01):** too much like SAP, a blue ground, raw screenshots that look odd, weak for search and AI answers. Must not feel like generic AI SaaS or run long. Reference craft: factorial.es, enginy.ai.
- **Sequence (home, short):** centred hero with the working demo under it; the pilot's quote beside the action; solutions as tabs, each a recomposed UI fragment; how we work with you (demo on your product, security, setup); who is behind it; FAQ; the demo form.
- **Search pages (en + es):** CPQ for SAP Business One; quoting with Beas Manufacturing; AI for SAP Business One (assistant and MCP; reports are not an MCP tool). Each: keyword H1, an answer in the first paragraph, how it works with UI fragments, an honest manual-vs-Confire table with no figures, FAQ with FAQPage schema, the demo action, a visible updated date.
- **Constraints:** static HTML and CSS; small inline scripts only for progressive behaviour (content is all in the HTML); no tracking before consent; colours only from the site's token file.

## Direction contract

THESIS: The promise is said once, centred, and proven right under it: a request turns into an SAP quotation before the visitor scrolls. It refuses the split hero, the blue ground, raw screenshots, and gradient-and-glow AI chrome.

OWN-WORLD: A quiet light page (near-white warm grey ground, ink type, white cards with soft long shadows), one brand violet taken from the logo for the action and for what the AI extracted, a tinted violet-grey stage under the demo. Mona Sans, tight display tracking. The product is drawn as recomposed UI cards; inside them, and only there, SAP's Horizon (72, SAP blue, green "posted") appears as the accent that says "this is your SAP".

STORY: The visitor reads one sentence, watches their customer's email become configured lines and a priced SAP quotation, sees the pilot vouch for it, opens the solution that matters to their role, learns the credentials never leave their server, and books 30 minutes on their own product.

FIRST VIEWPORT: 1440 wide. Nav: logo, Product, Solutions by search page, Security, language, Sign in, a violet "Book a demo" pill. Centred: the H1 at about 72 px over two lines, a subhead, the violet primary action and a quiet "How it works", a trust line. Below, starting above the fold: the full-width tinted stage with step tabs (Request, Configure, Quote in SAP) over three cards; the steps advance on their own and on click.

FORM: The Working Demo with the category standard's centred hero (the owner's steer), a grounded direction from the safer-register round after two re-rolls. seed:4116cbd6a5a78945

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
