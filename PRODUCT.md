# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Buyers (the marketing site's visitor):** the CEO, CTO, head of sales or a salesperson at a small
  or mid-sized manufacturer running on-premise SAP Business One, often with Beas. Their products are
  configured to order, not picked from a catalogue. Today a quotation means an inbox, a spreadsheet
  and the one engineer who knows the rules, then typing it into SAP by hand. The CTO or IT lead reads
  for security before anyone signs.
- **Staff (the app):** the manufacturer's sales and engineering people, who quote, and its admins, who
  model products and connect SAP.
- **The manufacturer's customers (the portal):** invited buyers who request, approve and follow their
  own quotations, orders, deliveries and invoices.

## Product Purpose

Confire turns a customer's request (an email, a PDF, a drawing) into a configured, priced SAP Business
One sales quotation in minutes. Success for the business is qualified demo requests from SAP Business
One manufacturers; success for a user is a correct quotation posted to SAP without retyping.

## Positioning

**AI quoting for manufacturers on SAP Business One** is the wedge (owner's decision, 2026-11-11): one
sharp promise, request to SAP quotation in minutes. Everything else Confire does (the customer portal,
the assistant's chat over SAP, reports, external AI over MCP, document mail, printing) is never the
headline; it is shown as named solutions, each with real product screens: a Product menu, a switcher
on the home page and a page per solution (owner, 2026-11-11, after factorial.es). Two of those get real space on the marketing site
(owner, 2026-11-11): **project follow-up** from request to invoice, for staff and for the
manufacturer's customers in the portal, and **AI over SAP Business One** (the built-in assistant and
the MCP server for Claude/ChatGPT), which the SAP Business One market is asking for: reports and
answers out of the ERP without Crystal Reports or SQL.

What a neighbour could not truthfully copy:
- It prices from the manufacturer's own SAP data (BOM, Beas routing, SAP price lists) and posts the
  quotation SAP itself would have, exactly once.
- SAP credentials never leave the customer's server: a thin agent there holds the login and forwards
  only an allowlist of requests, outbound through an encrypted tunnel, with no inbound ports.
- Built by someone who implements SAP Business One and Beas for manufacturers.

## Operating Context

- The buyer arrives cold from LinkedIn, Instagram/Meta ads, search, or an AI assistant's answer, much
  of it on a phone.
- The sales motion is founder-led: a visitor asks for a demo, the founder replies within one working
  day, and a 30-minute call models one of the visitor's own products and quotes it live.
- Three languages, each on its own URL: English, Spanish, Basque.

## Capabilities and Constraints

- Reports (saved, with a filter bar and home tiles) are built in Confire's own assistant, every figure
  computed by SAP. Over MCP an external AI reads and totals SAP data and proposes writes, each posted
  only after the user accepts; reports are not an MCP tool. The site must not blur the two.
- Capabilities to draw on: AI extraction from email/PDF/drawing with a source on every value and a
  question when something is missing; a rule-checked configurator; cost from BOM, routing and price
  lists per quantity; idempotent write-back to SAP; quoting from cache while SAP is offline; the
  customer portal; the assistant's chat over SAP with proposals before any write; reports computed by
  SAP; external AI (Claude/ChatGPT) over MCP; document mail from the tenant's own Microsoft 365
  mailbox; printing through SAP's own layouts.
- The marketing site is static HTML and CSS with no framework runtime and **no UI5 Web Components**
  (they render only in a browser). The auth pages are React inside the two SPAs.
- Every colour is a token in `apps/site/src/styles/tokens.css` (the site's palette, plus Horizon's
  variables for the drawn SAP UI) or a `color-mix()` of them; the prebuild fails on a raw colour
  anywhere else.
- Nothing may track before consent. The apex is same-site with the app and receives its session
  cookie.
- The demo request must never be silently lost.
- The auth pages keep every function they have today; a redesign there is a restyle.
- Undecided: the public contact address, analytics and pixel IDs, legal notice data, final copy in
  Spanish and Basque.

## Brand Commitments

- Name: Confire. Logo: the blue-to-violet folded "C" (`apps/site/public/confire-logo.png`).
- The marketing site has **its own identity**, a modern product site at the craft level of factorial.es
  and enginy.ai (owner, 2026-12-01, after three direction rounds: no metaphors, no blue ground, no raw
  screenshots). SAP Fiori Horizon is the accent: it appears inside the drawn product UI, where it
  says "this is your SAP". The pages before an app (sign-in, onboarding, invitations) wear the site's
  own look through `@confire/brand` (owner, 2026-12-01). The app and the auth pages stay Horizon.
- Vocabulary is SAP Business One's and Beas's own: quotation, BOM, routing, price list, Service Layer.
- Confire is not affiliated with SAP and says so.

## Evidence on Hand

- **The product itself, shown working**, is the proof (owner's answer, 2026-11-11).
- The founder, Beñat Azkarate, is the person behind Confire and the one who runs the demo. The site
  presents him through **the problems he has solved in manufacturers' plants** (owner, 2026-11-11),
  never as a CV: implementing SAP Business One with Beas Manufacturing end to end, working out
  standard costs from real production operations, putting a production-management system into a
  plant, building the reports people needed out of SAP, and web applications over the ERP's APIs.
  No employer is named, no list of credentials, and his private email and phone never appear.
- A portrait: only the small one on the CV so far; a proper photo is the owner's to supply.
- **Absent, never to be fabricated:** named customers, logos, testimonials, case studies, measured
  before/after figures, pricing. Figures inside product visuals are illustrative and say so.
- No sales video, and the site has no slot for one (owner, 2026-11-11).

## Product Principles

1. Show the quotation being made; do not describe it.
2. Speak the buyer's SAP, not AI's vocabulary.
3. The offer is specific: your product, modelled and quoted live, in 30 minutes.
4. Security is answered before it is asked.
5. Nothing is claimed that the product or the founder cannot back today.
