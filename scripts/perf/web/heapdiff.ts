// What grew between two heap snapshots (probe.mjs --heap-snapshots): node counts by constructor,
// detached DOM first. `bun scripts/perf/web/heapdiff.ts .perf/heap-c2.heapsnapshot .perf/heap-c10.heapsnapshot`
type Snap = { snapshot: { meta: { node_fields: string[]; node_types: [string[]] } }; nodes: number[]; strings: string[] };

function counts(file: string): Map<string, { n: number; size: number }> {
  const s = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as Snap;
  const f = s.snapshot.meta.node_fields;
  const width = f.length, iType = f.indexOf("type"), iName = f.indexOf("name"), iSize = f.indexOf("self_size");
  const types = s.snapshot.meta.node_types[0];
  const out = new Map<string, { n: number; size: number }>();
  for (let i = 0; i < s.nodes.length; i += width) {
    const type = types[s.nodes[i + iType]!]!;
    if (type === "hidden" || type === "number" || type === "string" || type === "concatenated string" || type === "sliced string") continue;
    const key = `${type}:${s.strings[s.nodes[i + iName]!]}`.slice(0, 120);
    const c = out.get(key) ?? { n: 0, size: 0 };
    c.n++; c.size += s.nodes[i + iSize]!;
    out.set(key, c);
  }
  return out;
}

const [a, b] = process.argv.slice(2);
const A = counts(a!), B = counts(b!);
const rows = [...B].map(([k, v]) => ({ k, dn: v.n - (A.get(k)?.n ?? 0), dsize: v.size - (A.get(k)?.size ?? 0) }))
  .filter((r) => r.dn > 0).sort((x, y) => y.dsize - x.dsize);
const detached = rows.filter((r) => r.k.includes("Detached"));
console.log("detached, by growth:");
for (const r of detached.slice(0, 25)) console.log(`  +${r.dn}\t+${(r.dsize / 1024).toFixed(1)} KB\t${r.k}`);
console.log("all, by retained-size growth (self size):");
for (const r of rows.slice(0, 40)) console.log(`  +${r.dn}\t+${(r.dsize / 1024).toFixed(1)} KB\t${r.k}`);
