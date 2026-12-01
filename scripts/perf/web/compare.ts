// Compares two probe results (probe.mjs --out): `bun scripts/perf/web/compare.ts <base.json> <cand.json> [--only <prefix>]`.
// Lower is better for every metric. Exits 1 when a det or mem metric got worse.
type M = { value: number; runs?: number[]; spread?: number };
export type Verdict = "better" | "worse" | "same" | "noise" | "unreliable";

const kindOf = (id: string) =>
  id.startsWith("web.leak.") || id.endsWith("_mb") ? "mem" : id.endsWith("_ms") || /\.long_tasks$/.test(id) ? "timing" : "det";

export function verdict(id: string, base: M, cand: M): Verdict {
  if (cand.value === base.value) return "same";
  const kind = kindOf(id);
  if (kind === "det" || base.value === 0) {
    const runs = base.runs?.length ? base.runs : [base.value];
    if (cand.value >= Math.min(...runs) && cand.value <= Math.max(...runs)) return "noise";
    return cand.value < base.value ? "better" : "worse";
  }
  const spread = base.spread ?? 0;
  if (spread > 0.15) return "unreliable";
  const d = (cand.value - base.value) / base.value;
  const threshold = Math.max(0.05, 2 * spread);
  return d < -threshold ? "better" : d > threshold ? "worse" : "noise";
}

if (import.meta.main) {
  const [a, b] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
  const i = process.argv.indexOf("--only");
  const only = i < 0 ? "" : process.argv[i + 1]!;
  const A = (await Bun.file(a!).json()).metrics as Record<string, M>;
  const B = (await Bun.file(b!).json()).metrics as Record<string, M>;
  let bad = 0;
  const rows: string[] = [];
  for (const id of Object.keys(B).sort()) {
    if (!id.startsWith(only) || !A[id]) continue;
    const v = verdict(id, A[id], B[id]!);
    if (v === "same") continue;
    if (v === "worse" && kindOf(id) !== "timing") bad++;
    const pct = A[id].value ? `${(((B[id]!.value - A[id].value) / A[id].value) * 100).toFixed(1)}%` : "-";
    rows.push([id, A[id].value, B[id]!.value, pct, v].join("\t"));
  }
  console.log(["metric", "base", "cand", "Δ%", "verdict"].join("\t"));
  console.log(rows.join("\n"));
  if (bad) { console.error(`\n${bad} det/mem metric(s) worse`); process.exitCode = 1; }
}
