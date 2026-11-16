import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { preloadFonts } from "../../packages/ui/src/preloadFonts.ts";

// The platform admin panel's SPA (spec 2026-11-16-admin-panel-design.md §5.1), the portal's config on its
// own port: http://localhost:5190, the admin origin with no DOMAIN set (tenant.ts, @confire/ui/host.ts).
// The proxy keeps it same-origin with the staff process's admin listener (:3002), and the sign-in
// host's host-only `localhost` cookie reaches it (cookies ignore ports).
export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), preloadFonts()],
  resolve: {
    // One React / QueryClient context / UI5 registry with @confire/ui (see apps/app/vite.config.ts).
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/react-router", "@ui5/webcomponents-react", "@ui5/webcomponents", "@ui5/webcomponents-base"],
  },
  server: {
    port: 5190,
    strictPort: true,
    proxy: {
      "/rpc": "http://localhost:3002",
      "/api": "http://localhost:3002",
      "/files": "http://localhost:3002",
    },
  },
});
