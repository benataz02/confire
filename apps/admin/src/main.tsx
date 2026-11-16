import "@confire/ui/global.css";
import "@ui5/webcomponents-react/dist/Assets.js";
import "@ui5/webcomponents-icons/dist/AllIcons.js"; // ponytail: the whole icon set, as in apps/app
import "./i18n.ts"; // English texts in before anything renders
import { MessageStrip, Modals, ThemeProvider } from "@ui5/webcomponents-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { applyStoredTheme } from "@confire/ui/appearance.ts";
import { UiSourceProvider, type UiSource } from "@confire/ui/source.tsx";
import { routeTree } from "./routeTree.gen.ts";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ORPCError && err.code === "UNAUTHORIZED") && n < 3,
    },
  },
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  // Not @confire/ui's Boundaries: those link home to the apps' `/$slug`, which the panel has none of.
  defaultErrorComponent: ({ error }) => <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{error instanceof Error ? error.message : String(error)}</MessageStrip>,
  defaultNotFoundComponent: () => <MessageStrip design="Information" hideCloseButton style={{ margin: "1rem" }}>Not found.</MessageStrip>,
});

// @confire/ui's Grid asks the source for the user's role (useCanOpen, for its record links). The panel
// has no tenant: no role, no currency, and its grids link to no record, so nothing else is reached.
// ponytail: client/orpc left empty; a shell that reads entities here would need the panel's own source.
const uiSource = { useRole: () => undefined, useCurrency: () => undefined } as unknown as UiSource;

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

await applyStoredTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <Modals />
      <QueryClientProvider client={queryClient}>
        <UiSourceProvider value={uiSource}>
          <RouterProvider router={router} />
        </UiSourceProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
