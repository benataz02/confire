---
name: Confire
description: AI quoting for manufacturers on SAP Business One. The marketing site (apps/site): a quiet light page, one brand violet, the product drawn as recomposed UI cards with SAP Horizon inside them.
colors:
  bg: "#f6f6f3"
  surface: "#ffffff"
  ink: "#111216"
  ink-2: "#4a4e57"
  ink-3: "#686d77"
  line: "#e3e3de"
  line-2: "#d3d3cd"
  brand: "#5a3cf4"
  brand-hover: "#4a2bdf"
  brand-ink: "#4b2fd6"
  brand-wash: "#efecff"
  stage: "#ecebf3"
  stage-line: "#dcdaea"
  hz-blue: "#0064d9"
  hz-shell: "#f5f6f7"
  hz-label: "#556b82"
  hz-line: "#d9dee3"
  hz-pos: "#256f3a"
  hz-pos-wash: "#f5fae5"
  hz-crit: "#aa5808"
  hz-crit-wash: "#fff8d6"
typography:
  display:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "clamp(2.5rem, 1.35rem + 4.1vw, 4.75rem)"
    fontWeight: 720
    lineHeight: 1.02
    letterSpacing: "-0.038em"
    fontVariation: "'wdth' 114"
  headline:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "clamp(2rem, 1.3rem + 2.4vw, 3.25rem)"
    fontWeight: 700
    lineHeight: 1.06
    letterSpacing: "-0.032em"
    fontVariation: "'wdth' 114"
  title:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "-0.012em"
    fontVariation: "'wdth' 106"
  lead:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "clamp(1.125rem, 1.02rem + .4vw, 1.3125rem)"
    fontWeight: 400
    lineHeight: 1.55
  body:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Mona Sans, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.4
  sap-text:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  field: "10px"
  card: "14px"
  panel: "18px"
  offer: "22px"
  stage: "28px"
  pill: "999px"
spacing:
  pad-phone: "1.25rem"
  pad-tablet: "2rem"
  pad-wide: "3rem"
  max: "76rem"
  section: "clamp(4.5rem, 3rem + 6vw, 8.5rem)"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    padding: "0 1.125rem"
    height: "2.75rem"
  button-primary-hover:
    backgroundColor: "{colors.brand-hover}"
  button-primary-lg:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    padding: "0 1.625rem"
    height: "3.25rem"
  button-quiet:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 1.125rem"
    height: "2.75rem"
  link:
    textColor: "{colors.brand-ink}"
  chip-ai:
    backgroundColor: "{colors.brand-wash}"
    textColor: "{colors.brand-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: ".1875rem .5625rem"
  chip-pos:
    backgroundColor: "{colors.hz-pos-wash}"
    textColor: "{colors.hz-pos}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: ".1875rem .5625rem"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: ".6875rem .875rem"
    height: "3rem"
  ui-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
  ui-bar-sap:
    backgroundColor: "{colors.hz-shell}"
    textColor: "{colors.ink}"
    typography: "{typography.sap-text}"
  stage:
    backgroundColor: "{colors.stage}"
    rounded: "{rounded.stage}"
    padding: "1.25rem"
---

# Design System: Confire

Scope: the marketing site (`apps/site`, under `.site`) and the pages before an app (sign-in, onboarding, invitations: `packages/ui/src/auth`, under `.auth`), both drawn from `packages/brand/brand.css`. The app, the portal and the admin panel are SAP Fiori Horizon and outside this document.

## Overview

**Creative North Star: "The Working Demo on a Quiet Desk"**

A calm, light product page that a manufacturer's CEO or sales head reads by day, at a desk or on a phone. The ground is a warm near-white grey, type is near-black ink, and content sits on white cards lifted by long, soft shadows. One violet, taken from the logo, carries every action and marks every value the AI read. Everything else is neutral, so the violet always means something.

The product is the proof, so it is drawn, never screenshotted: each view is the one moment of a screen that matters, rebuilt in HTML as a white app card (it translates, stays sharp, and the figures add up). Those cards rest on a tinted violet-grey stage. Inside the drawn SAP quotation, and only there, SAP's own Horizon look appears (the 72 face, SAP blue item codes, a shell-grey title bar, the green "posted" chip) as the accent that says "this is your SAP".

Display type is Mona Sans pushed wide on its width axis and set tight; body type is the same face at normal width. Headings are centred over their sections; the page reads top to bottom as one centred column of claims, each proven by a drawn card under it.

**Key Characteristics:**
- Light only (`color-scheme: light`), warm grey ground, white cards, ink type.
- One brand violet for the action and for AI-extracted values; nothing decorative is violet.
- Product drawn as recomposed UI cards on a tinted stage; no screenshots.
- Horizon's face and blue only inside drawn SAP screens.
- Mona Sans, display at width 114 with negative tracking.
- Soft, long, ink-tinted shadows; no glow, no gradient chrome.

## Colors

A warm neutral page with one saturated violet, plus a borrowed Horizon set that lives inside the drawn SAP UI.

### Primary
- **Logo Violet** (brand): the primary button, the "Book a demo" nav pill, focus outlines, icons in menus and tabs, the active timeline dot, the dashed tunnel line, the highlighted report bar. Hover deepens to **Pressed Violet** (brand-hover).
- **Violet Ink** (brand-ink): violet as text: links, the active step title, AI chips, the selected price row, the guide step numbers. Darker than the brand so it passes on white and on its wash.
- **Violet Wash** (brand-wash): the background behind what the AI read (the marked values in the drawn email, AI chips, the current price row, input focus ring, avatar disc, text selection).

### Secondary
- **Stage Lilac-Grey** (stage) with **Stage Rule** (stage-line): the tinted ground under every piece of drawn product (the hero demo stage, solution panels, article stages) and its 1px border.

### Tertiary (Horizon, the accent)
- **SAP Blue** (hz-blue): item codes in the drawn quotation and the SAP document icon. Nowhere else.
- **Horizon Shell** (hz-shell), **Horizon Label** (hz-label), **Horizon Rule** (hz-line): the SAP quotation's title bar, field labels and table rules.
- **Posted Green** (hz-pos on hz-pos-wash): the "Posted to SAP" chip and the positive state in drawn UI.
- **Critical Amber** (hz-crit on hz-crit-wash): warning chips in drawn UI; the site also uses it for invalid form fields and the "not SAP Business One" note on the demo form.

### Neutral
- **Warm Paper** (bg): the page ground; also the AI chat bubble and menu hover.
- **White** (surface): cards, the footer band, form fields, popovers, the sticky nav's base.
- **Ink** (ink): headings and body text; the visitor's chat bubble.
- **Ink 2** (ink-2): leads, secondary paragraphs. **Ink 3** (ink-3): captions, meta, placeholders, icon fills.
- **Hairline** (line) and **Strong Hairline** (line-2): card and section borders; field and quiet-button borders.

### Named Rules
**The Raw-Colour Rule.** Raw colour values live only in `packages/brand/brand.css` (`@confire/brand`); everything else is a variable or a `color-mix()` of variables. `scripts/prebuild.ts` fails the build otherwise.

**The Violet Means Something Rule.** Violet is the action or what the AI extracted. It is never a decorative fill, a section ground, or a heading colour.

**The Horizon-Inside Rule.** The 72 face, SAP blue and the Horizon shell appear only inside drawn SAP UI (the quotation card, the server in the security diagram). The page around them is Confire's own.

## Typography

**Display Font:** Mona Sans (variable, weight 200–900, width 75–125, self-hosted), with system-ui fallback
**Body Font:** Mona Sans at width 100
**SAP Font:** 72 (Regular, Bold), only inside drawn SAP screens

**Character:** One family doing two voices: wide and tight for claims, normal width for reading. The width axis is the display voice, not a second typeface.

### Hierarchy
- **Display** (720, up to 4.75rem, line-height 1.02, tracking -0.038em, width 114): page h1. The home hero caps it lower (clamp to 4.25rem, max 17em wide); article heads at 4rem; plain pages at 3.5rem.
- **Headline** (700, up to 3.25rem, 1.06, -0.032em, width 114): section h2, centred with its lead.
- **Title** (650, 1.1875rem, 1.3, -0.012em, width 106): card and list titles; larger titles (1.375rem, -0.02em) for the "how we work" columns and benefits.
- **Lead** (400, up to 1.3125rem, 1.55, ink-2, max 40rem): the line under every headline.
- **Body** (400, 1.0625rem, 1.6): prose capped at 68–70ch.
- **Label** (600, .75rem): chips; drawn-UI captions at .75–.8125rem in ink-3 or hz-label.
- Figures use tabular numerals, right-aligned (`.num`).

### Named Rules
**The Wide Claim Rule.** h1 and h2 take `font-stretch: 114%` with negative tracking; h3/h4 take 106%; body and UI text stay at 100%.

**The No Eyebrow Rule.** Headings stand alone: no kicker or small-caps label above them. Footer column titles are plain ink-3 at .875rem, sentence case.

## Layout

One centred column, max width 76rem, side padding 1.25rem on phones, 2rem from 600px, 3rem from 1440px. Sections are separated by a fluid gap (4.5rem to 8.5rem) above, with section heads centred (title, lead) and more space above than below. Text blocks are capped (lead 40–46rem, FAQ 50rem, prose 48rem).

The hero is centred: h1, lead, primary and quiet actions, a trust line; the stage starts inside the first viewport, on phones too. The stage holds three step tabs over three cards: three columns from 960px (the active card rises 6px with the lift shadow), one card at a time below. Solution panels go text-plus-art from 960px (1fr / 1.35fr); paired drawn cards offset the second by 2.5–3rem. Breakpoints in use: 600, 700, 800, 860, 900 (nav switches to desktop), 960px. Tabs scroll horizontally with snap on phones.

## Elevation & Depth

Lifted, not layered: white cards on the warm ground, raised by two-part ink-tinted shadows (a tight 1–2px contact shadow plus a long, negative-spread drop). Shadows are always `color-mix()` of ink, never black or coloured. The stage itself is flat and tinted; only cards on it cast shadow. The sticky nav is translucent ground with a backdrop blur and a hairline, not a shadow.

### Shadow Vocabulary
- **Card** (`0 1px 2px ink 6%, 0 14px 34px -14px ink 22%`): drawn UI cards, the demo offer card, popovers, the active step tab, the compare table, hovered neighbour links.
- **Lift** (`0 2px 4px ink 6%, 0 26px 50px -20px ink 30%`): the current card on the hero stage.
- **Button** (`inset 0 1px 0 surface 25%, 0 6px 14px -8px ink 45%`): primary buttons only.

### Named Rules
**The No Glow Rule.** No coloured shadows, glows or gradient fills as chrome. The only gradient in the build is the dashed tunnel line in the security diagram, drawn with a repeating gradient.

## Shapes

Generously round and consistent by scale: 999px pills for every button, tab and chip; 10px for fields and inline notes; 14px for cards and popovers; 18px for solution art panels; 22px for the demo offer card; 28px for the stage. Borders are 1px hairlines; a 2px ink top rule heads each column of the "how we work" and guide-step lists. Check marks are drawn with rotated borders in violet.

## Components

### Buttons
- **Shape:** full pill (999px), 2.75rem high (3.25rem large, 2.5rem in the nav).
- **Primary:** violet with white text, weight 600, with the button shadow; hover deepens the violet; active nudges down 1px.
- **Quiet:** white with a strong hairline; hover darkens the border to ink-3.
- **Link:** violet-ink, weight 600, arrow icon that slides 3px on hover.
- **Focus:** 2px violet outline, 3px offset.

### Chips
- **Style:** pill, .75rem weight 600, optional 11px icon. AI (violet ink on wash) marks what the AI read; Posted (green on green wash) and Critical (amber on amber wash) come from Horizon; Plain is ink-2 on the ground.

### Cards / Containers
- **App card (drawn UI):** white, 1px hairline, 14px radius, card shadow, .875rem text; a title bar with icon and a hairline under it, then a 1rem body, optional note row in ink-3.
- **SAP variant:** title bar in Horizon shell grey and the 72 face, SAP-blue icon; body in 72 with hz-label captions and hz-line rules.
- **Stage:** lilac-grey, 1px stage rule, 28px radius, 0.75–1.25rem padding; drawn cards only.
- **Offer card:** white, 22px radius, card shadow, pitch beside form from 960px.

### Inputs / Fields
- **Style:** white, strong hairline, 10px radius, 3rem min height, 1rem text.
- **Hover:** border to ink-3. **Focus:** violet border plus a 4px violet-wash ring, no outline.
- **Error:** `:user-invalid` turns the border critical amber.

### Navigation
- Sticky, 4rem, translucent ground (88%) with blur and a bottom hairline. Logo left; quiet nav buttons (weight 500, ink 5% hover fill); violet "Book a demo" pill last. Menus are native popovers styled as white cards (14px, card shadow); the Product menu lists solutions with violet icons, then the guides. Below 900px the links collapse into one menu.

### The Working Demo (signature)
- Three step tabs (radio inputs, so it works without script) over three drawn cards: the customer's email with violet-marked values, the configuration with a source chip per field, the SAP quotation with posted chip and total. The active tab turns white with the card shadow and a violet title; a 2px violet bar fills under it over 4.8s while the stage auto-advances on screen. Each step replays its own entrance (marks wash in, rows rise from a slight blur, chips pop) with `cubic-bezier(.16, 1, .3, 1)`; reduced motion turns it all off.

## Do's and Don'ts

### Do:
- **Do** draw the product as white app cards on the lilac-grey stage, one moment per card, with figures that add up.
- **Do** keep violet for the action and AI-extracted values; use violet-ink for violet text.
- **Do** put new colours in `packages/brand/brand.css` and reach them through variables or `color-mix()`.
- **Do** set h1/h2 at width 114 with negative tracking, and centre section heads over their lead.
- **Do** use the two-part ink-tinted shadows (card, lift) and the radius scale (10, 14, 18, 22, 28, pill).
- **Do** mark illustrative figures as illustrative under each stage.

### Don't:
- **Don't** use screenshots of the product.
- **Don't** use the 72 face, SAP blue or the Horizon shell outside drawn SAP UI.
- **Don't** use a blue or dark ground, a dark mode, or a split hero.
- **Don't** add gradient fills, glows or coloured shadows as chrome.
- **Don't** put eyebrows or kickers above headings.
- **Don't** write a raw colour outside `packages/brand/brand.css`.
