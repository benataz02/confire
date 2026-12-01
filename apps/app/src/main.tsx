import "@confire/ui/global.css";
import "@ui5/webcomponents-react/dist/Assets.js";
import "@ui5/webcomponents-ai/dist/Assets.js"; // the AI components' own theme parameters and texts
// AllIcons registers the SAP-icons glyph loader; Assets.js only loads icon i18n. Any icon not imported on its own
// makes it fetch the whole set (~107 KB gz, the largest request of a first load), so the shell's and home's
// icons are imported one by one (shellIcons.ts) and AllIcons stays the fallback: a missing one is late, never blank.
import "@ui5/webcomponents-icons/dist/AllIcons.js";
import "./shellIcons.ts";
import "./i18n.ts"; // registers the texts and restores the chosen language; main awaits them below
import { Modals, ThemeProvider } from "@ui5/webcomponents-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ORPCError } from "@orpc/client";
import { QueryCache, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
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
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ORPCError && err.code === "UNAUTHORIZED") && n < 3,
    },
  },
});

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
