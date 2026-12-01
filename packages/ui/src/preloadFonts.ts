// A Vite plugin for the SPAs' builds: preload the 72 faces every page draws (Regular, Bold, Semibold,
// SemiboldDuplex — Horizon's buttons — and Black), from the very URLs UI5's own @font-face rules use
// in this bundle. UI5 inserts those rules only once its JS has run, and 72 has no font-display, so
// the text stayed invisible for a beat after the frame appeared. applyStoredTheme waits for them
// before the first render; this starts the downloads while the HTML is still parsing. Read off the
// emitted chunks rather than written down: the CDN URL carries a theming version that moves with UI5.
// ponytail: build only — dev serves no bundle to read; there the first render just waits longer.

type Chunk = { type: string; code?: string };

export const preloadFonts = () => ({
  name: "confire-preload-72",
  transformIndexHtml: {
    order: "post" as const,
    handler(_html: string, ctx: { bundle?: Record<string, Chunk> }) {
      const code = Object.values(ctx.bundle ?? {}).map((c) => (c.type === "chunk" ? c.code : "")).join("\n");
      const urls = new Set(code.match(/https:\/\/[^"'`)\s]+\/fonts\/72-(?:Regular|Bold|Semibold|SemiboldDuplex|Black)\.woff2/g));
      return [...urls].map((href) => ({
        tag: "link",
        attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: "", href },
        injectTo: "head" as const,
      }));
    },
  },
});
