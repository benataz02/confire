import base from "../../../apps/app/vite.config.ts";
import { writeFileSync } from "node:fs";
// Writes per-chunk module attribution (rendered bytes) next to the build.
const stats = {
  name: "perf-stats",
  generateBundle(_o: unknown, bundle: Record<string, any>) {
    const out: any[] = [];
    for (const [file, c] of Object.entries(bundle)) {
      if (c.type !== "chunk") { out.push({ file, type: "asset", size: c.source?.length ?? 0 }); continue; }
      out.push({ file, type: "chunk", isEntry: c.isEntry, isDynamicEntry: c.isDynamicEntry, size: c.code.length, imports: c.imports, dynamicImports: c.dynamicImports,
        modules: Object.fromEntries(Object.entries(c.modules ?? {}).map(([id, m]: any) => [id, m.renderedLength])) });
    }
    writeFileSync(process.env.STATS_OUT!, JSON.stringify(out));
  },
};
export default { ...base, plugins: [...(base as any).plugins, stats] };
