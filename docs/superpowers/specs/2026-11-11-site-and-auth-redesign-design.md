# confire.ai and the sign-in pages, redesigned

Date: 2026-11-11. Status: design, awaiting the owner's approval. Nothing is built.

Replaces the look, the page structure and the demo form of
`2026-10-30-marketing-site-design.md` (its §5.3–5.6, §6 and §9's fields) and the look of
`2026-10-31-auth-pages-redesign-design.md`. Everything else in those two stands: Astro and static
files, no UI5 Web Components, the colour rule and the prebuild, languages and URLs, consent, hosting
and deploy, SEO and the quality gates, every function of the auth pages.

Product truth is `PRODUCT.md`; the page brief and its direction contract are
`apps/site/.impeccable/surfaces/apps-site-src-pages-lang-index-astro.md`. Lines marked **(my call)**
are the designer's, not the owner's words.

## 1. Why

The owner's verdict on today's site: generic styling, not every feature shown, no wow factor. It is
also not yet a sales funnel: nothing qualifies a lead, and the
second half of what Confire does (the portal, project follow-up, reports, AI over SAP) is a row of
tiles. The sign-in pages share that look and should change with it.

## 2. Goals

1. A visitor from an SME manufacturer on SAP Business One understands the offer in the first screen
   and can ask for the demo from anywhere on any page.
2. The site looks like nothing else in the SAP Business One market and like Confire only: **the page
   is a sales quotation being written** (owner's pick, "The Quotation Itself").
3. Every solution is explained with the real product on screen (owner, after factorial.es): AI
   auto-configuration, the configurator, quotations in SAP, the customer portal, project follow-up,
   reports, Ask your SAP (assistant and MCP), security.
4. The demo request arrives qualified: ERP, quotations per month, role.
5. The sign-in pages wear the same look with no change in behaviour.

## 3. Non-goals

- Pricing, customer stories, a blog, a resources section, a by-sector menu.
- A sales video, or a slot for one (owner, 2026-11-11): the hero's own animation and the product
  screens do that job.
- Translating the product screens: snapshots are English at launch, as the app mostly is.
- Any change to what the auth pages do, or to sign-in branding rules.

## 4. Anti-goals

- **Anything invented.** No customer names, logos, ratings, testimonials, counts, measured
  before/after figures or prices. Figures inside product visuals are illustrative and say so once per
  page (footer line). The site states no "days today" number at all **(my call)**.
- Blurring reports and MCP: saved reports are built in Confire's own assistant; over MCP an external
  AI reads, totals and proposes writes that post only after the user accepts.
- The founder as a CV: only the problems he solved in plants; no employer, no credentials list, no
  private email or phone.
- A real company's data in a snapshot. Tenant `hera` is never captured.
- A generic SaaS page with the quotation as a costume: a split hero with a screenshot, icon cards
  that show no product, a dark security band.

## 5. The look: one quotation, Fiori Horizon

Still Horizon's variables, the 72 typeface and SAP's icons in plain HTML and CSS (old spec §5.1–5.2).

- **Ground.** Deep blue, one formula for both schemes:
  `color-mix(in srgb, var(--sapBrandColor) 50%, var(--sapContent_ShadowColor))` (Morning `#11539d`,
  Evening `#003879`); text on it is `--sapButton_Emphasized_TextColor`, white in both. One formula
  because the sign-in pages follow UI5's loaded theme, not a media query.
- **Sheet.** Paper (`--sapGroup_ContentBackground`) on the ground, a soft shadow, square corners
  (4 px at most). Content lives on sheets; the ground carries navigation, offers and actions.
- **Document parts**, the site's component set: letterhead (title, number, heavy ink rule),
  label-over-value fields, ruled line table with right-aligned tabular figures, totals block, the
  green "Posted to SAP" stamp (positive colour, slight rotation), attachments (a card leaning on the
  sheet's edge: an email, a drawing, a snapshot), remarks (small print at a sheet's foot).
- **Type.** 72 Black for headlines and totals, Bold for labels, Regular for text. Headline on the
  hero sheet about 48 px at 1440, 32 px on a phone.
- **Colour roles.** Ink and brand blue everywhere; positive green for posted/done; the assistant's
  violet **only** where the AI does the work (the caret, extracted values, the chat). Contrast AA in
  both schemes.
- **Buttons.** On the ground: paper fill, brand text (primary), ghost outline (secondary). On a
  sheet: Fiori's emphasized button. The nav's "Book a demo" is a pill, always visible, also on
  phones.
- **One order in every chapter:** what arrived, what Confire did, the figure.
- **Motion** (CSS only; reduced motion shows the end state): the hero's third line is typed under
  the violet caret, the total settles, the stamp lands; about 10 s, once, then rests **(my call:
  once, not a loop)**. Sheets rise slightly on scroll where `animation-timeline: view()` exists.

## 6. The home page

One claim per section, a short headline, the demo action after every second section.

### 6.1 Hero
The first viewport of the direction contract: the sheet (letterhead "Sales Quotation · No. · SAP
Business One"), the headline on it ("From a customer's request to a priced SAP quotation. In
minutes."), four header fields, a line table with two lines filled, one being written, one empty,
the total; the customer's email leaning on the left edge, its extracted values marked violet and
tied to their lines. On the ground at the right: the offer in three lines ("See it on one of your
own products. 30 minutes. Bring a real customer request."), **Book a demo**, and **See the product**, which
scrolls to the solution switcher.
The example is a conveyor quoted from a customer's email (owner), an invented company.

The hero is HTML, not an image: it translates, follows the scheme and animates.

**Phone.** The sheet fills the width with a 12 px ground margin; the offer and both actions sit
directly under the headline on the sheet; the email becomes a two-line strip above the line table.

### 6.2 Compatibility strip
"Works with" SAP Business One, Beas Manufacturing, Microsoft 365, Claude, ChatGPT, as text marks
(no third-party logos **(my call)**: no licence question), with "Confire is not affiliated with SAP."
This is where Factorial shows customer logos; Confire has none and shows none.

### 6.3 The problem
Two pains, each an attachment on a sheet: (1) the quotation that takes an inbox, a spreadsheet and
the one engineer who knows the rules, then retyping into SAP; (2) after it is sent, nobody (staff or
the customer) sees where the project stands without asking.

### 6.4 The solution switcher
Eight tabs (§7), each: headline, one paragraph, "More about …" link to its page, one real snapshot.
Radio inputs and `:checked`, so it works without JavaScript and every tab's text is in the HTML.
The tab row scrolls sideways on a phone. Images in hidden panels are `loading="lazy"`.

### 6.5 Ask your SAP
A question typed to the assistant and its answer (a total computed by SAP, a proposed change shown
before → after with Post/Discard), and the same question asked from Claude over MCP. States the
report/MCP difference in one sentence.

### 6.6 By role
Four exclusive `<details name="role">`: CEO, head of sales, engineering, IT. Each: the pain in that
person's words, what Confire shows them, one small snapshot.

### 6.7 How we work with you
Three sheets, each with a link: **the demo** (30 minutes, your product modelled and quoted live),
**security** (credentials stay on your server; link to the security page), **setup** (one installer
on the SAP server, a pairing code, your first model built with you). No pricing card.

### 6.8 Who is behind it
The founder through problems solved in plants (the list in `PRODUCT.md`), signed as the document's
"Sales employee". `SITE.founderPhoto` empty renders initials.

### 6.9 FAQ
Today's questions plus one per solution, phrased as buyers search; `FAQPage` JSON-LD.

### 6.10 The offer: a quotation addressed to the visitor
A second sheet: "Sales Quotation · To: your company", one line ("Live demo on your product ·
30 min · EUR 0.00"), and its header fields are the form (§8). The same component closes every
solution page, so the nav pill and every "Book a demo" link to `#demo` on the page they are on
**(my call: no separate /demo/ page)**.

## 7. Solutions: menu, tab and page

The nav's **Product** opens a native `popover` (no JavaScript): each solution with its SAP icon, name
and one line. Other nav items: Security (`/product/security/`), Sign in, the language menu, the pill.

| Slug (`/product/<slug>/`) | Name | Promise |
|---|---|---|
| `ai-quoting` | AI auto-configuration | An email, PDF or drawing becomes a filled configuration, a source on every value, a question when something is missing |
| `configurator` | Configurator and model builder | Your rules, BOM, routing and SAP price lists; cost and price per quantity; quoting goes on while SAP is offline |
| `sap-quotations` | Quotations in SAP | Posted exactly once, alternatives as one offer, copied to order, printed in SAP's layout, mailed from your Microsoft 365 |
| `customer-portal` | Customer portal | Invited customers request, approve and see their own quotations, orders, deliveries and invoices |
| `project-tracking` | Project follow-up | Request to invoice on one timeline, for staff and for the customer |
| `reports` | Reports | Asked for in words, every figure computed by SAP, a filter bar, tiles on the home page |
| `ask-your-sap` | Ask your SAP | The built-in assistant and the MCP server for Claude and ChatGPT; nothing is posted without your accept |
| `security` | Security and SAP connection | SAP credentials never leave your server; an allowlist; outbound tunnel, no inbound ports |

**A solution page** (one Astro template, content from the dictionaries): breadcrumb; a sheet with the
H1 (keyword plus benefit, e.g. "Customer portal for SAP Business One"), a lead and the demo action;
the main snapshot under "See how it works"; three benefits, each with a small snapshot; links to two
neighbouring solutions; three to five questions (`FAQPage`); the offer sheet. The security page
shows a diagram drawn in HTML and a snapshot of Settings → SAP agent (pairing code and health) instead
of app screens; the setup wizard itself is a Windows program the capture script cannot reach.

Copy: `solutions` in `src/i18n/en.ts` keyed by slug (English's shape is the type); es and eu follow.

## 8. The demo form and its qualification

One form, no steps (Factorial's is one card with two qualifying selects; steps would need
JavaScript) **(my call)**. Fields: name, work email, company, **ERP** (SAP Business One · SAP
Business One with Beas · another SAP product · another ERP), **quotations per month** (under 10 ·
10–50 · 50–200 · over 200), **role** (owner or management · sales · engineering · IT · other), and
an optional "What brought you here?". The honeypot, the rate limit and the awaited mail stay.

- When the ERP is not SAP Business One, a note appears under the select (CSS `:has()`): "Confire
  works on SAP Business One today. Send it anyway and I will write when that changes."
- `demo-request.ts`: `setup` becomes `erp`; `volume` and `role` are added, all three enums. A pure
  `demoFit(fields)` (tested) returns `call` (SAP Business One, 10 or more a month, a role other than
  "other"), `email` (SAP Business One otherwise) or `not-b1`, and the mail's subject starts with that
  tag; the mail lists the three answers first. Every request still reaches the inbox.
- One thanks page for all three: a reply within one working day. The error page keeps its contact
  address; the request stays in the server log as today.

## 9. Product snapshots

Real captures of the running app, reproducible by a script, so a UI change regenerates them.

- **Data:** `scripts/seed-demo.ts` creates a demo workspace: the conveyor model with its masterdata
  and a cached price list (the configurator reads Postgres only), a portal company with projects in
  several statuses, a stored chat and a report with its last run. Names are invented.
- **Capture:** `apps/site/scripts/snapshots.ts`, `playwright-core` (already the site's dev
  dependency) against `bun run dev`: signs in, emulates the colour scheme (the app follows the OS),
  answers the live SAP reads with `page.route` fixtures kept beside the script, and writes
  `src/assets/snapshots/<name>-{light,dark}.png` at 2× plus `snapshots.json` (name, route, date,
  commit) as each image's provenance. Run by hand; the PNGs are committed.
- **Use:** Astro's `<Picture>` (AVIF/WebP, widths, `width`/`height` set), the dark file under
  `media="(prefers-color-scheme: dark)"`, a one-sentence `alt` telling what the screen shows, lazy
  below the first screen. A snapshot sits on the ground as an attachment, framed by a thin paper
  border.
- **List:** one main snapshot per solution (the seven app solutions) and up to three small ones
  (element captures) each, about twenty in all. The builder picks the exact screens from the pages
  named in the table of §7.

## 10. The sign-in pages

`packages/ui/src/auth/AuthLayout.tsx` and `.css` only: the exports and their props stay as they are,
so no page changes. The ground replaces the glows and the dot grid; the card becomes a sheet with a
letterhead (the brand left, as today: Confire's, or the supplier's on the portal's invitation pages);
the headline moves onto the sheet (the column that holds `AuthHead` and `AuthCard` is the sheet, and
the card inside it loses its own rim, since the two are siblings in every page); fields are label-over-value; the primary button is the sheet's
emphasized button; confirmation states get the green stamp instead of the tile where the state is
"done". Morning and Evening follow the theme UI5 has loaded, as today. Each `index.html`'s first
paint colour becomes the ground, so the step from confire.ai still has no flash.

## 11. Technology and gates

Unchanged from the old spec §7–§12 with these additions:
- New pages enter the sitemap, `llms.txt` and hreflang like the others; solution pages carry
  `BreadcrumbList`.
- First-view transfer stays ≤ 200 KB: the hero is HTML and every snapshot is lazy.
- No new runtime JavaScript: popovers, radios, `<details name>`, `:has()` and scroll-driven
  animation are native, each with a readable fallback (content simply visible).
- The old landing components and `landing.css` are deleted, not kept beside the new ones; the
  prebuild's variable list (`brand-contract.txt`) regenerates.
- The site's dist and browser tests (`bun run test:site`) and the demo route's tests are rewritten
  for the new pages and fields; the auth pages' behaviour tests must pass untouched.
- The build ends with impeccable's finish review and `DESIGN.md`.

## 12. Build order

1. Tokens, the document components, navigation and the home page with HTML placeholders where
   snapshots go.
2. The demo form and `demoFit`.
3. The demo workspace seed and the capture script; snapshots into the switcher.
4. The eight solution pages.
5. The sign-in pages.
6. es and eu copy, gates, finish review.

## 13. Calls I made

- The funnel's order and every section's content (owner: "you know better sales strategies").
- No "days today" figure; no third-party logos in the compatibility strip.
- One form without steps; the fit tag in the mail subject; one thanks page.
- No `/demo/` page: the offer sheet closes every page.
- The hero animation plays once.
- Snapshots in English only, light and dark; the hero and the security diagram stay HTML.
- The sign-in pages are a restyle of one component; no page file changes.

## 14. The owner provides before launch

A founder photo; the public contact address; a check that the example's
invented company names are nobody's real company; pixel and analytics IDs; a read of the Spanish and
Basque copy.
