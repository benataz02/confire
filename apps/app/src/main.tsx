import "@confire/ui/global.css";
import "@ui5/webcomponents-react/dist/Assets.js";
import "@ui5/webcomponents-ai/dist/Assets.js"; // the AI components' own theme parameters and texts
import "@ui5/webcomponents-icons/dist/AllIcons.js"; // registers the SAP-icons-v5 glyph loader (horizon); Assets.js only loads icon i18n. ponytail: AllIcons pulls the whole set — switch to per-icon imports if bundle size bites
import "./i18n.ts"; // registers the texts and restores the chosen language; main awaits them below
import { Modals, ThemeProvider } from "@ui5/webcomponents-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ORPCError } from "@orpc/client";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, matchMutation, useQuery } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { connectionErrorBox } from "@confire/ui/confirm.ts";
import { routeTree } from "./routeTree.gen.ts";
import { RouteError, RouteNotFound } from "@confire/ui/Boundaries.tsx";
import { UiSourceProvider, type UiSource } from "@confire/ui/source.tsx";
import { applyStoredTheme } from "@confire/ui/appearance.ts";
import { textsLoaded } from "@confire/ui/i18n.ts";
import { client, meQuery, orpc, useCurrency } from "./orpc.ts";

const queryClient = new QueryClient({
  // SAP or Confire out of reach is one error box for the whole page; any other failure is the page's.
  queryCache: new QueryCache({ onError: (err) => void connectionErrorBox(err) }),
  // B1 list rows stay 30 s (setQueryDefaults below); a record created or saved here refreshes them at once.
  mutationCache: new MutationCache({
    onSuccess: (_d, _v, _c, m) => {
      if ([orpc.entities.create, orpc.entities.update].some((p) => matchMutation({ mutationKey: p.mutationKey() }, m)))
        void queryClient.invalidateQueries({ queryKey: orpc.entities.rows.key() });
    },
  }),
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ORPCError && err.code === "UNAUTHORIZED") && n < 3,
    },
  },
});

// What a return to the tab refetches (TanStack refetches every stale active query on focus), per query;
// each line says how stale it may get. The rest keep staleTime 0. (perf plan Phase 5, approved 2026-12-01)
queryClient.setQueryDefaults(orpc.configs.progress.key(), { staleTime: 60_000 }); // an SAP document walk: ≤60 s, as deals already
queryClient.setQueryDefaults(orpc.timeline.documents.key(), { staleTime: 60_000 }); // live SAP documents: ≤60 s
// The configurator's and the builder's whole views: until the page is opened again (writes check updated_at).
queryClient.setQueryDefaults(orpc.configs.get.key(), { refetchOnWindowFocus: false });
queryClient.setQueryDefaults(orpc.models.get.key(), { refetchOnWindowFocus: false });
// Every write to these updates or invalidates the cache itself.
queryClient.setQueryDefaults(orpc.views.getState.key(), { staleTime: Infinity });
queryClient.setQueryDefaults(orpc.billing.profile.key(), { staleTime: Infinity });
queryClient.setQueryDefaults(orpc.assistant.status.key(), { staleTime: 5 * 60_000 }); // another admin's switch: ≤5 min
// B1 list rows: back from a record re-read every scrolled page through the agent. An edit made in SAP
// itself shows within 30 s; ours invalidate them (the mutationCache above).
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
await Promise.all([textsLoaded(), applyStoredTheme()]);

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
