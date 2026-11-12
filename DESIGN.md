---
name: Confire
description: AI quoting for manufacturers on SAP Business One. The marketing site and sign-in pages, drawn as a sales quotation on a deep blue ground.
colors:
  ground: "#11529d"
  on-ground: "#ffffff"
  on-ground-2: "#cbd9e9"
  ground-line: "#4578b2"
  paper: "#ffffff"
  ink: "#131e29"
  label: "#556b82"
  brand-blue: "#0070f2"
  link-blue: "#0064d9"
  highlight-blue: "#0064d9"
  hairline: "#e5e5e5"
  field-wash: "#f5f6f7"
  posting-green: "#256f3a"
  assistant-violet: "#5d36ff"
  ai-ink: "#412dae"
typography:
  display:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "clamp(2.5rem, 1.25rem + 4.6vw, 4.75rem)"
    fontWeight: 900
    lineHeight: 1.03
    letterSpacing: "-0.03em"
  headline-sheet:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "clamp(2rem, 1.2rem + 2.2vw, 3rem)"
    fontWeight: 900
    lineHeight: 1.05
    letterSpacing: "-0.012em"
  headline:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "clamp(1.75rem, 1rem + 2.2vw, 2.75rem)"
    fontWeight: 900
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  total:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "clamp(1.5rem, 1rem + 1.6vw, 2.125rem)"
    fontWeight: 900
    lineHeight: 1.1
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  letterhead:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "clamp(1.125rem, 1rem + 0.5vw, 1.375rem)"
    fontWeight: 900
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title:
    fontFamily: "72-Bold, 72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
  small:
    fontFamily: "72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "72-Bold, 72, 72full, Arial, Helvetica, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 700
    lineHeight: 1.3
rounded:
  sheet: "4px"
  chip: "1rem"
  pill: "2rem"
spacing:
  pad-phone: "1rem"
  pad-tablet: "2rem"
  pad-wide: "3rem"
  gutter: "1.5rem"
  sheet-width: "53.75rem"
  page-max: "76rem"
components:
  sheet:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
    padding: "clamp(1.25rem, .75rem + 2.5vw, 3rem)"
  button-primary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.link-blue}"
    typography: "{typography.small}"
    rounded: "{rounded.sheet}"
    padding: "0 1.125rem"
    height: "2.75rem"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.on-ground}"
    rounded: "{rounded.sheet}"
    padding: "0 1.125rem"
    height: "2.75rem"
  button-emphasized:
    backgroundColor: "{colors.brand-blue}"
    textColor: "{colors.on-ground}"
    rounded: "{rounded.sheet}"
    padding: "0 1.125rem"
    height: "2.75rem"
  pill:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.link-blue}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "2.5rem"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
    padding: ".625rem .75rem"
    height: "2.75rem"
  status-ai:
    textColor: "{colors.ai-ink}"
    rounded: "{rounded.chip}"
    padding: ".1875rem .5rem"
  stamp:
    textColor: "{colors.posting-green}"
    rounded: "{rounded.sheet}"
    padding: ".375rem .75rem"
---

# Design System: Confire

## Overview

**Creative North Star: "The Posted Quotation"**

Every surface is a SAP Business One sales quotation: a sheet of white paper lying on a deep blue ground, with a letterhead over a heavy ink rule, label-over-value header fields, a ruled line table with right-aligned figures, a totals block in 72 Black and a green posting stamp. Content sits on sheets. Headlines, navigation and the offer sit on the ground, in white. Visitors should recognise the document, because it is the one SAP itself would hold.

The material is SAP's own. Every colour is a SAP Horizon theme variable or a `color-mix()` of them, so Morning and Evening follow the OS (the sign-in pages follow UI5's loaded theme) and a rebrand overrides variables rather than code. The site's prebuild fails the build on a raw colour, and `brand-contract.txt` lists the variables a future `brand.css` may override. The hex values in the frontmatter are Morning's resolved values, given for portability. Code always uses the variable expression recorded in the sidecar's `canonical`.

Density is that of a business document: tabular numbers, small bold labels, ruled rows, little decoration. Depth comes from paper resting on the ground and from attachments leaning on a sheet's edge. Proof is the product itself. Screens are real captures, and figures inside a document are illustrative and labelled as illustrative.

**Key Characteristics:**
- One deep ground in both themes, mixed from brand blue and Horizon's shadow colour.
- White paper sheets with 4px corners and a soft two-layer drop shadow.
- Heavy 3px ink rules under letterheads and over totals. Lighter rules divide rows.
- 72 throughout, with 72 Black for display, headlines, letterheads and totals.
- Assistant violet appears only where the AI does the work.
- Real product screenshots, each with recorded provenance.

## Colors

The palette is ink, brand blue and SAP's positive green on white paper over a deep blue ground, with violet held back for the AI.

### Primary
- **Deep Quotation Blue** (ground): the page itself, the sticky shell bar and the footer. It is one formula in both themes, `color-mix(in srgb, var(--sapBrandColor) 50%, var(--sapContent_ShadowColor))`, which is deep blue in Morning (#11529d) and in Evening (#003879). The sign-in frame (`packages/ui/src/auth/AuthLayout.css`) repeats the formula exactly.
- **Horizon Brand Blue** (`--sapBrandColor`): the emphasized button on a sheet, the security diagram's agent outline, Product menu icons, the focus-ring wash on fields.
- **Link Blue** (`--sapLinkColor`): links on paper, and the label on paper-coloured buttons and the pill.
- **Highlight Blue** (`--sapHighlightColor`): used once, on the hero headline's closing phrase ("In minutes.").

### Secondary
- **Assistant Violet** (`--sapAssistant_Background`) and **AI Ink** (`color-mix(in oklab, var(--sapAssistant_Background) 62%, var(--sapTitleColor))`), with **AI Wash** (14% violet over transparent): the writing caret, extracted values marked in the customer's email, the line the AI filled, the AI status chip and the assistant's tile on sign-in.

### Tertiary
- **Posting Green** (`--sapPositiveColor`): the posting stamp, the sign-in "done" tile and the security diagram's "no inbound ports" note. Status chips use Horizon's positive, informative, critical and negative text and element colours as tinted washes.

### Neutral
- **Paper** (`--sapGroup_ContentBackground`): sheets, attachments, popovers, the consent slip and paper-coloured buttons.
- **Ink** (`--sapTextColor`, titles `--sapTitleColor`): text on paper, and the heavy rules.
- **Label Slate** (`--sapContent_LabelColor`): field labels, table headers, secondary paragraphs on paper.
- **On-ground White** (`--sapButton_Emphasized_TextColor`) and **On-ground Mist** (78% white over the ground): text on the ground. **Ground Line** (22% white) draws borders on the ground.
- **List Hairline** (`--sapList_BorderColor`): row dividers, the attachment's rim, snapshot frames.
- **Field Wash** (`--sapBackgroundColor`): the "you" turn in a chat, snapshot backing, prefix boxes.

### Named Rules
**The Variable-Only Rule.** Every colour is a Horizon variable or a `color-mix()` of them. A hex, `rgb()` or named colour fails the site's build. The only exceptions are the Google and Microsoft glyphs on sign-in.

**The Violet Means AI Rule.** Assistant violet appears only where the AI does the work: what it extracted, what it wrote, the assistant itself. Never use it for decoration or emphasis.

**The One Ground Rule.** The ground is the same formula in Morning and Evening. Never use a separate dark band or a second ground colour for a section.

## Typography

**Display Font:** 72 (SAP's typeface, self-hosted from SAP's theming package), with the metric-matched `72full` Arial fallback
**Body Font:** 72
**Label Font:** 72-Bold through `--sapFontHeaderFamily`

**Character:** A single family carries the whole page. Black (900) gives the document's display voice, Bold sets the labels, Regular the body. `72full` is Arial reshaped to 72's metrics (size-adjust and ascent/descent overrides), so the font swap does not shift the layout.

### Hierarchy
- **Display** (900, clamp 2.5–4.75rem, 1.03, -0.03em): the page `h1` on the ground.
- **Sheet headline** (900, clamp 2–3rem, 1.05, about -0.012em): an `h1` set on a sheet (home hero, solution heads, plain pages up to 3.25rem, sign-in up to 2.5rem).
- **Headline** (900, clamp 1.75–2.75rem, 1.1, -0.025em): section `h2`s on the ground ("bands").
- **Total** (900, clamp 1.5–2.125rem, tabular): the grand total, and large answer figures in a chat.
- **Letterhead** (900, clamp 1.125–1.375rem): a sheet's document title. The number beside it is 0.875rem label slate, tabular.
- **Title** (700, 1.125rem, 1.3): `h3`. Inside bands and role lists, `h3` and summaries go to 900 at 1.375rem.
- **Body** (400, 1rem, 1.55): running text. A lead paragraph is clamp 1.0625–1.25rem at 1.6 line height, max 40rem.
- **Small** (0.875rem): table cells, buttons, notes.
- **Label** (700, 0.75rem, 1.3, 72-Bold): field labels and table headers, in sentence case, sitting above their values.

### Named Rules
**The Black-Is-Display Rule.** 900 weight is for display, headlines, letterheads, totals and the brand name. Body text never uses it.

**The Tabular Figures Rule.** Every money figure, document number and quantity uses `tabular-nums` and is right-aligned in tables.

## Layout

The page is a centred column (max 76rem) with side padding of 1rem, 2rem from 600px and 3rem from 1440px. A section is a "band": its headline sits on the ground (max 44rem wide), its content on one or more sheets below, with top padding of clamp 4–7rem. Grids are intrinsic (`repeat(auto-fit, minmax(min(100%, Nrem), 1fr))`) rather than breakpoint-driven, and text-plus-screen pairs split 2fr/3fr from 900px.

The home hero is the quotation itself, a 53.75rem (860px) sheet. From 1024px the offer stands on the ground to its right (a 15rem column) and the sheet runs past a 900px fold. From 1280px the customer's email leans on the sheet's left edge. On phones the email becomes a two-line strip above the line table. The demo form is a closing quotation addressed to the visitor: its header fields are the form.

Breakpoints are 600, 768 (shell switches from phone to desktop links), 900, 1024, 1280 and 1440px. Sign-in centres one sheet, 29rem wide (33rem for the wide variant), on the ground.

## Elevation & Depth

Depth is physical: paper resting on a ground. Shadows are soft, offset downward and tinted with `--sapContent_ShadowColor`. They are never hard-edged or offset sideways.

### Shadow Vocabulary
- **Sheet** (`0 1px 2px color-mix(in srgb, var(--sapContent_ShadowColor) 30%, transparent), 0 1.5rem 3rem -1rem color-mix(in srgb, var(--sapContent_ShadowColor) 55%, transparent)`): every sheet, and the sign-in column.
- **Attachment** (`0 1rem 2rem -.75rem …60%, 0 0 0 1px var(--sapList_BorderColor)`): a card leaning on a sheet's edge.
- **Snapshot** (`0 0 0 1px var(--sapList_BorderColor), 0 1rem 2rem -1rem …50%`): a real screen on the ground.
- **Popover** (`var(--sapContent_Shadow2)`): menus, the language list, the consent slip.

### Named Rules
**The Paper-On-Ground Rule.** Only paper casts a shadow: sheets, attachments, snapshots and popovers. Text, rules and chips stay flat.

## Shapes

Corners are a near-square 4px on sheets, attachments, buttons, fields, snapshots and the stamp. Only pill-shaped controls are round: status chips (1rem), the nav's demo pill and the switcher's tabs (2rem). Rules carry the structure. A heavy 3px ink rule sits under a letterhead, over totals and over a signature. A 1px ink rule sits under table headers and over question lists. 1px hairlines separate rows. Rotation is native to the world but held to two objects: attachments tilt about ±2deg (`--tilt`) and the stamp turns -6deg.

## Components

### Sheet (signature)
White paper on the ground. 4px corners, padding clamp 1.25–3rem, the sheet shadow. When titled it opens with a letterhead: the document title in 72 Black, with the number at the right in label slate, over a 3px ink rule.

### Fields
Label-over-value pairs in an intrinsic grid (min 10rem). The label is 0.75rem 72-Bold label slate, the value 1rem ink. On the demo form the same pairs hold real inputs.

### Lines
A full-width ruled table at 0.875rem. Headers are labels over a 1px ink rule, rows are separated by hairlines, and figure columns are right-aligned, tabular and nowrap. A line the AI filled gets the AI wash.

### Totals
Right-aligned label/value rows over a 3px ink rule, ending in the grand total in 72 Black.

### Stamp
Horizon's positive colour as ink: a 2px border in the current colour (3px in the hero), 4px corners, 900 weight, uppercase with 0.06em tracking, turned -6deg. It marks a document as posted, and sign-in's "done" tile reuses it. On load it lands once.

### Attachment
A paper card leaning on a sheet's edge (an email, a drawing): padding 1rem 1.125rem, tilt about -2deg, the attachment shadow. On the ground it takes a 10% brand tint over paper. The mail label above its subject is a 0.75rem bold label.

### Remarks
The document's foot: a 1px hairline, then 0.75rem label slate text. Questions (FAQ) are remarks too: `details` rows under a 1px ink rule, with a chevron that turns 180deg when open.

### Buttons
- **Shape:** 4px corners, min height 2.75rem (3rem large), 700 weight at 0.875rem.
- **On the ground:** primary is paper with a link-blue label; ghost has a ground-line border and a white label.
- **On a sheet:** Fiori's emphasized button (brand blue, white label). Plain buttons use Horizon's button border and text colours.
- **Hover / Active:** paper mixes 12% toward brand blue, ghost gains a 10% white wash, emphasized uses Horizon's hover background. Active scales to 0.98, and the trailing arrow moves 3px right.

### Pill
The nav's demo action: paper with a link-blue label, 2rem corners, 2.5rem high, visible on every viewport including phones.

### Snapshot
A real product screen (`<picture>`, AVIF/WebP, light and dark by the OS) framed by a hairline and the snapshot shadow on Horizon's background colour. Each capture is recorded in `apps/site/src/assets/snapshots/snapshots.json` (app, path, `capturedAt`, commit). Without a capture an empty pending sheet is drawn, and the dist test refuses to ship it.

### Status chips
Horizon object status: 1rem corners, 0.75rem bold, a semantic text colour on a 4–14% wash of its element colour. The AI chip uses AI ink on the AI wash.

### Inputs
Horizon field colours, 1px border, 4px corners, 2.75rem high. Focus moves the border to `--sapField_Focus_BorderColor` and adds a 3px brand wash ring. Invalid uses `--sapField_InvalidColor` (`:user-invalid` on the site, `aria-invalid` on sign-in).

### Navigation
The shell bar is sticky on the ground, 3.75rem high (3.5rem on sign-in), with a 1px ground-line under it. The brand name is 72 Black in white. Links are lite buttons, and menus are paper popovers with the popover shadow. Under 400px the wordmark collapses to the mark.

## Do's and Don'ts

### Do:
- **Do** put content on sheets and keep headlines, navigation and the offer on the ground in white.
- **Do** draw every new surface with the document parts: letterhead, fields, lines, totals, stamp, attachment, remarks, buttons, pill, snapshot.
- **Do** use only Horizon variables and `color-mix()` of them, so Morning and Evening come for free.
- **Do** use 72 Black for display, headlines, letterheads and totals, and 72-Bold for 0.75rem labels.
- **Do** keep violet to where the AI works: extracted values, AI-written lines, the assistant.
- **Do** show the product with real captures and record each one's provenance in `snapshots.json`.
- **Do** keep motion to one authored moment and a CSS scroll reveal, both ending in the default state under reduced motion.

### Don't:
- **Don't** use a raw colour. The prebuild fails on one.
- **Don't** add a dark band or a second ground. The ground is one formula in both themes.
- **Don't** use violet for anything the AI did not do.
- **Don't** pair a split hero with a screenshot, or use feature cards that show no product. Show the real screen on the ground, or a document part.
- **Don't** draw side stripes or vertical accent bars. The document's rules are horizontal.
- **Don't** rotate anything but attachments (about ±2deg) and the stamp (-6deg).
- **Don't** use uppercase anywhere but the stamp.
- **Don't** invent customers, logos, testimonials or measured figures. Label figures in a document as illustrative.
