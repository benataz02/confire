// Moves files with `git mv` and rewrites every path that points at them, so a reorganisation is one
// mechanical commit (repo-tidy plan, Task 1).
//   bun scripts/move.ts <mapping.tsv>...
// Each line is `old<TAB>new`, repo-relative; a trailing `/` moves every tracked file under a folder.
// Rewritten: relative specifiers with an extension (imports, import(), new URL, package.json targets),
// `@confire/ui/<path>` specifiers, and exact repo-relative paths in any tracked text file (docs, yml,
// Dockerfile, comments). Printed, for a human: globs, template strings and import.meta paths it can't resolve.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

const CODE = /\.(tsx?|mts|m?js|astro|css)$/;
const MANIFEST = /(^|\/)(package|tsconfig[\w.-]*)\.json$/;
const TEXT = /\.(md|ya?ml|json|toml|sh|txt|html|properties)$|(^|\/)(Dockerfile|Caddyfile|\.dockerignore)[^/]*$/;
// Never rewritten: the mappings themselves, historical plans, the lockfile, and this script and its
// test (their paths are fixtures).
const FROZEN = /\.tsv$|^docs\/superpowers\/plans\/|(^|\/)bun\.lock$|^scripts\/move(\.test)?\.ts$/;
const SPEC = /(["'`])((?:\.\.?\/|@confire\/ui\/)[^"'`\n$*]*?\.[a-z0-9]+)(\?[\w&=-]+)?\1/g;
const GLOB = /(["'`])(\.\.?\/[^"'`\n]*\*[^"'`\n]*)\1/g;
const UI = "packages/ui/src/";

export function move(root: string, mapping: string): { moved: number; rewritten: number; warnings: string[] } {
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: root });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.toString();
  };
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  const isTracked = new Set(tracked);

  // old → new for every file. An explicit file line beats a folder line.
  const map = new Map<string, string>();
  const folders: [string, string][] = [];
  for (const line of mapping.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const [from, to] = line.split("\t").map((s) => s?.trim());
    if (!from || !to) throw new Error(`bad mapping line: ${line}`);
    if (from.endsWith("/")) folders.push([from, to.endsWith("/") ? to : to + "/"]);
    else if (!isTracked.has(from)) throw new Error(`not a tracked file: ${from}`);
    else map.set(from, to);
  }
  for (const [from, to] of folders) {
    const files = tracked.filter((f) => f.startsWith(from));
    if (files.length === 0) throw new Error(`no tracked files under ${from}`);
    for (const f of files) if (!map.has(f)) map.set(f, to + f.slice(from.length));
  }
  const targets = new Set<string>();
  for (const [from, to] of map) {
    if (targets.has(to)) throw new Error(`two files move to ${to}`);
    targets.add(to);
    if (from !== to && isTracked.has(to) && !map.has(to)) throw new Error(`${to} exists (moving ${from})`);
  }

  const warnings: string[] = [];
  const movedDirs = [...map.keys()].map((f) => posix.dirname(f));
  const relative = (fromFile: string, target: string) => {
    const r = posix.relative(posix.dirname(fromFile), target);
    return r.startsWith(".") ? r : "./" + r;
  };
  const rewriteSpecs = (file: string, text: string) => {
    const next = map.get(file) ?? file;
    return text.replace(SPEC, (all, q: string, spec: string, query = "") => {
      if (spec.startsWith("@confire/ui/")) {
        const to = map.get(UI + spec.slice("@confire/ui/".length));
        if (!to) return all;
        if (!to.startsWith(UI)) { warnings.push(`${file}: ${spec} leaves ${UI}`); return all; }
        return q + "@confire/ui/" + to.slice(UI.length) + query + q;
      }
      const target = posix.normalize(posix.join(posix.dirname(file), spec));
      const to = map.get(target);
      if (!to && next === file) return all;
      if (!to && !existsSync(join(root, target))) { warnings.push(`${file}: ${spec} resolves to nothing`); return all; }
      return q + relative(next, to ?? target) + query + q;
    });
  };
  const oldPaths = [...map.keys()].sort((a, b) => b.length - a.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const PATHS = new RegExp(`(?<![\\w./-])(${oldPaths.join("|")})(?![\\w-]|\\.\\w)`, "g");

  const contents = new Map<string, string>();
  for (const file of tracked) {
    const code = CODE.test(file) || MANIFEST.test(file);
    if ((!code && !TEXT.test(file)) || FROZEN.test(file)) continue;
    const before = readFileSync(join(root, file), "utf8");
    let text = code ? rewriteSpecs(file, before) : before;
    if (oldPaths.length) text = text.replace(PATHS, (p) => map.get(p)!);
    if (text !== before) contents.set(file, text);
    if (!CODE.test(file)) continue;
    for (const [, , glob] of before.matchAll(GLOB)) {
      const base = posix.normalize(posix.join(posix.dirname(file), glob!.slice(0, glob!.indexOf("*"))));
      if (map.has(file) || movedDirs.some((d) => (d + "/").startsWith(base.endsWith("/") ? base : base + "/") || d === base))
        warnings.push(`${file}: glob ${glob}`);
    }
    if (map.has(file))
      before.split("\n").forEach((line, i) => {
        if (/import\.meta\.(dir|url|dirname|path)\b|__dirname|`\.\.?\//.test(line)) warnings.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }

  for (const [from, to] of map) {
    if (from === to) continue;
    mkdirSync(posix.dirname(join(root, to)), { recursive: true });
    git("mv", from, to);
  }
  for (const [file, text] of contents) writeFileSync(join(root, map.get(file) ?? file), text);
  return { moved: [...map].filter(([a, b]) => a !== b).length, rewritten: contents.size, warnings };
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 0) throw new Error("usage: bun scripts/move.ts <mapping.tsv>...");
  const root = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const r = move(root, files.map((f) => readFileSync(f, "utf8")).join("\n"));
  console.log(`moved ${r.moved} files, rewrote ${r.rewritten}`);
  if (r.warnings.length) console.log(`check by hand:\n  ${r.warnings.join("\n  ")}`);
}
