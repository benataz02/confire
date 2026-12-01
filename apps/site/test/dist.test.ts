import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { rawColours } from "../scripts/prebuild.ts";

// Reads the built site: run `bun run build:site` first (CI does, spec 2026-10-30 §12).

const DIST = new URL("../dist/", import.meta.url).pathname;
const built = existsSync(`${DIST}index.html`);
if (!built) console.warn("apps/site/dist is missing: run `bun run build:site` first; skipping the dist tests");
const t = built ? test : test.skip;
const SLUGS = ["ai-quoting", "configurator", "sap-quotations", "customer-portal", "project-tracking", "reports", "ask-your-sap", "security"];

const read = (p: string) => readFileSync(DIST + p, "utf8");
const files = (dir = ""): string[] => readdirSync(DIST + dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(`${dir}${e.name}/`) : [`${dir}${e.name}`]));
const html = () => files().filter((f) => f.endsWith(".html"));
const ldJson = (h: string) => [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!));
/** The file a site URL path serves (Caddy: try_files {path} {path}/index.html). */
const fileOf = (path: string) => (path.endsWith("/") ? `${path}index.html` : path).slice(1);

t.each([["index.html", "en", "https://confire.ai/"], ["es/index.html", "es", "https://confire.ai/es/"], ["eu/index.html", "eu", "https://confire.ai/eu/"]])(
  "%s has its language, canonical and alternates", (file, lang, url) => {
    const h = read(file);
    expect(h).toContain(`<html lang="${lang}"`);
    expect(h).toContain(`<link rel="canonical" href="${url}"`);
    for (const l of ["en", "es", "eu", "x-default"]) expect(h).toMatch(new RegExp(`hreflang="${l}"`));
    expect(h).toContain(`og:locale" content="${({ en: "en_GB", es: "es_ES", eu: "eu_ES" } as Record<string, string>)[lang]}"`);
    expect(h.match(/<h1[\s>]/g)).toHaveLength(1);
  });

t("every page has one h1, a title and a description", () => {
  for (const f of html()) {
    const h = read(f);
    expect([f, h.match(/<h1[\s>]/g)?.length]).toEqual([f, 1]);
    expect(h).toMatch(/<title>[^<]+<\/title>/);
    expect(h).toMatch(/<meta name="description" content="[^"]+"/);
  }
});

t("the language menu keeps the page", () => {
  const h = read("es/privacy/index.html");
  expect(h).toContain('href="/privacy/"');
  expect(h).toContain('href="/eu/privacy/"');
  expect(h).toContain('<link rel="alternate" hreflang="en" href="https://confire.ai/privacy/"');
});

t("every internal link resolves to a built file", () => {
  const missing = new Set<string>();
  for (const f of html()) {
    const h = read(f);
    const paths = [
      ...[...h.matchAll(/\s(?:href|src)="(\/[^"#?]*)/g)].map((m) => m[1]!),
      ...[...h.matchAll(/content="https:\/\/confire\.ai(\/[^"#?]*)"/g)].map((m) => m[1]!),
    ].filter((p) => !p.startsWith("/api/"));
    for (const p of paths) if (!existsSync(DIST + fileOf(p))) missing.add(`${f} → ${p}`);
  }
  expect([...missing]).toEqual([]);
});

t("utility pages are noindex and out of the sitemap", () => {
  for (const lang of ["", "es/", "eu/"]) {
    for (const page of ["thanks", "demo-error", "404"]) expect(read(`${lang}${page}/index.html`)).toContain('<meta name="robots" content="noindex"');
  }
  const sitemap = read("sitemap-0.xml");
  for (const page of ["thanks", "demo-error", "404"]) expect(sitemap).not.toContain(`/${page}/`);
  expect(sitemap).toContain("https://confire.ai/eu/privacy/");
  expect(sitemap).toContain('hreflang="es"');
});

t("robots.txt welcomes the AI crawlers and names the sitemap", () => {
  const robots = read("robots.txt");
  for (const bot of ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User", "Google-Extended", "Applebot-Extended"]) {
    expect(robots).toContain(`User-agent: ${bot}\nAllow: /`);
  }
  expect(robots).toContain("Sitemap: https://confire.ai/sitemap-index.xml");
  expect(robots).not.toContain("Disallow");
});

t("llms.txt has a section per language", () => {
  const llms = read("llms.txt");
  expect(llms.startsWith("# Confire\n")).toBe(true);
  for (const s of ["## English", "## Español", "## Euskara"]) expect(llms).toContain(s);
  expect(llms).toContain("(https://confire.ai/es/privacy/)");
  expect(llms).not.toContain("thanks");
});

t("no inline executable script", () => {
  for (const f of html()) {
    for (const m of read(f).matchAll(/<script([^>]*)>/g)) {
      if (!/\ssrc=/.test(m[1]!)) expect([f, m[1]]).toEqual([f, ' type="application/ld+json"']);
    }
  }
});

t("no raw colour in built CSS outside the palette's own blocks", () => {
  // @confire/brand's .site/.auth blocks are the palette; everything else names its tokens. The
  // minifier writes `transparent` as #0000 and a mask's `black` as #000: the same allowed values.
  const allowed = (css: string) => css.replace(/(^|\})(\.site,\.auth|\.auth)\{[^{}]*\}/g, "$1").replace(/#0000(?![0-9a-f])/gi, "transparent")
    .replace(/mask-image:[^;}]*/g, (m) => m.replace(/#000(?![0-9a-f])/gi, "black"));
  for (const f of files("_astro/").filter((f) => f.endsWith(".css"))) expect([f, rawColours(allowed(read(f)))]).toEqual([f, []]);
});

t.each(["index.html", "es/index.html", "eu/index.html"])("%s carries its structured data", (f) => {
  const types = ldJson(read(f)).map((o) => o["@type"]);
  expect(types).toEqual(expect.arrayContaining(["Organization", "WebSite", "SoftwareApplication", "FAQPage"]));
});

t("the FAQ in JSON-LD matches the visible FAQ", () => {
  for (const f of ["index.html", "es/index.html", "eu/index.html"]) {
    const h = read(f);
    const faq = ldJson(h).find((o) => o["@type"] === "FAQPage");
    // only the FAQ's own questions: the roles section is <details> too
    const section = h.slice(h.indexOf('id="faq"'), h.indexOf("</section>", h.indexOf('id="faq"')));
    const visible = [...section.matchAll(/<summary>([^<]+)</g)].map((m) => m[1]!.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    expect(faq.mainEntity.map((q: { name: string }) => q.name)).toEqual(visible);
  }
});

t("legal pages carry a breadcrumb", () => {
  const crumbs = ldJson(read("eu/cookies/index.html")).find((o) => o["@type"] === "BreadcrumbList");
  expect(crumbs.itemListElement.map((i: { item: string }) => i.item)).toEqual(["https://confire.ai/eu/", "https://confire.ai/eu/cookies/"]);
});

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

t("first view stays under 200 KB gzipped before consent", () => {
  const h = read("index.html");
  const assets = [...h.matchAll(/(?:href|src)="(\/_astro\/[^"]+\.(?:css|js))"/g)].map((m) => m[1]!);
  const fonts = [...h.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)].map((m) => m[1]!);
  const bytes = gzipSync(h).length + assets.reduce((n, a) => n + gzipSync(readFileSync(DIST + a.slice(1))).length, 0)
    + fonts.reduce((n, f) => n + readFileSync(DIST + f.slice(1)).length, 0);
  expect(bytes).toBeLessThanOrEqual(200_000);
});

t("at most two fonts are preloaded", () => {
  for (const f of html()) expect((read(f).match(/as="font"/g) ?? []).length).toBeLessThanOrEqual(2);
});

t("no third-party host in the built HTML before consent", () => {
  for (const f of html()) expect([f, /facebook|licdn|linkedin\.com\/li|plausible/.test(read(f))]).toEqual([f, false]);
});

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

t("the hero holds the headline, both actions as links and the working demo", () => {
  const h = read("es/index.html");
  const hero = h.slice(h.indexOf('class="hero"'), h.indexOf("</section>", h.indexOf('class="hero"')));
  expect(hero).toMatch(/<h1[\s>]/);
  expect(hero).toContain('href="#demo"');
  expect(hero).toContain('href="#how"');
  expect((hero.match(/<input type="radio" name="step"/g) ?? []).length).toBe(3);
  // every step's card is in the HTML, so the demo works with JavaScript off
  for (const v of ["mail", "config", "quote"]) expect(hero).toContain(`ui--${v}`);
  expect(h).not.toMatch(/<video|youtube|vimeo/i);
});

t("the trust line names products in words and disclaims SAP", () => {
  const h = read("index.html");
  const strip = h.slice(h.indexOf('class="trust'), h.indexOf("</p>", h.indexOf('class="trust')));
  expect(strip).not.toMatch(/<svg/);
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

t("the switcher holds every solution's text and link without scripts", () => {
  const h = read("es/index.html");
  const sw = h.slice(h.indexOf('id="solutions"'), h.indexOf('id="work"'));
  expect((sw.match(/<input type="radio" name="solution"/g) ?? []).length).toBe(8);
  expect((sw.match(/ checked/g) ?? []).length).toBe(1);
  for (const s of SLUGS) expect(sw).toContain(`href="/es/product/${s}/"`);
});

t("no sentence builds reports over MCP", () => {
  for (const f of html()) expect([f, /reports?[^.]{0,60}\b(over|through|via|with)\s+MCP/i.test(read(f))]).toEqual([f, false]);
});

t("no pending snapshot ships, and each has its provenance", () => {
  for (const f of html()) expect([f, read(f).includes("snap--pending")]).toEqual([f, false]);
  const dir = new URL("../src/assets/snapshots/", import.meta.url);
  const prov = JSON.parse(readFileSync(new URL("snapshots.json", dir), "utf8"));
  for (const f of readdirSync(dir).filter((f) => f.endsWith("-light.png"))) expect(Object.keys(prov)).toContain(f.replace("-light.png", ""));
});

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

t("every #demo link has its target on the same page", () => {
  for (const f of html()) {
    const h = read(f);
    if (h.includes('href="#demo"')) expect([f, h.includes('id="demo"')]).toEqual([f, true]);
  }
});

t("without popover support the menus hide instead of spilling over the page", () => {
  const css = files("_astro/").filter((f) => f.endsWith(".css")).map(read).join("");
  expect(css).toMatch(/@supports not selector\(:popover-open\)\s*\{\s*\[popover\],\s*\[popovertarget\]\s*\{\s*display:\s*none/);
});

t("every guide has its page in English and Spanish only, with an answer first and its schema", () => {
  for (const g of ["sap-business-one-cpq", "beas-quoting", "ai-for-sap-business-one"]) {
    for (const f of [`${g}/index.html`, `es/${g}/index.html`]) {
      const h = read(f);
      const types = ldJson(h).map((o) => o["@type"]);
      expect([f, types]).toEqual([f, ["BreadcrumbList", "Article", "FAQPage"]]);
      expect([f, /<p class="lead answer">[^<]{200,}/.test(h)]).toEqual([f, true]);
      expect([f, h.includes('hreflang="eu"')]).toEqual([f, false]);
    }
    expect([g, existsSync(`${DIST}eu/${g}/index.html`)]).toEqual([g, false]);
  }
});
