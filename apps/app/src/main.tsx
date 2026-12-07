import "@confire/ui/regional-boot.ts"; // first: UI5 reads its configuration once, at the first config access (i18n.ts does at import)
import "@confire/ui/global.css";
import "@ui5/webcomponents-react/dist/Assets.js";
import "@ui5/webcomponents-ai/dist/Assets.js"; // the AI components' own theme parameters and texts
import "@ui5/webcomponents-icons/dist/AllIcons.js"; // registers the SAP-icons-v5 glyph loader (horizon); Assets.js only loads icon i18n. ponytail: AllIcons pulls the whole set — switch to per-icon imports if bundle size bites
import "./i18n.ts"; // registers the texts and restores the chosen language; main awaits them below
import { Modals, ThemeProvider } from "@ui5/webcomponents-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MutationCache, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { createQueryClient } from "@confire/ui/client.ts";
import { routeTree } from "./routeTree.gen.ts";
import { RouteError, RouteNotFound } from "@confire/ui/shell/Boundaries.tsx";
import { UiSourceProvider, type UiSource } from "@confire/ui/source.tsx";
import { applyStoredTheme } from "@confire/ui/appearance.ts";
import { textsLoaded } from "@confire/ui/i18n.ts";
import { formatLocale } from "@confire/ui/format/format.ts";
import { polyfillBasque } from "@confire/ui/format/intl-basque.ts";
import { client, meQuery, orpc, useCurrency } from "./orpc.ts";
import { afterSapWrite } from "./freshness.ts";

// An SAP write made here refreshes what it changed at once; the staleTime defaults below are for SAP's own.
const queryClient = createQueryClient(new MutationCache({ onSuccess: (_d, _v, _c, m) => afterSapWrite(queryClient, orpc, m as never) }));

// What a return to the tab refetches (TanStack refetches every stale active query on focus), per query;
// each line says how stale it may get. The rest keep staleTime 0. (perf plan Phase 5, approved 2026-12-01)
queryClient.setQueryDefaults(orpc.quotations.progress.key(), { staleTime: 60_000 }); // an SAP document walk: ≤60 s, as deals already
queryClient.setQueryDefaults(orpc.quotations.timeline.documents.key(), { staleTime: 60_000 }); // live SAP documents: ≤60 s
queryClient.setQueryDefaults(orpc.quotations.get.key(), { staleTime: 30_000 }); // a posted quotation is a live SAP read: ≤30 s
// The configurator's and the builder's whole views: until the page is opened again (writes check updated_at).
queryClient.setQueryDefaults(orpc.configs.get.key(), { refetchOnWindowFocus: false });
queryClient.setQueryDefaults(orpc.models.get.key(), { refetchOnWindowFocus: false });
// Every write to these updates or invalidates the cache itself.
queryClient.setQueryDefaults(orpc.views.getState.key(), { staleTime: Infinity });
queryClient.setQueryDefaults(orpc.billing.profile.key(), { staleTime: Infinity });
queryClient.setQueryDefaults(orpc.assistant.status.key(), { staleTime: 5 * 60_000 }); // another admin's switch: ≤5 min
// B1 list rows: back from a record re-read every scrolled page through the agent. An edit made in SAP
// itself shows within 30 s; ours refresh them (afterSapWrite, the mutationCache above).
queryClient.setQueryDefaults(orpc.entities.rows.key(), { staleTime: 30_000 });

const router = createRouter({
  routeTree,
  context: {
    queryClient,
  },
  // A hovered link fetches its route's code ahead of the click. The data is TanStack Query's: with
  // a staleTime of 0 the router never serves its own copy over the cache's. A preload runs beforeLoad,
  // so a guard's side effect waits for the click (`guardRedirect`).
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  // Router-wide floor; a route can still set its own errorComponent/notFoundComponent.
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: RouteNotFound,
});

// What the List Report / Object Page / value-help shells in @confire/ui read and write: this app's
// own router, so their query keys are the ones the rest of the app seeds and invalidates.
const uiSource: UiSource = { client, orpc, useRole: () => useQuery(meQuery).data?.role, useCurrency, homeTiles: true };

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// Awaited here, not in i18n.ts: a top-level await there let UI5 components in the shared chunks ask for
// their texts and CLDR before this chunk had registered the Assets.js loaders (English fallback, en.json
// from UI5's CDN). The first render still has its texts and theme.
await Promise.all([textsLoaded(), applyStoredTheme(), polyfillBasque(formatLocale())]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      {/* Host for the imperative Modals.showToast / showMessageBox helpers (confirm.ts, toast.ts). */}
      <Modals />
      <QueryClientProvider client={queryClient}>
        <UiSourceProvider value={uiSource}>
          <RouterProvider router={router} />
        </UiSourceProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
