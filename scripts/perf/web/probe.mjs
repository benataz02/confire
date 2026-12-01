// Perf lane A2: runtime numbers per page of the staff SPA, production build, against serve.ts (:3200).
//
//   taskset -c 12-15 node scripts/perf/web/probe.mjs --dist <dist> [--label base] [--runs 3]
//     [--out .perf/results/<label>.json] [--pages home,configs] [--lang es] [--no-idle] [--no-leak] [--shots]
//
// Exits 1 when a page has a problem: a console error, a failed RPC, a visible i18n key, a blank icon,
// an interaction that failed, or focus lost after an overlay closed. UI5 asset warnings and CDN
// requests other than fonts are metrics (ui5_warnings, cdn_requests), not problems: the baseline has them.
//
// The page stays on http://localhost:5173 (the server's own origin, tenant.ts authUrl) and every request
// is intercepted: static files come from --dist, /rpc /api /files go to :3200. The user's Vite sees nothing.
import { chromium } from "/home/benataz02/.npm/_npx/705bc6b22212b352/node_modules/playwright-core/index.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, extname, join, resolve } from "node:path";

const CHROME = "/home/benataz02/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome";
const ORIGIN = "http://localhost:5173";
const API = "http://localhost:3200";
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const flag = (k) => argv.includes(`--${k}`);
const REPO = resolve(dirname(new URL(import.meta.url).pathname), "../../..");
const DIST = resolve(arg("dist", "/tmp/perf-web/dist-base"));
const LABEL = arg("label", "base");
const RUNS = Number(arg("runs", "3"));
const OUT = arg("out", join(REPO, `.perf/results/${LABEL}.json`));
const LANG = arg("lang", "");
const IDLE = !flag("no-idle");
const LEAK = !flag("no-leak");
const SHOTS = flag("shots");
const SNAPSHOTS = flag("heap-snapshots"); // the leak cycle writes .perf/heap-c2/-c10.heapsnapshot (heapdiff.ts)
const seed = JSON.parse(readFileSync(join(REPO, ".perf/seed.json"), "utf8"));
const S = `/${seed.slug}`;
const PAGES = {
  home: `${S}/`,
  configs: `${S}/configurations`,
  board: `${S}/configurations?view=board`,
  config: `${S}/configurations/${seed.configId}`,
  model: `${S}/models/${seed.models.fixture}`,
  b1list: `${S}/b1/Quotations`,
  settings: `${S}/settings?tab=users`,
  crm: `${S}/crm`,
};
const ONLY = arg("pages", "") ? arg("pages").split(",") : Object.keys(PAGES);
if (!existsSync(join(DIST, "index.html"))) throw new Error(`no index.html in ${DIST}`);

const MIME = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".ico": "image/x-icon" };
const API_PATH = /^\/(rpc|api|files|download)(\/|$)/;

// Every message key of the app's and the shells' bundles: one rendered as text means its bundle was not in yet.
const I18N_KEYS = (() => {
  const keys = new Set();
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) {
    if (f.isDirectory()) walk(join(d, f.name));
    else if (f.name.endsWith(".properties")) for (const l of readFileSync(join(d, f.name), "utf8").split("\n")) { const m = /^([A-Z][A-Z0-9_]*_[A-Z0-9_]+)\s*=/.exec(l); if (m) keys.add(m[1]); }
  } };
  walk(join(REPO, "apps/app/src/i18n")); walk(join(REPO, "packages/ui/src/i18n"));
  return [...keys];
})();

// --- in-page instrumentation (before any app script) ---------------------------------------------
const INIT = () => {
  const P = (window.__perf = { lcp: 0, longtasks: [], events: [], armed: 0, t0: null, lastFrame: 0, commits: 0, mounted: 0, c0: 0 });
  // React reports each commit to a devtools hook when one is present at load, production builds included.
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, isDisabled: false, renderers: new Map(), inject: () => 1,
    onCommitFiberRoot: () => { P.commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longtasks.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) P.events.push([e.startTime, e.duration, e.name, e.interactionId]); })
    .observe({ type: "event", buffered: true, durationThreshold: 16 });
  // An action's start is its first input event; its end, the frame after the DOM's last change.
  for (const t of ["keydown", "pointerdown", "mousedown", "click", "wheel"]) addEventListener(t, (e) => { if (P.armed && P.t0 === null) P.t0 = e.timeStamp; }, true);
  let mo = null, last = 0;
  P.arm = () => {
    P.armed = performance.now(); P.t0 = null; last = 0; P.lastFrame = 0; P.mounted = 0; P.c0 = P.commits;
    mo?.disconnect();
    // An open UI5 popover rewrites its `popover` attribute every 300 ms (its reposition timer): not a change.
    mo = new MutationObserver((ms) => {
      // UI5 elements React added in the light DOM: a remounted cell counts again.
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) {
        if (n.tagName.startsWith("UI5-")) P.mounted++;
        for (const d of n.querySelectorAll("*")) if (d.tagName.startsWith("UI5-")) P.mounted++;
      }
      if (ms.every((m) => m.attributeName === "popover")) return;
      last = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => { P.lastFrame = performance.now(); }));
    });
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  P.settled = (quiet = 400, max = 20000) => new Promise((res) => {
    const tick = () => {
      const now = performance.now();
      if ((now - Math.max(last, P.armed) >= quiet && P.lastFrame >= last) || now - P.armed > max) {
        mo?.disconnect(); mo = null;
        const t0 = P.t0 ?? P.armed;
        const inp = P.events.filter((e) => e[0] >= P.armed - 1 && e[3]).reduce((m, e) => Math.max(m, e[1]), 0);
        res({ ms: Math.max(0, (P.lastFrame || now) - t0), inp, timedOut: now - P.armed > max, commits: P.commits - P.c0, mounted: P.mounted });
      } else setTimeout(tick, 25);
    };
    setTimeout(tick, 25);
  });
};

const COUNT_DOM = () => {
  let nodes = 0, light = 0, ui5 = 0, roots = 0;
  const walk = (root, shadow) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      nodes++; if (!shadow) light++;
      if (n.nodeType === 1) {
        if (n.tagName.startsWith("UI5-")) ui5++;
        if (n.shadowRoot) { roots++; walk(n.shadowRoot, true); nodes--; /* the root itself is counted inside */ }
      }
    }
  };
  walk(document, false);
  return { nodes, light, ui5, roots };
};

/** Review Focus 1: message keys rendered as text, icons that drew nothing. */
const CHECKS = (keys) => {
  const known = new Set(keys); const rawKeys = new Set(); const blank = new Set();
  const ATTRS = ["text", "header-text", "title-text", "placeholder", "tooltip", "accessible-name", "primary-title", "subtitle-text"];
  const walk = (root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (n.nodeType === 3) { const t = n.textContent.trim(); if (known.has(t)) rawKeys.add(t); continue; }
      if (n.nodeType !== 1) continue;
      if (n.tagName.startsWith("UI5-")) for (const a of ATTRS) { const v = n.getAttribute(a); if (v && known.has(v.trim())) rawKeys.add(v.trim()); }
      if (n.tagName === "UI5-ICON" && n.getAttribute("name") && n.shadowRoot && n.isConnected && n.getClientRects().length) {
        const d = [...n.shadowRoot.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join("");
        if (!d) blank.add(n.getAttribute("name"));
      }
      if (n.shadowRoot) walk(n.shadowRoot);
    }
  };
  walk(document);
  const cdn = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => !u.startsWith(location.origin) && !/\/fonts\//.test(u));
  return { rawKeys: [...rawKeys], blankIcons: [...blank], cdn };
};

// --- one browser context, routed ----------------------------------------------------------------
async function newContext(browser, log) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: "en-US" });
  await ctx.addCookies([{ name: seed.cookie.split("=")[0], value: seed.cookie.slice(seed.cookie.indexOf("=") + 1), domain: "localhost", path: "/" }]);
  await ctx.addInitScript(INIT);
  if (LANG) await ctx.addInitScript((l) => localStorage.setItem("language", l), LANG);
  await ctx.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (API_PATH.test(url.pathname)) {
      const res = await route.fetch({ url: API + url.pathname + url.search, maxRedirects: 0 }).catch((e) => e);
      if (res instanceof Error) { log.failed.push(`${url.pathname} ${res.message.split("\n")[0]}`); return route.abort(); }
      const body = await res.body();
      log.bytes += body.length;
      if (url.pathname.startsWith("/rpc/")) {
        log.rpc.push({ path: url.pathname, status: res.status(), at: Date.now() });
        if (res.status() >= 400) log.failed.push(`${res.status()} ${url.pathname} ${body.toString().slice(0, 160)}`);
      }
      return route.fulfill({ response: res, body });
    }
    let file = join(DIST, decodeURIComponent(url.pathname));
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, "index.html");
    const body = readFileSync(file);
    log.bytes += body.length;
    if (/\.m?js$/.test(file)) { log.jsBytes += body.length; if (body.length > 100 * 1024) log.bigJs.push(`${url.pathname.split("/").pop()} ${Math.round(body.length / 1024)}KB`); }
    return route.fulfill({ status: 200, body, contentType: MIME[extname(file)] ?? "application/octet-stream" });
  });
  return ctx;
}

const newLog = () => ({ rpc: [], failed: [], console: [], ui5warn: [], bigJs: [], bytes: 0, jsBytes: 0, requests: 0 });

async function cdpOf(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  return cdp;
}
const metrics = async (cdp) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
async function heapMb(cdp) {
  for (let i = 0; i < 2; i++) await cdp.send("HeapProfiler.collectGarbage");
  return (await cdp.send("Runtime.getHeapUsage")).usedSize / 2 ** 20;
}
const settleNet = (page) => page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function watch(page, log) {
  page.on("console", (m) => {
    if (m.type() === "error" || (m.type() === "warning" && /NaN/.test(m.text()))) log.console.push(`${m.type()}: ${m.text().slice(0, 300)}`);
    else if (m.type() === "warning" && /not configured|falling back/i.test(m.text())) log.ui5warn.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => log.console.push(`pageerror: ${String(e.message ?? e).slice(0, 300)}`));
  page.on("request", (r) => { if (!r.url().startsWith("data:")) log.requests++; });
}

/** An action measured in the page: input → the frame after the DOM's last change (quiet 400 ms). */
async function measure(page, action) {
  await page.evaluate(() => window.__perf.arm());
  await action();
  return page.evaluate(() => window.__perf.settled());
}

/** Review Focus 2: after Escape closes an overlay, focus is back on something, not on <body>. */
async function focusKept(page, what, problems) {
  await sleep(300);
  // The deepest focused element, through shadow roots: what a keyboard user's next Tab starts from.
  const at = await page.evaluate(() => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    if (!a || a === document.body) return null;
    const host = a.getRootNode()?.host ?? a;
    return `${host.tagName.toLowerCase()}${host.getAttribute("icon") ? `[icon=${host.getAttribute("icon")}]` : ""}${host.id ? `#${host.id}` : ""} "${(host.textContent ?? "").trim().slice(0, 20)}"`;
  });
  if (!at) problems.push(`focus lost after closing ${what}`);
  (focusKept.log ??= []).push(`${what} → ${at}`);
}

// --- per-page interactions ------------------------------------------------------------------------
const INTERACTIONS = {
  async home(page, out, problems) {
    const bell = page.locator("ui5-shellbar").locator("[data-ui5-stable='notifications'], .ui5-shellbar-bell-button").first();
    out.open_notifications = await measure(page, () => bell.click());
    await page.keyboard.press("Escape");
    await focusKept(page, "notifications", problems);
    out.open_user_menu = await measure(page, () => page.locator("#user-menu-opener").click());
    if (!(await page.locator("ui5-user-menu[open]").count())) throw new Error("user menu did not open");
    await page.keyboard.press("Escape");
    await focusKept(page, "user menu", problems);
  },
  async configs(page, out, problems) {
    const search = page.locator("ui5-input[type='Search'], ui5-input[placeholder*='Search' i]").first();
    await search.click();
    out.search_type = await measure(page, () => page.keyboard.type("Cable", { delay: 50 }));
    out.search_apply = await measure(page, () => page.keyboard.press("Enter"));
    // Review Focus 3: a row selected before a page append is still selected after it (row ids are keys).
    // The first row's box (nth 0 is the header's select-all), clicked at its centre: the selection
    // cell intercepts a click on the element itself.
    const boxes = page.locator("[role=grid] ui5-checkbox");
    const checked = () => boxes.evaluateAll((els) => els.slice(1).filter((e) => e.checked).length);
    const selectable = await boxes.count() > 1;
    if (selectable) {
      const b = await boxes.nth(1).boundingBox();
      if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await sleep(300);
    }
    const selectedBefore = selectable ? await checked() : 0;
    // Scroll the grid's body to the bottom; lazy loading (infinite query) fetches the next page.
    out.scroll_bottom = await measure(page, () => page.evaluate(() => {
      window.__perf.t0 = performance.now();
      const el = [...document.querySelectorAll("[data-component-name='AnalyticalTableBody'], [data-component-name='AnalyticalTableContainer'] *")]
        .find((e) => e.scrollHeight > e.clientHeight + 10 && getComputedStyle(e).overflowY !== "visible");
      if (!el) throw new Error("no scrollable grid body");
      el.scrollTop = el.scrollHeight;
    }));
    if (selectable) {
      await page.evaluate(() => { for (const e of document.querySelectorAll("[data-component-name='AnalyticalTableBody'], [data-component-name='AnalyticalTableContainer'] *")) e.scrollTop = 0; });
      await sleep(500);
      const after = await checked();
      if (!selectedBefore) problems.push("could not select a row");
      else if (after < selectedBefore) problems.push(`selection lost after a page append (${selectedBefore} → ${after})`);
    }
    out.extra = { ...out.extra, select_checked: selectable ? 1 : 0 };
  },
  async config(page, out, problems) {
    // The fixture model's one checkbox, Coated: an autosave patch, a server recalculation, a re-render.
    out.change_input = await measure(page, () => page.locator("ui5-checkbox").first().click());
    // Back as it was, so the next run's cold load renders the same configuration.
    await measure(page, () => page.locator("ui5-checkbox").first().click());
    // Review Focus 2 through a footer button, not Escape: the page's messages popover, closed by its Close.
    const msgs = page.locator(["sys-enter-2", "error", "alert", "information"].map((i) => `ui5-button[icon='${i}']`).join(", ")).first();
    if (await msgs.count()) {
      await msgs.click();
      const close = page.locator("ui5-responsive-popover.confire-msgpop[open] ui5-bar ui5-button").last();
      await close.waitFor({ timeout: 5000 });
      await close.click();
      await focusKept(page, "the messages popover by its Close button", problems);
    } else problems.push("no messages button on the config page");
  },
  async model(page, out) {
    // Five characters into the first expression field (ExprInput carries data-expr-input) on the first
    // builder tab that shows one. UI5 tabs are clicked by their rendered text (ui5-tab is never "visible").
    const field = page.locator("[data-expr-input]:visible").first();
    for (const tab of ["Rules", "Item Structure"]) {
      if (await field.count()) break;
      await page.locator(`text=${tab} >> visible=true`).first().click();
      await settleNet(page); await sleep(800);
    }
    if (!(await field.count())) throw new Error("no expression field on the model page");
    // The tab's own size, before typing: what the expression fields cost while they sit there.
    const dom = await page.evaluate(COUNT_DOM);
    out.extra = { expr_fields: await page.locator("[data-expr-input]").count(), expr_tab_ui5_elements: dom.ui5, expr_tab_dom_nodes: dom.nodes };
    await field.click();
    out.expr_type = await measure(page, () => page.keyboard.type(" *1.0", { delay: 50 }));
  },
  async b1list(page, out) {
    out.view_settings_open = await measure(page, () => page.locator("ui5-button[tooltip='View settings']").first().click());
    if (!(await page.locator("ui5-dialog[open]").count())) throw new Error("view settings dialog did not open");
    out.view_settings_close = await measure(page, () => page.keyboard.press("Escape"));
    // Export reads every page (up to its cap) through the list's query; the grid keeps only what it had.
    const rowCount = () => page.locator("[role=grid]").first().getAttribute("aria-rowcount").then(Number);
    const before = await rowCount();
    const exp = page.locator("ui5-button[icon='excel-attachment']").first();
    if (await exp.count()) {
      out.export = await measure(page, () => exp.click());
      await settleNet(page); await sleep(500);
      out.extra = { ...out.extra, export_rows_before: before, export_rows_after: await rowCount() };
    }
  },
};

// --- one page, cold ---------------------------------------------------------------------------
async function probePage(browser, id) {
  const log = newLog();
  const ctx = await newContext(browser, log);
  const page = await ctx.newPage();
  watch(page, log);
  const cdp = await cdpOf(ctx, page);
  const m0 = await metrics(cdp);
  await page.goto(ORIGIN + PAGES[id], { waitUntil: "load" });
  await settleNet(page);
  await sleep(2000);
  const m1 = await metrics(cdp);
  const landed = new URL(page.url()).pathname;
  const perf = await page.evaluate(() => ({ lcp: window.__perf.lcp, lt: window.__perf.longtasks, vis: document.visibilityState,
    external: performance.getEntriesByType("resource").filter((e) => !e.name.startsWith(location.origin)).length }));
  const dom = await page.evaluate(COUNT_DOM);
  const counters = await cdp.send("Memory.getDOMCounters");
  const heap = await heapMb(cdp);
  if (SHOTS) await page.screenshot({ path: `/tmp/perf-web/shot-${id}.png` });
  const checks = await page.evaluate(CHECKS, I18N_KEYS);
  const r = {
    commits: await page.evaluate(() => window.__perf.commits), ui5_warnings: log.ui5warn.length, cdn_requests: checks.cdn.length,
    js_heap_mb: heap, dom_nodes: dom.nodes, light_dom_nodes: dom.light, ui5_elements: dom.ui5, shadow_roots: dom.roots,
    dom_counter_nodes: counters.nodes, js_event_listeners: counters.jsEventListeners,
    script_ms: (m1.ScriptDuration - m0.ScriptDuration) * 1000, task_ms: (m1.TaskDuration - m0.TaskDuration) * 1000,
    lcp_ms: perf.lcp, long_tasks: perf.lt.length, long_task_ms: perf.lt.reduce((a, t) => a + t[1], 0),
    requests: log.requests, transfer_kb: log.bytes / 1024, js_transfer_kb: log.jsBytes / 1024, rpc_calls: log.rpc.length,
  };
  // external: what the app fetches past our routing (UI5's fonts and CLDR from jsdelivr), left as is.
  const notes = { landed, visibility: perf.vis, external: perf.external, problems: [] };
  if (!landed.startsWith(PAGES[id].split("?")[0].replace(/\/$/, ""))) notes.problems.push(`landed on ${landed}`);
  if (checks.rawKeys.length) notes.problems.push(`i18n keys shown: ${checks.rawKeys.join(", ")}`);
  if (checks.blankIcons.length) notes.problems.push(`blank icons: ${checks.blankIcons.join(", ")}`);
  notes.cdn = checks.cdn; notes.ui5warn = [...new Set(log.ui5warn)]; notes.bigJs = log.bigJs;
  // Interactions, then the idle window (after them, so their own requests have finished).
  const acts = {};
  if (INTERACTIONS[id]) {
    try { await INTERACTIONS[id](page, acts, notes.problems); } catch (e) { notes.problems.push(`interaction failed: ${e.message.split("\n")[0]}`); }
    Object.assign(r, acts.extra); delete acts.extra;
    for (const [k, v] of Object.entries(acts)) {
      r[`${k}_ms`] = v.ms; r[`${k}_inp_ms`] = v.inp; r[`${k}_commits`] = v.commits; r[`${k}_ui5_mounted`] = v.mounted;
      if (v.timedOut) notes.problems.push(`${k} timed out`);
    }
    await settleNet(page);
  }
  // Back to the tab: TanStack Query's focus manager listens to visibilitychange and refetches stale queries.
  {
    const before = log.rpc.length;
    await page.evaluate(() => {
      const flip = (v) => { Object.defineProperty(document, "visibilityState", { value: v, configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
      flip("hidden"); flip("visible"); delete document.visibilityState;
    });
    await sleep(3000); await settleNet(page);
    r.refocus_rpc = log.rpc.length - before;
    notes.refocusRpc = log.rpc.slice(before).map((x) => x.path);
  }
  if (IDLE) {
    await sleep(1000);
    const before = log.rpc.length;
    await sleep(30000);
    r.idle_rpc_per_min = (log.rpc.length - before) * 2;
    notes.idleRpc = log.rpc.slice(before).map((x) => x.path);
  }
  notes.console = [...new Set(log.console)];
  notes.failed = [...new Set(log.failed)];
  notes.focus = focusKept.log ?? []; focusKept.log = [];
  if (notes.console.length) notes.problems.push(`console: ${notes.console.length}`);
  if (notes.failed.length) notes.problems.push(`failed: ${notes.failed.length}`);
  await ctx.close();
  return { r, notes };
}

// --- in-app navigation, 10 cycles --------------------------------------------------------------
async function probeLeak(browser) {
  const log = newLog();
  const ctx = await newContext(browser, log);
  const page = await ctx.newPage();
  watch(page, log);
  const cdp = await cdpOf(ctx, page);
  await page.goto(ORIGIN + PAGES.home, { waitUntil: "load" });
  await settleNet(page);
  await page.evaluate(() => { window.__noReload = 1; });
  // TanStack Router follows popstate: a pushState plus the event is an in-app navigation, no reload.
  const go = async (path) => {
    await page.evaluate((p) => { history.pushState({ __TSR_index: history.length }, "", p); dispatchEvent(new PopStateEvent("popstate", { state: history.state })); }, path);
    await settleNet(page);
    await sleep(500);
    titles.add(await page.title());
  };
  const titles = new Set();
  const route = ["configs", "config", "model", "b1list", "home"];
  const snap = async () => ({ heap: await heapMb(cdp), dom: await page.evaluate(COUNT_DOM), c: await cdp.send("Memory.getDOMCounters") });
  const heapSnapshot = async (name) => {
    const chunks = [];
    const onChunk = (e) => chunks.push(e.chunk);
    cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
    cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
    writeFileSync(join(REPO, `.perf/${name}.heapsnapshot`), chunks.join(""));
  };
  let first;
  const series = []; // per cycle: is it growing, or a one-time warm-up?
  for (let i = 1; i <= 10; i++) {
    for (const id of route) await go(PAGES[id]);
    await sleep(1000);
    const now = await snap();
    series.push({ heap: Math.round(now.heap * 100) / 100, nodes: now.c.nodes, listeners: now.c.jsEventListeners });
    if (i === 1) first = now;
    if (SNAPSHOTS && (i === 2 || i === 10)) await heapSnapshot(`heap-c${i}`);
  }
  const last = await snap();
  const reloaded = !(await page.evaluate(() => window.__noReload === 1));
  await ctx.close();
  return {
    r: {
      "leak.heap_growth_mb": last.heap - first.heap, "leak.heap_c1_mb": first.heap, "leak.heap_c10_mb": last.heap,
      "leak.dom_nodes_c1": first.dom.nodes, "leak.dom_nodes_c10": last.dom.nodes, "leak.ui5_elements_c1": first.dom.ui5, "leak.ui5_elements_c10": last.dom.ui5,
      "leak.counter_nodes_c1": first.c.nodes, "leak.counter_nodes_c10": last.c.nodes, "leak.documents_c1": first.c.documents, "leak.documents_c10": last.c.documents,
      "leak.listeners_c1": first.c.jsEventListeners, "leak.listeners_c10": last.c.jsEventListeners,
      // After the first cycle's warm-up (UI5 popovers, React's alternate fibers, the query cache): what
      // still grows per cycle is the leak. heap_slope keeps V8's code tier-up in it (~0.2 MB/cycle).
      "leak.nodes_growth_after_warmup": series[9].nodes - series[1].nodes, "leak.listeners_growth_after_warmup": series[9].listeners - series[1].listeners,
      "leak.heap_slope_mb": (series[9].heap - series[2].heap) / 7,
    },
    notes: { reloaded, series, titles: [...titles], failed: [...new Set(log.failed)], console: [...new Set(log.console)] },
  };
}

// --- the suite -----------------------------------------------------------------------------------
const UNITS = { _mb: "MB", _ms: "ms", _kb: "KB", _per_min: "/min" };
const unitOf = (k) => Object.entries(UNITS).find(([s]) => k.endsWith(s))?.[1] ?? "count";

const browser = await chromium.launch({ executablePath: CHROME, args: ["--enable-precise-memory-info"] });
const runs = []; const notes = {};
try {
  for (let run = 0; run < RUNS; run++) {
    const flat = {};
    for (const id of ONLY) {
      const { r, notes: n } = await probePage(browser, id);
      for (const [k, v] of Object.entries(r)) flat[`web.${id}.${k}`] = v;
      notes[id] ??= []; notes[id].push(n);
      console.error(`run ${run + 1} ${id}: heap ${r.js_heap_mb.toFixed(1)} MB, nodes ${r.dom_nodes}, ui5 ${r.ui5_elements}, script ${r.script_ms.toFixed(0)} ms, rpc ${r.rpc_calls}${n.failed.length ? `, FAILED ${n.failed.length}` : ""}${n.console.length ? `, console ${n.console.length}` : ""}${n.problems.length ? `, ${n.problems.join("; ")}` : ""}`);
    }
    if (LEAK) {
      const { r, notes: n } = await probeLeak(browser);
      for (const [k, v] of Object.entries(r)) flat[`web.${k}`] = v;
      notes.leak ??= []; notes.leak.push(n);
      console.error(`run ${run + 1} leak: +${r["leak.heap_growth_mb"].toFixed(2)} MB, nodes ${r["leak.dom_nodes_c1"]}→${r["leak.dom_nodes_c10"]}, documents ${r["leak.documents_c1"]}→${r["leak.documents_c10"]}`);
    }
    runs.push(flat);
  }
} finally {
  await browser.close();
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (v) => Math.round(v * 100) / 100;
const metricsOut = {};
for (const k of Object.keys(runs[0])) {
  const xs = runs.map((r) => r[k]).filter((v) => typeof v === "number");
  if (!xs.length) continue;
  const med = median(xs);
  metricsOut[k] = { value: round(med), unit: unitOf(k), runs: xs.map(round), spread: med ? round((Math.max(...xs) - Math.min(...xs)) / Math.abs(med)) : 0 };
}
mkdirSync(dirname(resolve(OUT)), { recursive: true });
let commit = "unknown";
try { commit = execSync("git rev-parse --short HEAD", { cwd: new URL(".", import.meta.url).pathname }).toString().trim(); } catch {}
writeFileSync(OUT, JSON.stringify({ label: LABEL, commit, dist: DIST, when: new Date().toISOString(), metrics: metricsOut, notes }, null, 2));

// The table: one row per page, the main metrics as columns (median, spread% when > 15%).
const COLS = ["js_heap_mb", "dom_nodes", "light_dom_nodes", "ui5_elements", "shadow_roots", "script_ms", "task_ms", "lcp_ms", "long_tasks", "long_task_ms", "requests", "transfer_kb", "js_transfer_kb", "rpc_calls", "idle_rpc_per_min"];
const cell = (m) => (m ? `${m.value}${m.spread > 0.15 ? ` ±${Math.round(m.spread * 100)}%` : ""}` : "-");
console.log(`\n${LABEL} @ ${commit} (${RUNS} runs, medians; ±spread when > 15%)`);
console.log(["page", ...COLS].join("\t"));
for (const id of ONLY) console.log([id, ...COLS.map((c) => cell(metricsOut[`web.${id}.${c}`]))].join("\t"));
console.log("\ninteractions / leak:");
for (const [k, m] of Object.entries(metricsOut)) if (/_ms$/.test(k) && /\.(open|search|scroll|change|view|expr)/.test(k) || k.startsWith("web.leak.")) console.log(`  ${k}\t${cell(m)} ${m.unit}`);
console.log(`\nwritten ${OUT}`);
const problems = Object.entries(notes).flatMap(([id, ns]) => ns.flatMap((n) => (n.problems ?? []).map((p) => `${id}: ${p}`)));
if (problems.length) { console.error(`\nPROBLEMS:\n  ${[...new Set(problems)].join("\n  ")}`); process.exitCode = 1; }
