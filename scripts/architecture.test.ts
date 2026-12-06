import { expect, test } from "bun:test";
import { posix } from "node:path";

// The module boundaries of the feature-first layout (repo-tidy plan, Task 9), on runtime imports only:
// a type-only import is erased before it runs, so it never drags a module into a process or makes a
// cycle. Server folders are features; orpc/ and the root files are the composition roots.
const ROOT = posix.join(import.meta.dir, "..");
const SERVER = "apps/server/src/";
const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
const files = (await Bun.$`git ls-files -- apps packages scripts`.cwd(ROOT).text())
  .split("\n").filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));

/** Each file's runtime imports: repo paths for relative, @confire/ui and @confire/server ones, else the bare name. */
const imports = new Map<string, string[]>();
for (const f of files) {
  const code = await Bun.file(posix.join(ROOT, f)).text();
  imports.set(f, transpilers[f.endsWith(".tsx") ? "tsx" : "ts"].scanImports(code).map(({ path }) => {
    const p = path.replace(/\?.*$/, "");
    if (p.startsWith(".")) return posix.normalize(posix.join(posix.dirname(f), p));
    if (p.startsWith("@confire/ui/")) return "packages/ui/src/" + p.slice("@confire/ui/".length);
    if (p === "@confire/server" || p.startsWith("@confire/server/")) return "apps/server/" + p.slice("@confire/server".length);
    return p;
  }));
}
const edges = (pick: (from: string, to: string) => boolean) =>
  [...imports].flatMap(([from, tos]) => tos.filter((to) => pick(from, to)).map((to) => `${from} -> ${to}`));

const isTest = (f: string) => f.endsWith(".test.ts");
const folderOf = (f: string) => { const rest = f.slice(SERVER.length); return rest.includes("/") ? rest.split("/")[0]! : ""; };
const serverCode = (f: string) => f.startsWith(SERVER) && !isTest(f);
const isRouter = (f: string) => /(^|\/)([\w-]+-)?router\.ts$/.test(f);

test("packages never import an app", () => {
  expect(edges((from, to) => from.startsWith("packages/") && to.startsWith("apps/"))).toEqual([]);
});

test("nothing imports a route file: routes are URLs, not modules", () => {
  const route = (f: string) => /^apps\/\w+\/src\/routes\//.test(f);
  expect(edges((from, to) => route(to) && !route(from))).toEqual([]);
});

test("platform/ imports no feature but auth.ts' org-creation hook", () => {
  expect(edges((from, to) => serverCode(from) && folderOf(from) === "platform" && to.startsWith(SERVER) && folderOf(to) !== "platform").sort())
    .toEqual([
      `${SERVER}platform/auth.ts -> ${SERVER}views/ui-views.ts`,
      `${SERVER}platform/auth.ts -> ${SERVER}crm/pipelines.ts`,
    ].sort());
});

test("no feature imports another feature's router; the assistant's tools are the procedures, by design", () => {
  const composer = (f: string) => ["", "orpc", "assistant"].includes(folderOf(f));
  expect(edges((from, to) => serverCode(from) && !composer(from) && isRouter(to) && to.startsWith(SERVER) && folderOf(to) !== folderOf(from))).toEqual([]);
});

test("no runtime import cycle spans two server folders", () => {
  const nodes = files.filter(serverCode);
  const next = (f: string) => (imports.get(f) ?? []).filter((t) => imports.has(t) && serverCode(t));
  // Tarjan: every strongly connected component bigger than one file is a cycle.
  let n = 0; const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], on = new Set<string>();
  const crossing: string[][] = [];
  const visit = (v: string) => {
    index.set(v, n); low.set(v, n++); stack.push(v); on.add(v);
    for (const w of next(v)) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const c: string[] = []; let w: string;
    do { w = stack.pop()!; on.delete(w); c.push(w); } while (w !== v);
    if (new Set(c.map(folderOf)).size > 1) crossing.push(c.sort());
  };
  for (const v of nodes) if (!index.has(v)) visit(v);
  expect(crossing).toEqual([]);
});


// Folder pairs that import each other today (repo-tidy final review): the list may only shrink. A new
// pair fails; a pair that goes away fails too, until its line is deleted. The composition roots (root
// files, orpc/router.ts) and the portal process's entry (portal/index.ts, portal/orpc/) are units of
// their own, not their folder.
const TWO_WAY = [
  "access <-> entities",
  "access <-> orpc",
  "assistant <-> entities",
  "assistant <-> reports",
  "billing <-> sap",
  "configurator <-> masterdata",
  // Only while configurator/requests-router.ts (deleted with the quotations router, quotations plan Task 9)
  // serves the timeline from quotations/timeline.ts.
  "configurator <-> quotations",
  "configurator <-> sap",
  "crm <-> platform",
  "documents <-> entities",
  "documents <-> notifications",
  "entities <-> sap",
  "files <-> portal-api",
  "masterdata <-> models",
  "platform <-> views",
  "portal <-> sap",
];

test("server folders import each other only where they already did (a ratchet)", () => {
  const unit = (f: string) => {
    const rest = f.slice(SERVER.length);
    if (!rest.includes("/") || rest === "orpc/router.ts") return "(root)";
    if (rest === "portal/index.ts" || rest.startsWith("portal/orpc/")) return "portal-api";
    return rest.split("/")[0]!;
  };
  const way = new Set(edges((from, to) => serverCode(from) && serverCode(to) && imports.has(to))
    .map((e) => e.split(" -> ").map(unit)).filter(([a, b]) => a !== b).map(([a, b]) => `${a} > ${b}`));
  const pairs = [...way].map((w) => w.split(" > ")).filter(([a, b]) => a! < b! && way.has(`${b} > ${a}`)).map(([a, b]) => `${a} <-> ${b}`);
  expect(pairs.sort()).toEqual(TWO_WAY);
});

test("formatting lives in packages/ui/src/format/", async () => {
  // User settings spec §5: one module draws every date, time and number, in the user's locale.
  const FORMATS = /\.toLocale(Date|Time)?String\(|new Intl\.(NumberFormat|DateTimeFormat|RelativeTimeFormat)\b/;
  const scoped = files.filter((f) => /^(apps\/(app|portal)|packages\/ui)\/src\//.test(f)
    && !f.startsWith("packages/ui/src/format/") && !/\.test\.tsx?$/.test(f));
  const offenders: string[] = [];
  for (const f of scoped) if (FORMATS.test(await Bun.file(posix.join(ROOT, f)).text())) offenders.push(f);
  expect(offenders).toEqual([]);
});

test("an app's own bundle never looks up a @confire/ui text", async () => {
  // UI_ keys live in the @confire/ui bundle (useUiI18n); read through the app's useI18n they render as the bare key.
  const UI_KEY_VIA_APP = /\b(i18n\.getText|t)\("UI_/;
  const scoped = files.filter((f) => /^apps\/(app|portal)\/src\//.test(f) && !/\.test\.tsx?$/.test(f));
  const offenders: string[] = [];
  for (const f of scoped) if (UI_KEY_VIA_APP.test(await Bun.file(posix.join(ROOT, f)).text())) offenders.push(f);
  expect(offenders).toEqual([]);
});
