/**
 * Captures the site's product snapshots (spec 2026-11-11 §9) from the running dev app, by hand:
 *
 *   bun run seed:demo                       # the demo workspace, from the repo root
 *   bun run dev                             # the app on :5173, the portal on :5180
 *   CHROME=<chromium> bun --cwd apps/site snapshots [--only a,b] [--probe]
 *
 * Writes src/assets/snapshots/<name>-{light,dark}.png at 2× and snapshots.json (what each shows,
 * when, from which commit). `--probe` writes 1× light shots to .look/ and lists failed requests,
 * for working on a shot. The PNGs are committed; nothing in CI runs this.
 */
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { SHOTS, type Demo, type Shot } from "./shots.ts";

const ORIGIN = { staff: "http://localhost:5173", portal: "http://localhost:5180" } as const;
const OUT = new URL("../src/assets/snapshots/", import.meta.url).pathname;
const args = process.argv.slice(2);
const probe = args.includes("--probe");
const only = args[args.indexOf("--only") + 1]?.split(",");
const demo: Demo = await Bun.file(new URL(".demo.json", import.meta.url)).json();
if (demo.slug === "hera") throw new Error("never capture tenant hera: it is a real company's SAP");
const shots = SHOTS.filter((s) => !only || args.indexOf("--only") < 0 || only.includes(s.name));
const commit = (await Bun.$`git rev-parse --short HEAD`.text()).trim();

async function signedIn(browser: Browser, who: Shot["app"], colorScheme: "light" | "dark"): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: probe ? 1 : 2, colorScheme, locale: "en-GB" });
  const page = await ctx.newPage();
  const login = who === "staff" ? demo.staff : demo.portal;
  await page.goto(`${ORIGIN.staff}/login`);
  await page.fill("input[type=email]", login.email);
  await page.fill("input[type=password]", login.password);
  await page.click("button[type=submit]");
  await page.waitForURL(/demo-conveyors/, { timeout: 30_000 });
  await page.close();
  return ctx;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const provenance: Record<string, { app: string; path: string; capturedAt: string; commit: string }> =
  probe ? {} : await Bun.file(`${OUT}snapshots.json`).json().catch(() => ({}));
for (const scheme of probe ? (["light"] as const) : (["light", "dark"] as const)) {
  const ctxs = { staff: await signedIn(browser, "staff", scheme), portal: await signedIn(browser, "portal", scheme) };
  for (const shot of shots) {
    const page = await ctxs[shot.app].newPage();
    const failed: string[] = [];
    page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`) });
    await page.route("**/rpc/**", async (route) => {
      const proc = new URL(route.request().url()).pathname.replace(/^\/rpc\//, "");
      if (shot.fixtures && proc in shot.fixtures) return route.fulfill({ json: { json: shot.fixtures[proc] } });
      return route.continue();
    });
    await page.goto(ORIGIN[shot.app] + shot.path(demo));
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: "*, *::part(input) { caret-color: transparent !important } * { scrollbar-width: none }" });
    await shot.prepare?.(page, demo);
    await page.waitForTimeout(800);
    const file = probe ? `${new URL("../.look/", import.meta.url).pathname}shot_${shot.name}.png` : `${OUT}${shot.name}-${scheme}.png`;
    await page.screenshot({ path: file, clip: shot.clip });
    console.log(`${shot.name} ${scheme}${probe ? `  ${[...new Set(failed)].join(" · ") || "ok"}` : ""}`);
    if (!probe) provenance[shot.name] = { app: shot.app, path: shot.path(demo).replace(/[0-9a-f-]{36}/g, ":id"), capturedAt: new Date().toISOString(), commit };
    await page.close();
  }
  await ctxs.staff.close();
  await ctxs.portal.close();
}
if (!probe) await Bun.write(`${OUT}snapshots.json`, JSON.stringify(provenance, null, 2) + "\n");
await browser.close();
