import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, statSync } from "node:fs";
// Bundle numbers of a build made with bundle.config.ts: `bun scripts/perf/web/bundle.ts <dist> <stats.json> [--max-entry-kb N]`.
const [dist, statsFile] = process.argv.slice(2).filter((x) => !x.startsWith("--") && !/^\d+(\.\d+)?$/.test(x)) as [string, string];
const maxAt = process.argv.indexOf("--max-entry-kb");
const maxEntry = maxAt < 0 ? Infinity : Number(process.argv[maxAt + 1]);
const html = readFileSync(`${dist}/index.html`, "utf8");
const loaded = [...html.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]!);
const gz = (f: string) => gzipSync(readFileSync(`${dist}/${f}`)).length / 1024;
const sum = (fs: string[]) => fs.reduce((a, f) => a + gz(f), 0);
const all = readdirSync(`${dist}/assets`).map((f) => `assets/${f}`);
const js = all.filter((f) => f.endsWith(".js")), css = all.filter((f) => f.endsWith(".css"));
const fonts = all.filter((f) => /\.(woff2?|ttf)$/.test(f));
console.log("index.html loads:", loaded.length, "files");
const entryKb = sum(loaded.filter((f) => f.endsWith(".js")));
if (entryKb > maxEntry) { console.error(`entry_js_gz_kb ${entryKb.toFixed(1)} > budget ${maxEntry}`); process.exitCode = 1; }
console.log("entry_js_gz_kb", entryKb.toFixed(1), " raw_kb", (loaded.filter(f=>f.endsWith(".js")).reduce((a,f)=>a+statSync(`${dist}/${f}`).size,0)/1024).toFixed(0));
console.log("entry_css_gz_kb", sum(loaded.filter((f) => f.endsWith(".css"))).toFixed(1));
console.log("total_js_gz_kb", sum(js).toFixed(1), "files", js.length, " total_css_gz_kb", sum(css).toFixed(1), " fonts_kb", (fonts.reduce((a,f)=>a+statSync(`${dist}/${f}`).size,0)/1024).toFixed(0), fonts.length);
const stats = JSON.parse(readFileSync(statsFile, "utf8"));
// package attribution, entry-static vs all
const byFile = new Map(stats.map((c: any) => [c.file, c]));
const entry = stats.find((c: any) => c.isEntry);
const staticSet = new Set<string>(); const walk = (f: string) => { if (staticSet.has(f)) return; staticSet.add(f); (byFile.get(f) as any)?.imports?.forEach(walk); }; walk(entry.file);
const pkgOf = (id: string) => { const m = id.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)\/(.*)/); if (!m) return id.includes("/packages/") ? "@confire/" + id.split("/packages/")[1]!.split("/")[0] : id.includes("/apps/app/") ? "apps/app" : id.slice(0, 40); return m[1]!; };
const agg = (filter: (c: any) => boolean) => { const t = new Map<string, number>(); for (const c of stats) if (c.type === "chunk" && filter(c)) for (const [id, n] of Object.entries(c.modules)) t.set(pkgOf(id), (t.get(pkgOf(id)) ?? 0) + (n as number)); return [...t].sort((a, b) => b[1] - a[1]); };
console.log("\nentry static graph chunks:", staticSet.size); 
console.log("ENTRY by package (raw KB):"); for (const [p, n] of agg((c) => staticSet.has(c.file)).slice(0, 18)) console.log("  ", (n / 1024).toFixed(0).padStart(6), p);
console.log("ALL by package (raw KB):"); for (const [p, n] of agg(() => true).slice(0, 18)) console.log("  ", (n / 1024).toFixed(0).padStart(6), p);
// biggest modules in entry
const mods: [string, number][] = []; for (const c of stats) if (c.type==="chunk" && staticSet.has(c.file)) for (const [id, n] of Object.entries(c.modules)) mods.push([id, n as number]);
console.log("TOP entry modules:"); for (const [id, n] of mods.sort((a,b)=>b[1]-a[1]).slice(0, 25)) console.log("  ", (n/1024).toFixed(0).padStart(5), id.replace(/.*node_modules\//, "").replace(/.*\/confire\/(\.worktrees\/perf\/)?/, ""));
