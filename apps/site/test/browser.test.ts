import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";

// The built site in a real browser (spec 2026-10-30 §12): no horizontal scroll at any Fiori width in
// either theme, a page that works with JavaScript off, and reduced motion showing end states.
// Needs `bun run build:site` and CHROME=<a Chromium executable>; skips otherwise.

const DIST = new URL("../dist/", import.meta.url).pathname;
const run = Boolean(process.env.CHROME) && existsSync(`${DIST}index.html`);
if (!run) console.warn("browser tests skipped: set CHROME and run `bun run build:site` first");
const t = run ? test : test.skip;

/** WCAG contrast of two colours the page normalised to "rgb(r, g, b)" (`rgbOf`, in the page). */
const contrast = (a: string, b: string) => {
  const lum = (c: string) => {
    const [r, g, b] = c.match(/\d+/g)!.slice(0, 3).map((v) => {
      const x = Number(v) / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** In the page: any CSS colour (color(srgb …), oklab(…), rgb(…)) as "rgb(r, g, b)", through a canvas. */
const RGB_OF = `(c) => { const x = document.createElement("canvas").getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 1, 1);
  const [r, g, b] = x.getImageData(0, 0, 1, 1).data; return \`rgb(\${r}, \${g}, \${b})\`; }`;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let origin = "";
beforeAll(async () => {
  if (!run) return;
  // Caddy's try_files {path} {path}/index.html over dist, in-process.
  server = Bun.serve({ port: 0, fetch: async (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname);
    const file = Bun.file(DIST + (path.endsWith("/") ? `${path}index.html` : path).slice(1));
    return (await file.exists()) ? new Response(file) : new Response(Bun.file(`${DIST}404/index.html`), { status: 404 });
  } });
  origin = server.url.origin;
  browser = await chromium.launch({ executablePath: process.env.CHROME });
});
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

t("no horizontal scroll at any width, in Morning or Evening", async () => {
  const overflows: string[] = [];
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme });
      for (const path of ["/", "/es/", "/eu/", "/privacy/", "/eu/cookies/", "/eu/thanks/", ...["ai-quoting", "configurator", "sap-quotations", "customer-portal", "project-tracking", "reports", "ask-your-sap", "security"].map((s) => `/eu/product/${s}/`), "/product/security/", "/es/product/customer-portal/"]) {
        await page.goto(new URL(path, server.url).href);
        const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (extra > 0) overflows.push(`${path} at ${width}px, ${colorScheme}: ${extra}px too wide`);
      }
      await page.close();
    }
  }
  expect(overflows).toEqual([]);
}, 120_000);

t("with JavaScript off the page and the form work, and nothing asks for consent", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(server.url.href);
  expect(await page.locator("h1").isVisible()).toBe(true);
  await page.locator("#demo").scrollIntoViewIfNeeded();
  expect(await page.locator("#demo button[type=submit]").isVisible()).toBe(true);
  expect(await page.locator(".consent").isVisible()).toBe(false);
  // the native popover menu needs no script either
  await page.setViewportSize({ width: 390, height: 800 });
  await page.click("button[popovertarget=menu]");
  expect(await page.locator("#menu").isVisible()).toBe(true);
  await context.close();
});

t("reduced motion shows the finished quotation", async () => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(`${origin}/`);
  expect(await page.locator(".hero .stamp").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
  expect(await page.locator(".hero .line--writing").evaluate((e) => getComputedStyle(e).clipPath)).toBe("none");
  await page.close();
});

t("the stamp and the assistant's violet reach 4.5:1 on paper in both schemes", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme, reducedMotion: "reduce" });
    await page.goto(`${origin}/`);
    const pairs = await page.evaluate((src) => {
      const rgbOf = eval(src) as (c: string) => string;
      const paper = rgbOf(getComputedStyle(document.querySelector(".hero")!).backgroundColor);
      return [".hero .stamp", ".hero h1 .accent", ".hero .ai-text"].map((s) => [s, rgbOf(getComputedStyle(document.querySelector(s)!).color), paper] as const);
    }, RGB_OF);
    for (const [s, fg, paper] of pairs) expect([colorScheme, s, contrast(fg, paper) >= 4.5]).toEqual([colorScheme, s, true]);
    await page.close();
  }
});

t("on a phone the actions sit above the line table", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${origin}/eu/`);
  const y = (s: string) => page.locator(s).first().evaluate((e) => e.getBoundingClientRect().top);
  expect(await y(".hero .btn--primary, .hero .btn--emph")).toBeLessThan(await y(".hero .lines"));
  await page.close();
});

t("the ground and the sheet reach 4.5:1 in both schemes", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme });
    await page.goto(new URL("/product/security/", server.url).href);
    const pairs = await page.evaluate((src) => {
      const rgbOf = eval(src) as (c: string) => string;
      return [".ground", ".sheet"].map((s) => {
        const cs = getComputedStyle(document.querySelector(s)!);
        return [s, rgbOf(cs.color), rgbOf(cs.backgroundColor)] as const;
      });
    }, RGB_OF);
    for (const [s, fg, bg] of pairs) expect([colorScheme, s, contrast(fg, bg) >= 4.5]).toEqual([colorScheme, s, true]);
    await page.close();
  }
});

t("without JavaScript the Product menu opens and the pill is visible at 360", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
  const page = await context.newPage();
  await page.goto(server.url.href);
  expect(await page.locator(".pill").isVisible()).toBe(true);
  await page.locator("[popovertarget=product-menu]").click();
  expect(await page.locator("#product-menu a").first().isVisible()).toBe(true);
  await context.close();
});

t("picking a tab shows its panel and hides the others, JavaScript off", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  await page.locator('label[for="tab-reports"]').click();
  expect(await page.locator("#panel-reports").isVisible()).toBe(true);
  expect(await page.locator("#panel-ai-quoting").isVisible()).toBe(false);
  await context.close();
});

t("choosing another ERP shows the honest note; the form still submits", async () => {
  const page = await browser.newPage();
  await page.goto(`${origin}/#demo`);
  expect(await page.locator("#demo .not-b1").isVisible()).toBe(false);
  await page.selectOption("#demo select[name=erp]", "other");
  expect(await page.locator("#demo .not-b1").isVisible()).toBe(true);
  expect(await page.locator("#demo button[type=submit]").isEnabled()).toBe(true);
  await page.close();
});

t("an English page follows the browser's language until a language is picked", async () => {
  const context = await browser.newContext({ locale: "eu-ES" });
  const page = await context.newPage();
  await page.goto(`${origin}/privacy/?x=1#top`);
  expect(page.url()).toBe(`${origin}/eu/privacy/?x=1#top`);
  await page.goto(`${origin}/es/`); // a language's own URL is never redirected
  expect(page.url()).toBe(`${origin}/es/`);
  await page.locator('footer a[hreflang="en"]').click();
  await page.waitForURL(`${origin}/`);
  await page.goto(`${origin}/product/security/`); // the pick is remembered over the browser
  expect(page.url()).toBe(`${origin}/product/security/`);
  await context.close();
  const english = await browser.newPage({ locale: "fr-FR" }); // no Confire language: English stays
  await english.goto(`${origin}/`);
  expect(english.url()).toBe(`${origin}/`);
  await english.close();
});
