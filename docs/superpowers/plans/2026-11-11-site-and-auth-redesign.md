# confire.ai and Sign-in Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `apps/site` as "the quotation itself" (home page, eight solution pages, a qualifying demo form, scripted product snapshots) and restyle the sign-in pages to match.

**Architecture:** Astro static pages drawn from a small set of document components (sheet, letterhead, fields, line table, stamp, attachment) over one deep-blue ground; every interaction is a native element (`popover`, radios, `<details name>`, `:has()`). Real product screens are PNGs captured by a script from a seeded demo workspace. The demo route gains three qualifying fields and a pure `demoFit`. The auth pages change in one CSS file.

**Tech Stack:** Astro 7, plain CSS with SAP Horizon variables, Bun test, `playwright-core` (already the site's dev dependency), Hono + zod (server), React (auth layout only).

**Spec:** `docs/superpowers/specs/2026-11-11-site-and-auth-redesign-design.md`. Also read `PRODUCT.md` and `apps/site/.impeccable/surfaces/apps-site-src-pages-lang-index-astro.md` (the direction contract) before any site task, and impeccable's `reference/craft-floor.md` immediately before the first UI edit of a session.

## Global Constraints

- Work on branch `site-redesign`, never on `main`.
- No UI5 Web Components in `apps/site`. No new runtime JavaScript: the only scripts stay consent and Plausible; the dist test "no inline executable script" must keep passing.
- Every colour is a SAP variable or a `color-mix()` of them; `apps/site/scripts/prebuild.ts` fails the build on anything else.
- One ground formula everywhere (site and auth, both schemes): `--ground: color-mix(in srgb, var(--sapBrandColor) 50%, var(--sapContent_ShadowColor))` (Morning `#11539d`, Evening `#003879`); text on it `--on-ground: var(--sapButton_Emphasized_TextColor)`. Paper is `--sapGroup_ContentBackground`, ink `--sapTextColor`.
- The assistant's violet (`--sapAssistant_Background`, `--ai-ink` for text) appears only where the AI does the work.
- Nothing invented: no customers, logos, ratings, testimonials, counts, before/after figures, prices, and no "days today" number. One footer line per page says the figures in product visuals are illustrative.
- Reports are built in Confire's assistant; over MCP an external AI reads, totals and proposes writes posted only after the user accepts. No sentence may say reports are made over MCP.
- The founder appears through problems solved only: no employer, no credentials list, no private email or phone.
- Tenant `hera` is never captured, seeded or signed into.
- No sales video and no slot for one.
- English's dictionary shape is the type; es and eu must compile and pass `apps/site/test/i18n.test.ts` (no draft or placeholder words).
- Paths are English in every language, trailing slash; at most two preloaded fonts; first view ≤ 200 KB gzipped.
- Run tests from the repo root (`bun run test:site`, `bun run test:server`, `bun run test:ui`): the root preload is what stops real mail. Browser tests need `CHROME=$HOME/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome`.
- Type-check per project: `bun --cwd apps/site astro sync && bunx tsc -p apps/site/tsconfig.json --noEmit`; `bunx tsc -p apps/server/tsconfig.json --noEmit`; `bunx tsc -p packages/ui/tsconfig.json --noEmit`.
- Comments say why; a shortcut with a known ceiling gets a `// ponytail:` comment.

## Review Focus

1. **Site and server deploy separately.** An old page posting `setup` without `erp`/`volume`/`role`, or a tampered select value, must still mail the inbox (Task 5 pins it).
2. **A browser without `popover`, `:has()`, `<details name>` or scroll-driven animation** must still show every section's text, reach every solution (the footer lists them) and submit the form (Task 1 and Task 6 pin it with JavaScript off and a no-support check).
3. **Long Spanish and Basque strings at 360 px**: the headline on the sheet, tab labels and select options must not widen the page (Tasks 2, 4, 9 extend the overflow test to every new page and language).
4. **Evening**: text on the ground, the stamp and violet text must reach 4.5:1 (Task 1 adds a computed-contrast check in both schemes).
5. **A snapshot that is missing or has no dark file**: the build must not break and must not ship a placeholder (Task 4 renders a pending state; Task 8 adds the gate; a missing dark file falls back to the light one).

---

## File Structure

```
apps/site/src/
  solutions.ts                      the eight slugs, their icon and snapshot names
  site.config.ts                    + founderPhoto
  styles/tokens.css                 ground, paper, type scale (rewritten)
  styles/document.css               sheet, letterhead, fields, lines, totals, stamp, attachment, remarks, buttons
  styles/components.css             nav, product menu, footer, consent, legal (rewritten)
  styles/home.css                   home sections        (landing.css deleted)
  styles/solution.css               solution page
  components/Sheet.astro            a sheet with its letterhead
  components/Snapshot.astro         light/dark <picture>, or the pending state
  components/DemoSheet.astro        the offer quotation whose fields are the form
  components/ShellBar.astro         nav + Product popover + pill (rewritten)
  components/home/{Hero,Strip,Problem,Switcher,Ask,Roles,Work,Founder,Faq}.astro   (components/landing/ deleted)
  components/SecurityDiagram.astro
  pages/[...lang]/index.astro
  pages/[...lang]/product/[solution].astro
  assets/snapshots/*.png, snapshots.json
apps/site/scripts/shots.ts          the list of captures
apps/site/scripts/snapshots.ts      the capture run
apps/site/scripts/fixtures/*.json   canned answers for live SAP reads
scripts/seed-demo.ts                the demo workspace
apps/server/src/demo-request.ts     fields + demoFit
apps/server/src/mail/demo-mail.tsx
packages/ui/src/auth/AuthLayout.css (+ .tsx only if a class must move)
apps/app/index.html, apps/portal/index.html   first-paint colour
```

---

### Task 1: Foundation: tokens, document parts, navigation, solution registry

**Files:**
- Create: `apps/site/src/solutions.ts`, `apps/site/src/styles/document.css`, `apps/site/src/components/Sheet.astro`, `apps/site/src/pages/[...lang]/product/[solution].astro`
- Modify: `apps/site/src/styles/tokens.css`, `apps/site/src/styles/components.css`, `apps/site/src/components/ShellBar.astro`, `apps/site/src/components/Footer.astro`, `apps/site/src/layouts/Base.astro`, `apps/site/src/i18n/{en,es,eu}.ts`, `apps/site/scripts/prebuild.ts` (`ICONS`), `apps/site/src/pages/llms.txt.ts`
- Test: `apps/site/test/dist.test.ts`, `apps/site/test/browser.test.ts`

**Interfaces:**
- Produces:
  - `solutions.ts`: `export const SOLUTIONS = ["ai-quoting", "configurator", "sap-quotations", "customer-portal", "project-tracking", "reports", "ask-your-sap", "security"] as const; export type SolutionSlug = (typeof SOLUTIONS)[number]; export const SOLUTION_ICON: Record<SolutionSlug, IconName>` = `ai`, `product`, `sales-quote`, `customer`, `process`, `bar-chart`, `da`, `shield`; `export const solutionPath = (s: SolutionSlug) => \`/product/${s}/\``.
  - Dictionary: `nav: { main, product, security, signIn, demo, menu, language, home }`; `solutions: Record<SolutionSlug, { name: string; line: string; title: string; lead: string }>` (name and line are the spec §7 table's Name and Promise; `title` is the page's H1, keyword plus benefit, e.g. "Customer portal for SAP Business One"). Later tasks add keys to each entry.
  - `Sheet.astro` props: `{ title?: string; number?: string; id?: string; class?: string }`, default slot. Renders `<section class="sheet">` with `<header class="letterhead">` when `title` is set.
  - CSS classes in `document.css` (later tasks use these and add none of their own for the same job): `.ground`, `.sheet`, `.letterhead`, `.fields` > `.field` (label over value), `.lines` (table; `.num` right-aligned tabular), `.totals`, `.stamp`, `.attachment` (`--tilt` custom property), `.remarks`, `.btn` (`.btn--primary`, `.btn--ghost` on the ground; `.btn--emph` on a sheet), `.pill`.
  - The solution page stub: H1 `title`, `lead`, canonical, hreflang, `BreadcrumbList` (Home → solution). Task 9 fills the rest.

- [ ] **Step 1: Write the failing dist tests**

```ts
const SLUGS = ["ai-quoting", "configurator", "sap-quotations", "customer-portal", "project-tracking", "reports", "ask-your-sap", "security"];

t("every solution has a page in every language", () => {
  for (const lang of ["", "es/", "eu/"]) for (const s of SLUGS) {
    const h = read(`${lang}product/${s}/index.html`);
    expect([s, h.match(/<h1[\s>]/g)?.length]).toEqual([s, 1]);
    expect(h).toContain(`<link rel="canonical" href="https://confire.ai/${lang}product/${s}/"`);
    expect(ldJson(h).some((o) => o["@type"] === "BreadcrumbList")).toBe(true);
  }
});

t("the product menu and the footer both link every solution", () => {
  const h = read("eu/index.html");
  const menu = h.slice(h.indexOf('id="product-menu"'), h.indexOf("</nav>"));
  const foot = h.slice(h.indexOf("<footer"));
  for (const s of SLUGS) {
    expect(menu).toContain(`href="/eu/product/${s}/"`);
    expect(foot).toContain(`href="/eu/product/${s}/"`);
  }
  expect(menu).toMatch(/popover/);
});

t("solution pages are in the sitemap and llms.txt", () => {
  expect(read("sitemap-0.xml")).toContain("https://confire.ai/es/product/reports/");
  expect(read("llms.txt")).toContain("(https://confire.ai/product/ask-your-sap/)");
});
```

- [ ] **Step 2: Write the failing browser tests** (in `browser.test.ts`, following its existing server and `chromium.launch` setup)

```ts
// WCAG relative luminance contrast of two "rgb(r, g, b)" strings
const contrast = (a: string, b: string) => { /* standard formula */ };

t("the ground and the sheet reach 4.5:1 in both schemes", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme });
    await page.goto(`${origin}/product/security/`);
    const pairs = await page.evaluate(() => [".ground", ".sheet"].map((s) => {
      const el = document.querySelector(s)!; const cs = getComputedStyle(el);
      return [cs.color, cs.backgroundColor];
    }));
    for (const [fg, bg] of pairs) expect(contrast(fg!, bg!)).toBeGreaterThanOrEqual(4.5);
    await page.close();
  }
});

t("without JavaScript the Product menu opens and the pill is visible at 360", async () => {
  const page = await (await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } })).newPage();
  await page.goto(`${origin}/`);
  await expect(page.locator(".pill").isVisible()).resolves.toBe(true);
  await page.locator("[popovertarget=product-menu]").click();
  await expect(page.locator("#product-menu a").first().isVisible()).resolves.toBe(true);
});
```
Add `/product/security/`, `/es/product/customer-portal/` and `/eu/product/ask-your-sap/` to the existing overflow test's path list.

- [ ] **Step 3: Run them to see them fail**

Run: `bun run build:site && CHROME=$HOME/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome bun run test:site`
Expected: the new tests FAIL (no `product/` pages, no `#product-menu`).

- [ ] **Step 4: Implement**

- `tokens.css`: drop `--glow-*`, `--dot`, `--glass` and the `.evening` scope's use; add `--ground`, `--on-ground` (Global Constraints), `--paper`, `--ink`, `--rule: var(--sapTextColor)` and keep `--hairline`, `--ai-ink`, `--ai-wash`. `body { background: var(--ground); color: var(--on-ground) }`; `.sheet { background: var(--paper); color: var(--ink) }`. Headings inside a sheet take `--sapTitleColor`; on the ground, `--on-ground`.
- `document.css`: the classes above. Sheet corners at most 4 px; letterhead rule 3 px ink; `.stamp` is `--sapPositiveColor` outline and text, rotated −6deg; `.field` label is 72 Bold in `--sapContent_LabelColor`; touch targets ≥ 44 px.
- `ShellBar.astro`: logo, **Product** (`<button popovertarget="product-menu">`, panel `<div id="product-menu" popover>` listing `SOLUTIONS` with `Icon`, `name`, `line`), Security (`solutionPath("security")`), Sign in (`appUrl()`), the existing language popover, and `<a class="pill" href="#demo">`. Below 768 px the links other than the pill and Product move into the existing menu popover.
- `Footer.astro`: a "Product" column linking all eight (the no-popover fallback), and the illustrative-figures line.
- `[solution].astro`: `getStaticPaths` = `LANGS × SOLUTIONS`; the stub described under Interfaces.
- `llms.txt.ts`: one line per solution and language (name, `line`, URL).
- `prebuild.ts` `ICONS`: add `customer`, `process`, `bar-chart`, `da`.
- Dictionaries: `nav` and `solutions` in all three languages.
- Keep the home page compiling: `index.astro` renders only `<Sheet>` with the current H1 until Task 2 (delete `components/landing/` and `landing.css` now; remove `how`, `faq` nav keys).

- [ ] **Step 5: Run the tests and the type-check**

Run: `bun run build:site && CHROME=… bun run test:site && bunx tsc -p apps/site/tsconfig.json --noEmit`
Expected: PASS, except tests that name sections Tasks 2–6 build (FAQ JSON-LD, the form): mark those `t.todo` with the task number, never delete them.

- [ ] **Step 6: Commit**

```bash
git add apps/site && git commit -m "feat(site): the quotation's ground, document parts, product menu and solution routes"
```

---

### Task 2: The hero

**Files:**
- Create: `apps/site/src/components/home/Hero.astro`, `apps/site/src/styles/home.css`
- Modify: `apps/site/src/pages/[...lang]/index.astro`, `apps/site/src/i18n/{en,es,eu}.ts` (`hero`)
- Test: `apps/site/test/browser.test.ts`, `apps/site/test/dist.test.ts`

**Interfaces:**
- Consumes: `Sheet.astro`, the `document.css` classes, `money(lang, n)` from `i18n/index.ts`.
- Produces: `hero` dictionary: `{ docTitle: "Sales Quotation", docNo: "No. 10482 · SAP Business One", title: "From a customer's request to a priced SAP quotation.", titleAi: "In minutes.", offer: ["See it on one of your own products.", "30 minutes.", "Bring a real customer request."], demo: "Book a demo", see: "See the product", label (the illustration's one-sentence `aria-label`), fields: { customer, date, validUntil, priceList }, values: {...}, lines: [{ code, text, qty }]×3, total: "Total", writing: "Confire is writing", posted: "Posted to SAP", mail: { from, subject, body } }`. `[…]` in `mail.body` marks an extracted value, as the i18n test already checks across languages. The anchor `#solutions` (Task 4 owns the target).

- [ ] **Step 1: Write the failing tests**

```ts
// dist.test.ts
t("the hero's headline is on the sheet and both actions are links", () => {
  const h = read("es/index.html");
  const sheet = h.slice(h.indexOf('class="sheet hero'), h.indexOf("</section>", h.indexOf('class="sheet hero')));
  expect(sheet).toMatch(/<h1[\s>]/);
  expect(h).toContain('href="#demo"');
  expect(h).toContain('href="#solutions"');
  expect(h).not.toMatch(/<video|youtube|vimeo/i);
});

// browser.test.ts
t("reduced motion shows the finished quotation", async () => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(`${origin}/`);
  expect(await page.locator(".hero .stamp").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
  expect(await page.locator(".hero .line--writing").evaluate((e) => getComputedStyle(e).clipPath)).toBe("none");
});

t("the stamp and the assistant's violet reach 4.5:1 on paper in both schemes", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme, reducedMotion: "reduce" });
    await page.goto(`${origin}/`);
    const paper = await page.locator(".hero").evaluate((e) => getComputedStyle(e).backgroundColor);
    for (const s of [".hero .stamp", ".hero h1 .accent", ".hero .ai-text"]) {
      const fg = await page.locator(s).first().evaluate((e) => getComputedStyle(e).color);
      expect([colorScheme, s, contrast(fg, paper) >= 4.5]).toEqual([colorScheme, s, true]);
    }
    await page.close();
  }
});

t("on a phone the actions sit above the line table", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${origin}/eu/`);
  const y = (s: string) => page.locator(s).first().evaluate((e) => e.getBoundingClientRect().top);
  expect(await y(".hero .btn--primary, .hero .btn--emph")).toBeLessThan(await y(".hero .lines"));
});
```

- [ ] **Step 2: Run to see them fail** (`bun run build:site && CHROME=… bun run test:site`; FAIL: no `.hero`).

- [ ] **Step 3: Implement `Hero.astro`** per spec §6.1 and the direction contract's FIRST VIEWPORT: at 1440 the sheet is 860 px wide, centred slightly right, running off the bottom; the H1 (about 48 px 72 Black, `titleAi` in `<span class="accent">`, coloured `--sapHighlightColor`, since the brand blue fails on Evening's paper) and the offer live in real markup; the fields, line table (two filled, `.line--writing` under a violet caret with its "Confire is writing" note as `.ai-text` in `--ai-ink`, one empty), total (34 px) and `.stamp` sit inside one `role="img"` wrapper with `aria-label={t.hero.label}`; the email is an `.attachment` on the left edge with `<mark>` values. Offer and both buttons on the ground at the right from 1024 px, on the sheet under the headline below it; the email is a two-line strip above the table on a phone. Animation: CSS only, plays once (`animation-iteration-count: 1; animation-fill-mode: both`): the writing line reveals by `clip-path`, the total fades in, the stamp lands; `@media (prefers-reduced-motion: reduce)` sets every end state with no animation. Figures: 4 × CV-1200-F, CV-DRV-55, CV-BLT-800, total EUR 41,960.00, formatted with `money`.

- [ ] **Step 4: Run the tests** (PASS, and "first view stays under 200 KB" still PASS).

- [ ] **Step 5: Look at it** at 360, 390, 768, 1024, 1440 and 1920 in both schemes and in es and eu (a throwaway screenshot loop with the browser test's setup); fix what one look shows before looking again.

- [ ] **Step 6: Commit** — `feat(site): the hero is the quotation being written`

---

### Task 3: The static home sections

**Files:**
- Create: `apps/site/src/components/home/{Strip,Problem,Work,Founder,Faq}.astro`
- Modify: `index.astro`, `home.css`, `i18n/{en,es,eu}.ts`, `site.config.ts` (`founderPhoto: ""`)
- Test: `apps/site/test/dist.test.ts`

**Interfaces:**
- Produces dictionary keys: `strip: { label: "Works with", items: ["SAP Business One", "Beas Manufacturing", "Microsoft 365", "Claude", "ChatGPT"], note: "Confire is not affiliated with SAP." }`; `problem: { title, pains: [{ title, body, attachment: { from, subject, body } }]×2 }`; `work: { title: "How we work with you.", cards: [{ title, body, link }]×3 }` (demo → `#demo`, security → `solutionPath("security")`, setup → `solutionPath("security")`); `founder: { title, role: "Sales employee", name (from `SITE.founder`), solved: string[] }` (the five problems in `PRODUCT.md` "Evidence on Hand"); `faq: { title, items: [{ q, a }] }` (today's items plus one per solution). Section ids: `#problem`, `#work`, `#founder`, `#faq`.

- [ ] **Step 1: Write the failing tests**

```ts
t("the strip names products in words and disclaims SAP", () => {
  const h = read("index.html");
  const strip = h.slice(h.indexOf('class="strip'), h.indexOf("</section>", h.indexOf('class="strip')));
  expect(strip).not.toMatch(/<img|<svg/);
  expect(strip).toContain("not affiliated with SAP");
});

t("nothing on the home page claims customers or numbers we do not have", () => {
  for (const f of ["index.html", "es/index.html", "eu/index.html"]) {
    expect([f, /testimonial|trusted by|customers trust|clientes confían|\d+\s?%\s+(faster|más rápido)/i.test(read(f))]).toEqual([f, false]);
  }
});

t("the founder shows no private contact", () => {
  for (const f of html()) expect([f, /gmail\.com|hotmail|outlook\.com|\+34\s?\d/i.test(read(f))]).toEqual([f, false]);
});
```
Re-enable the `t.todo` FAQ tests from Task 1, changing the visible-FAQ selector to summaries inside `id="faq"` only (Task 4 adds other `<summary>` elements).

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** the five components per spec §6.2, 6.3, 6.7, 6.8, 6.9. Each pain is an `.attachment` on a sheet; each work card is a small `Sheet` with one link; the founder is a sheet signed like a document's "Sales employee" line, initials avatar unless `SITE.founderPhoto`; the FAQ is `<details>` inside a sheet as `.remarks`. Headline defaults: problem "A quotation shouldn't need the one engineer who knows the rules."; founder "Built by someone who implements SAP Business One in plants."; FAQ "Questions buyers ask." A "Book a demo" link follows the problem and the work sections.
- [ ] **Step 4: Run the tests and the type-check** (PASS).
- [ ] **Step 5: Commit** — `feat(site): problem, how we work, founder and FAQ as document parts`

---

### Task 4: Snapshot component, solution switcher, Ask your SAP, by role

**Files:**
- Create: `apps/site/src/components/Snapshot.astro`, `apps/site/src/components/home/{Switcher,Ask,Roles}.astro`, `apps/site/src/assets/snapshots/.gitkeep`
- Modify: `index.astro`, `home.css`, `i18n/{en,es,eu}.ts`
- Test: `apps/site/test/dist.test.ts`, `apps/site/test/browser.test.ts`

**Interfaces:**
- Produces:
  - `Snapshot.astro` props `{ name: string; alt: string; eager?: boolean }`. Finds `../assets/snapshots/${name}-light.png` and `-dark.png` through `import.meta.glob("../assets/snapshots/*.png", { eager: true })`. Both → Astro `<Picture>` (AVIF, WebP; widths 640, 960, 1280; `width`/`height`; `loading="lazy"` unless `eager`) with the dark file in a `<source media="(prefers-color-scheme: dark)">`; light only → the light file for both; none → `<div class="snap snap--pending" role="img" aria-label={alt}>` drawn as an empty sheet. The frame class is `.snap`.
  - Dictionary: each `solutions[slug]` gains `tab: { headline: string; body: string }`, `more: string` ("More about …") and `shot: string` (the main snapshot's alt). `switcher: { title: "One request. Everything that happens to it." }`. `ask: { title: "Ask your SAP.", question, answer, proposal: { before, after, post, discard }, mcp: { label, question }, rule }` where `rule` is the one sentence stating the report/MCP difference. `roles: { title: "What it changes for you.", items: [{ role, pain, shows, shot: { name, alt } }]×4 }` in the order CEO, head of sales, engineering, IT.
  - Snapshot names: `<slug>` for a solution's main one, `<slug>-1` … `<slug>-3` for its small ones (Task 8 captures them, Task 9 uses the small ones). Roles reuse `sap-quotations`, `configurator-2`, `configurator-3`, `security-1`.
  - Anchors `#solutions`, `#ask`, `#roles`.

- [ ] **Step 1: Write the failing tests**

```ts
// dist.test.ts
t("the switcher holds every solution's text and link without scripts", () => {
  const h = read("es/index.html");
  const sw = h.slice(h.indexOf('id="solutions"'), h.indexOf('id="ask"'));
  expect((sw.match(/<input type="radio" name="solution"/g) ?? []).length).toBe(8);
  expect((sw.match(/ checked/g) ?? []).length).toBe(1);
  for (const s of SLUGS) expect(sw).toContain(`href="/es/product/${s}/"`);
});

t("roles are one exclusive group of four", () => {
  const h = read("index.html");
  expect((h.match(/<details name="role"/g) ?? []).length).toBe(4);
});

t("no sentence builds reports over MCP", () => {
  for (const f of html()) expect([f, /reports?[^.]{0,60}\b(over|through|via|with)\s+MCP/i.test(read(f))]).toEqual([f, false]);
});

// browser.test.ts
t("picking a tab shows its panel and hides the others, JavaScript off", async () => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await page.goto(`${origin}/`);
  await page.locator('label[for="tab-reports"]').click();
  expect(await page.locator("#panel-reports").isVisible()).toBe(true);
  expect(await page.locator("#panel-ai-quoting").isVisible()).toBe(false);
});
```
Extend the overflow test's paths with `/`, `/es/`, `/eu/` at 360 (already there) and confirm it runs after this task's sections exist.

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.** Switcher: eight `<input type="radio" name="solution" id="tab-<slug>">` (first checked) as siblings before the label row and the panels, shown by `#tab-<slug>:checked ~ .panels #panel-<slug>`; the label row is `overflow-x: auto` with scroll snap on a phone; each panel has the headline, body, the `more` link and `<Snapshot name={slug} alt={shot} />`. Ask (spec §6.5): the question and answer as a chat drawn in HTML with violet only on the assistant's parts, the proposal as a before → after card, the same question in a neutral "Claude, connected to Confire" frame drawn in HTML (never a capture of another company's product), then `rule`. Roles: four `<details name="role">`, the first `open`. A "Book a demo" link follows the switcher and the roles.
- [ ] **Step 4: Run the tests and the type-check** (PASS; the pending snapshots render as empty sheets).
- [ ] **Step 5: Commit** — `feat(site): solution switcher, Ask your SAP and by-role sections`

---

### Task 5: The demo route qualifies a request

**Files:**
- Modify: `apps/server/src/demo-request.ts`, `apps/server/src/mail/demo-mail.tsx`
- Test: `apps/server/test/demo-request.test.ts`

**Interfaces:**
- Produces (exported from `demo-request.ts`):
  - `export const ERP = ["b1", "b1-beas", "sap-other", "other"] as const`
  - `export const VOLUME = ["lt10", "10-50", "50-200", "gt200"] as const`
  - `export const ROLE = ["management", "sales", "engineering", "it", "other"] as const`
  - `export type Fit = "call" | "email" | "not-b1"`
  - `export function demoFit(f: { erp: string; volume: string; role: string }): Fit`
  - `DemoRequest` becomes `{ name, email, company, erp: string, volume: string, role: string, message, lang }` (no `setup`).
  - The site's select `value`s are exactly these strings (Task 6).

- [ ] **Step 1: Write the failing tests**

```ts
import { demoFit, demoRoutes } from "../src/demo-request.ts";
const FIELDS = { name: "Ana", email: " Ana@Firma.ES ", company: "Firma", erp: "b1-beas", volume: "10-50", role: "sales", message: "Conveyors", lang: "es" };

test("demoFit", () => {
  expect(demoFit({ erp: "b1", volume: "10-50", role: "management" })).toBe("call");
  expect(demoFit({ erp: "b1-beas", volume: "gt200", role: "it" })).toBe("call");
  expect(demoFit({ erp: "b1", volume: "lt10", role: "sales" })).toBe("email");
  expect(demoFit({ erp: "b1", volume: "50-200", role: "other" })).toBe("email");
  expect(demoFit({ erp: "sap-other", volume: "gt200", role: "management" })).toBe("not-b1");
  expect(demoFit({ erp: "other", volume: "", role: "" })).toBe("not-b1");
  expect(demoFit({ erp: "", volume: "", role: "" })).toBe("email"); // unknown is never a refusal
});

test("the subject carries the fit and the mail lists the answers first", async () => {
  await post(demoRoutes(), FIELDS);
  const m = devOutbox.at(-1)!;
  expect(m.subject).toBe("[call] Demo request: Firma (Ana)");
  expect(m.text.indexOf("SAP Business One with Beas")).toBeLessThan(m.text.indexOf("Ana@Firma.ES"));
  expect(m.text).toContain("10–50");
  expect(m.text).toContain("Sales");
});

test("an old page's form (setup, no qualifiers) is still mailed", async () => {
  const { erp, volume, role, ...old } = FIELDS;
  const res = await post(demoRoutes(), { ...old, setup: "SAP Business One + Beas" });
  expect(res.headers.get("location")).toBe("/es/thanks/");
  expect(devOutbox.at(-1)!.subject).toBe("[email] Demo request: Firma (Ana)");
});

test("a tampered select value is mailed as unknown, not refused", async () => {
  const res = await post(demoRoutes(), { ...FIELDS, erp: "<script>" });
  expect(res.headers.get("location")).toBe("/es/thanks/");
  expect(devOutbox.at(-1)!.text).not.toContain("<script>");
});
```
Update the existing tests' `FIELDS` and the subject assertion (`"[call] Demo request: Firma (Ana)"`).

- [ ] **Step 2: Run to see them fail** — `bun test apps/server/test/demo-request.test.ts` from the repo root (FAIL: `demoFit` is not exported).
- [ ] **Step 3: Implement.** In `Fields`, `erp`, `volume` and `role` are `z.enum(X).or(z.literal("")).catch("")`; `setup` goes. `demoFit`: `erp` is `sap-other` or `other` → `not-b1`; `erp` is `b1` or `b1-beas`, `volume` is not `lt10` and not `""`, `role` is not `other` and not `""` → `call`; everything else → `email`. Subject `[${fit}] Demo request: …`. `DemoRequestMail`: three rows first (ERP, Quotations per month, Role) with English labels from one `LABELS` map in `demo-mail.tsx` (`"b1-beas": "SAP Business One with Beas"`, `"10-50": "10–50"`, `sales: "Sales"`, `"": "—"`, …), then name, email, company, language, the message and the campaign. Update the file's header comment to name this spec's §8.
- [ ] **Step 4: Run the tests and the type-check** — `bun test apps/server/test/demo-request.test.ts && bunx tsc -p apps/server/tsconfig.json --noEmit` (PASS).
- [ ] **Step 5: Commit** — `feat(server): demo requests arrive qualified and tagged`

---

### Task 6: The offer sheet and its form

**Files:**
- Create: `apps/site/src/components/DemoSheet.astro`
- Modify: `index.astro`, `product/[solution].astro`, `thanks.astro`, `demo-error.astro`, `document.css`, `i18n/{en,es,eu}.ts`
- Test: `apps/site/test/dist.test.ts`, `apps/site/test/browser.test.ts`

**Interfaces:**
- Consumes: the route's field names and values from Task 5 (`name`, `email`, `company`, `erp`, `volume`, `role`, `message`, `lang`, the `website` trap).
- Produces: `DemoSheet.astro` props `{ lang: Lang }`, rendering `<section id="demo">`; dictionary `demo: { docTitle: "Sales Quotation", to: "To: your company", line: "Live demo on your product", duration: "30 min", price (formatted `money(lang, 0)`), name, email, company, erp: { label, options: Record<"b1" | "b1-beas" | "sap-other" | "other", string> }, volume: { label, options }, role: { label, options }, message: "What brought you here?", notB1: "Confire works on SAP Business One today. Send it anyway and I will write when that changes.", submit: "Book a demo", privacy }`.

- [ ] **Step 1: Write the failing tests**

```ts
// dist.test.ts (replaces "the form posts to the route with its language")
t("every page ends in the offer sheet, and its selects match the route", () => {
  for (const f of ["es/index.html", "es/product/reports/index.html"]) {
    const h = read(f);
    expect(h).toContain('<form method="post" action="/api/demo-request"');
    expect(h).toMatch(/<input type="hidden" name="lang" value="es"/);
    expect(h).toMatch(/<input class="trap" name="website" tabindex="-1" autocomplete="off" aria-hidden="true"/);
    for (const v of ["b1", "b1-beas", "sap-other", "other", "lt10", "10-50", "50-200", "gt200", "management", "sales", "engineering", "it"]) {
      expect([f, v, h.includes(`<option value="${v}"`)]).toEqual([f, v, true]);
    }
    for (const n of ["name", "email", "company", "erp", "volume", "role"]) expect(h).toMatch(new RegExp(`name="${n}"[^>]*required`));
  }
});

// browser.test.ts
t("choosing another ERP shows the honest note; the form still submits", async () => {
  const page = await browser.newPage();
  await page.goto(`${origin}/#demo`);
  expect(await page.locator("#demo .not-b1").isVisible()).toBe(false);
  await page.selectOption("#demo select[name=erp]", "other");
  expect(await page.locator("#demo .not-b1").isVisible()).toBe(true);
  expect(await page.locator("#demo button[type=submit]").isEnabled()).toBe(true);
});
```
Keep the existing no-JavaScript submit test, pointed at the new field names.

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** per spec §6.10 and §8: a `Sheet` titled `docTitle`, the one line with `money(lang, 0)`, the form's inputs as `.field`s (native `<input>`/`<select>`/`<textarea>`, labels above, `autocomplete` set, 44 px high), `.not-b1` shown by `#demo:has(select[name=erp] option:is([value=other],[value=sap-other]):checked) .not-b1`, a stamp-shaped submit. Without `:has()` the note stays hidden and nothing else changes. The thanks page says a reply comes within one working day (for every fit); the error page keeps `SITE.contactEmail`. Both use `Sheet`.
- [ ] **Step 4: Run the tests and the type-check** (PASS).
- [ ] **Step 5: Commit** — `feat(site): the offer is a quotation addressed to the visitor`

---

### Task 7: The demo workspace

**Files:**
- Create: `scripts/seed-demo.ts`
- Modify: `package.json` (`"seed:demo": "bun --env-file=.env scripts/seed-demo.ts"`), `.gitignore` (`apps/site/scripts/.demo.json`)

**Interfaces:**
- Consumes: the patterns of `scripts/seed-dev.ts` and `scripts/seed-portal-company.ts` (verified users, organization, portal seat through `addPortalMember`), `apps/server/test/harness.ts` (`TEST_MODEL`, `seedCache` as the shape to follow; do not import the test harness from a script), `apps/server/src/sap-cache.ts`, `apps/server/src/project-lifecycle.ts` (the only writer of `status` and events).
- Produces: `bun run seed:demo`, idempotent, writing `apps/site/scripts/.demo.json`:
  `{ slug: string; staff: { email: string; password: string }; portal: { email: string; password: string }; modelId: string; configId: string; requestId: string; reportId: string; threadId: string }`.

- [ ] **Step 1: Write the seed.** Workspace slug `demo-conveyors` (check `RESERVED` in `apps/server/src/tenant.ts`), name "Norvia Conveyors"; customer "Nordic Handling AS" (CardCode `C10482`). It creates:
  - a `sap_connection` row whose `agentUrl` answers nothing (`http://127.0.0.1:9`) and whose `company_db` is `DEMO`, and cache entries under that company: the `price_list` the model names, the masterdata the model reads, `currency`;
  - the conveyor model (`models.create`'s path, so `checkModel` passes): parameters quantity, length (m), belt width (mm), motor (kW), drive (standard, heavy-duty, variable speed), one rule that rules a drive out for a long belt, a BOM (CV-1200-F, CV-DRV-55, CV-BLT-800) on price list 1, routing operations, margin 32 %, published to the portal;
  - an internal configuration (4 units, 12 m, 800 mm, 5.5 kW) calculated, with `sources` on the values an email would give and one open question;
  - a portal company with an owner, and three client projects in different statuses written through `project-lifecycle.ts` (in review, quoted, ordered) with a comment and a file;
  - a general assistant thread holding one question, a total and a `b1_write` proposal, and a report thread with its `assistant_report` and a stored last run (`report` cache entry);
  - `assistant_settings` on.
- [ ] **Step 2: Run it twice** — `bun run seed:demo && bun run seed:demo`. Expected: the second run prints "already existed" lines and the same ids.
- [ ] **Step 3: Check it by hand** with `bun run dev` running and no agent: sign in as the staff login, open `http://localhost:5173/demo-conveyors/configs/<configId>`. Expected: every section renders, candidates carry prices, the page shows a stale-cache message at worst and no failed request other than live SAP reads.
- [ ] **Step 4: Type-check** — `bunx tsc -p apps/server/tsconfig.json --noEmit` (the scripts are in that project). PASS.
- [ ] **Step 5: Commit** — `chore: a demo workspace for the site's product snapshots`

---

### Task 8: Capture the snapshots

**Files:**
- Create: `apps/site/scripts/shots.ts`, `apps/site/scripts/snapshots.ts`, `apps/site/scripts/fixtures/*.json`, `apps/site/src/assets/snapshots/*.png`, `apps/site/src/assets/snapshots/snapshots.json`
- Modify: `apps/site/package.json` (`"snapshots": "bun scripts/snapshots.ts"`), `apps/site/test/dist.test.ts`
- Test: `apps/site/scripts/shots.test.ts`, `apps/site/test/dist.test.ts`

**Interfaces:**
- Consumes: `.demo.json` (Task 7), `SOLUTIONS` (Task 1), the names `Snapshot.astro` looks up (Task 4).
- Produces:
  - `shots.ts`: `export type Shot = { name: string; app: "staff" | "portal"; path: (d: Demo) => string; prepare?: (page: Page, d: Demo) => Promise<void>; element?: string; fixtures?: Record<string, string> }` (`fixtures` maps an `/rpc/...` glob to a file in `fixtures/`), and `export const SHOTS: Shot[]`.
  - Files `<name>-light.png`, `<name>-dark.png` at 1280×800, device scale 2 (an `element` shot is that element's box), and `snapshots.json`: `{ [name]: { app, path, capturedAt, commit } }`.

The shots (the builder picks the precise state of each page; names are fixed):

| Name | Screen |
|---|---|
| `ai-quoting` (+`-1` request card, `-2` a field marked ✦, `-3` the question card) | staff, the configuration with the assistant panel open |
| `configurator` (+`-1` a rule's message, `-2` costs per quantity, `-3` the model builder) | staff, the configuration's candidates and cost breakdown |
| `sap-quotations` (+`-1` lines with an alternative, `-2` Copy to order, `-3` Notify the client) | staff, the quote page |
| `customer-portal` (+`-1` a request's form, `-2` the documents list, `-3` Invite to portal) | portal home |
| `project-tracking` (+`-1` the same project in the portal, `-2` statuses in the list, `-3` the bell) | staff, a client project's overview and timeline |
| `reports` (+`-1` the filter bar, `-2` the home tile, `-3` the chat that made it) | staff, `/reports/<reportId>` |
| `ask-your-sap` (+`-1` a total, `-2` the before → after card, `-3` Settings → External AI) | staff, the chat maximized |
| `security-1` | staff, Settings → SAP agent with a pairing code |

- [ ] **Step 1: Write the failing tests**

```ts
// scripts/shots.test.ts
test("every solution has its main shot and names are unique", () => {
  const names = SHOTS.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);
  for (const s of SOLUTIONS) if (s !== "security") expect(names).toContain(s);
  expect(names).toContain("security-1");
  for (const n of names) expect(n).toMatch(/^[a-z-]+(-[123])?$/);
});

// dist.test.ts
t("no pending snapshot ships, and each has its provenance", () => {
  for (const f of html()) expect([f, read(f).includes("snap--pending")]).toEqual([f, false]);
  const prov = JSON.parse(readFileSync(new URL("../src/assets/snapshots/snapshots.json", import.meta.url), "utf8"));
  for (const f of readdirSync(new URL("../src/assets/snapshots/", import.meta.url)).filter((f) => f.endsWith("-light.png"))) {
    expect(Object.keys(prov)).toContain(f.replace("-light.png", ""));
  }
});
```

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement `snapshots.ts`.** `chromium.launch({ executablePath: process.env.CHROME })`; one context per (app, scheme) with `colorScheme`, `viewport: { width: 1280, height: 800 }`, `deviceScaleFactor: 2`, `locale: "en-GB"`; sign in once per context at `http://localhost:5173/login` with the login from `.demo.json` (the cookie is host-only on localhost and serves both ports), then `page.goto` each shot's URL directly (staff `:5173`, portal `:5180`). Live SAP reads are answered by `page.route` from the shot's `fixtures` (the oRPC wire body is `{ json, meta }`); `/api/assistant` is never called (threads are seeded). Wait for network idle and fonts, hide the caret, screenshot the page or the `element`. Refuse to run when the slug in `.demo.json` is `hera`. UI5 tabs are clicked by their visible text, not the `ui5-tab` host.
- [ ] **Step 4: Run it** — with `bun run dev` up: `CHROME=… bun --cwd apps/site snapshots`. Expected: one line per shot and scheme, the PNGs and `snapshots.json` written.
- [ ] **Step 5: Look at every PNG** (both schemes): no spinner, no error strip, no real name, nothing cut. Fix fixtures or `prepare` and recapture.
- [ ] **Step 6: Run the tests** — `bun run build:site && bun run test:site` (PASS; "first view stays under 200 KB" still PASS, since only lazy images were added).
- [ ] **Step 7: Commit** — `feat(site): product snapshots captured from the demo workspace`

---

### Task 9: The solution pages

**Files:**
- Create: `apps/site/src/components/SecurityDiagram.astro`, `apps/site/src/styles/solution.css`
- Modify: `apps/site/src/pages/[...lang]/product/[solution].astro`, `i18n/{en,es,eu}.ts`, `solutions.ts`
- Test: `apps/site/test/dist.test.ts`, `apps/site/test/browser.test.ts`

**Interfaces:**
- Consumes: `Sheet`, `Snapshot`, `DemoSheet`, `SOLUTIONS`, snapshot names.
- Produces: each `solutions[slug]` gains `see: string` ("See how it works"), `benefits: [{ title: string; body: string; alt: string }, ×3]` (benefit *n* shows `<slug>-<n>`), `faq: [{ q, a }]` (three to five), `metaDescription: string`; `solutions.ts` gains `export const NEIGHBOURS: Record<SolutionSlug, [SolutionSlug, SolutionSlug]>`. `security` additionally has `diagram: { server, agent, tunnel, confire, sap, label }`.

- [ ] **Step 1: Write the failing tests**

```ts
t("a solution page has its parts", () => {
  for (const s of SLUGS) {
    const h = read(`es/product/${s}/index.html`);
    expect([s, (h.match(/class="benefit/g) ?? []).length]).toEqual([s, 3]);
    const faq = ldJson(h).find((o) => o["@type"] === "FAQPage");
    expect([s, faq.mainEntity.length >= 3 && faq.mainEntity.length <= 5]).toEqual([s, true]);
    expect((h.match(/href="\/es\/product\/[a-z-]+\/" class="neighbour/g) ?? []).length).toBe(2);
    expect(h).toContain('id="demo"');
    expect(h).toMatch(/<meta name="description" content="[^"]{50,}"/);
  }
});

t("the security page draws its diagram in HTML", () => {
  const h = read("product/security/index.html");
  expect(h).toMatch(/class="diagram"[^>]*role="img"/);
  expect(h).toContain("no inbound ports");
});
```
Add every solution page in `eu` at 360 to the overflow test.

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** per spec §7: breadcrumb; a `Sheet` with the H1, lead and "Book a demo"; `<Snapshot name={slug} eager />` under `see` as an attachment on the ground; three `.benefit` blocks alternating sides, each with `<Snapshot name={`${slug}-${n}`} />`; two `.neighbour` links; the FAQ; `DemoSheet`. `security`: `SecurityDiagram` (the SAP server with the agent and SAP Business One, an arrow out through the tunnel to Confire, the words "outbound only", "no inbound ports", "credentials stay here") in place of the main snapshot, and `security-1` on its second benefit; its other benefits have no image. Copy rules: the H1 is keyword plus benefit; every claim is in `PRODUCT.md` "Capabilities and Constraints"; `ask-your-sap` states the report/MCP rule; `sap-quotations` says "exactly once".
- [ ] **Step 4: Run the tests and the type-check** (PASS).
- [ ] **Step 5: Look** at all eight in en at 390 and 1440, both schemes.
- [ ] **Step 6: Commit** — `feat(site): one page per solution`

---

### Task 10: The sign-in pages

**Files:**
- Modify: `packages/ui/src/auth/AuthLayout.css`, `apps/app/index.html`, `apps/portal/index.html`; `packages/ui/src/auth/AuthLayout.tsx` only to drop the two `auth-glow` spans

**Interfaces:**
- Consumes: nothing from the site (packages/ui cannot import it): the ground formula is repeated from Global Constraints with a comment naming `apps/site/src/styles/tokens.css` as its twin.
- Produces: no API change. Every export and prop of `AuthLayout.tsx` stays.

- [ ] **Step 1: Record the before state.** With `bun run dev` up, a throwaway script (same launch as Task 8) screenshots `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/onboarding`, `/oauth/consent`, `/login?choose`, and the portal's `/<slug>/accept/<id>` and `/<slug>/onboarding` (ids from `bun run seed:portal` on the demo workspace) at 360 and 1440, light and dark, into `.impeccable/tmp/auth-before/`.
- [ ] **Step 2: Restyle `AuthLayout.css`** per spec §10: `.auth { background: var(--ground); color: var(--on-ground) }`, no dot grid, no glows; `.auth-col` is the sheet (paper, ink, 4 px corners, shadow, padding) and holds `.auth-head` as its letterhead (heavy ink rule under the H1) with `.auth-rim`/`.auth-pane` inside it losing their own border, background and shadow; `.auth-col--wide` stays wider; the shell bar sits on the ground (transparent, `--on-ground` text, the language button a ghost); inputs label-over-value as today; the primary button is Fiori's emphasized button; `.auth-tile--positive` becomes the green stamp; the footer text is `--on-ground` at reduced opacity through `color-mix`. Focus rings stay visible on both paper and ground.
- [ ] **Step 3: First paint.** In both `index.html` files the `html` background becomes `#11539d`, and `#003879` under `prefers-color-scheme: dark`; confirm each against `getComputedStyle(document.querySelector(".auth")).backgroundColor` in that scheme and keep the comment explaining why the value is fixed.
- [ ] **Step 4: Verify behaviour is untouched** — `bun run test:ui && bun run test:app && bunx tsc -p packages/ui/tsconfig.json --noEmit && bun --cwd apps/app build && bun --cwd apps/portal build`. Expected: PASS with no test edited.
- [ ] **Step 5: Record the after state** with the same script into `.impeccable/tmp/auth-after/` and look at every pair: nothing clipped at 360, the supplier's long name ellipsizes in the shell bar, password managers still see one `<form>` (the DOM is unchanged), the wide pages and the steps read on the sheet.
- [ ] **Step 6: Commit** — `feat(ui): the sign-in pages wear the site's sheet and ground`

---

### Task 11: Copy pass, gates, records

**Files:**
- Modify: `apps/site/src/i18n/{es,eu}.ts`, `CLAUDE.md` ("The marketing site" section and the auth paragraph), `docs/superpowers/specs/2026-10-30-marketing-site-design.md` and `2026-10-31-auth-pages-redesign-design.md` (one line at the top of each naming the 2026-11-11 spec as what replaced their look), `PRODUCT.md` only if a fact changed
- Create: `DESIGN.md`, `.impeccable/design.json` (by the documenter)

- [ ] **Step 1: Read es and eu end to end** against en: SAP Business One's own words (oferta de ventas / salmenta-eskaintza as SAP's localisation names them), no English left behind, `[…]` markers equal. Run `bun test apps/site/test/i18n.test.ts`. PASS.
- [ ] **Step 2: Run every gate** — `bun run build:site && CHROME=… bun run test:site && bun test apps/server/test/demo-request.test.ts apps/server/test/origin-guard.test.ts && bun run test:ui`, the three type-checks, and Lighthouse mobile on `/`, `/es/`, `/eu/` and `/product/customer-portal/` (Performance ≥ 95, Accessibility 100, Best practices 100, SEO 100). Expected: all PASS; no `t.todo` left in `apps/site/test`.
- [ ] **Step 3: Detector and finish review** — `impeccable detect --json` on the changed site and auth files once; fix what it finds; dispatch `impeccable-finish-reviewer` against the direction contract and apply its ordered fixes; then `impeccable-documenter` writes `DESIGN.md` and `.impeccable/design.json`.
- [ ] **Step 4: Update `CLAUDE.md`**: the site section describes the ground and sheets, the product menu, the solution pages, `SOLUTIONS`, `Snapshot.astro` and `bun --cwd apps/site snapshots` with `bun run seed:demo`, the qualifying fields and `demoFit`; the auth paragraph names this spec.
- [ ] **Step 5: Commit** — `docs: the site and sign-in redesign's records`

---

## Self-review notes

- Spec §6.1–6.10 → Tasks 2, 3, 4, 6; §7 → Tasks 1, 9; §8 → Tasks 5, 6; §9 → Tasks 7, 8; §10 → Task 10; §11 → Tasks 1, 8, 11; §12's order is kept except that the solution routes exist from Task 1, so the menu's links always resolve.
- Two details the plan settles differently from the spec's first wording, both written back into the spec: the ground is one formula valid in both schemes (the auth pages have no scheme media query, only the loaded theme), and the security page's snapshot is Settings → SAP agent (the setup wizard runs on Windows and cannot be captured by this script).
