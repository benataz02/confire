import "@confire/ui/regional-boot.ts"; // first: UI5 reads its configuration once, at the first config access (i18n.ts does at import)
import "@confire/ui/global.css";
import "@ui5/webcomponents-react/dist/Assets.js";
import "@ui5/webcomponents-icons/dist/AllIcons.js"; // ponytail: the whole icon set, as in apps/app — per-icon imports if bundle size bites
import "./i18n.ts"; // registers the texts, restores the chosen language and loads both before anything renders
import { Modals, ThemeProvider } from "@ui5/webcomponents-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { RouteError, RouteNotFound } from "@confire/ui/shell/Boundaries.tsx";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { UiSourceProvider, type UiSource } from "@confire/ui/source.tsx";
import { applyStoredTheme } from "@confire/ui/appearance.ts";
import { createQueryClient } from "@confire/ui/client.ts";
import { formatLocale } from "@confire/ui/format/format.ts";
import { polyfillBasque } from "@confire/ui/format/intl-basque.ts";
import { routeTree } from "./routeTree.gen.ts";
import { client, meQuery, orpc } from "./orpc.ts";

const queryClient = createQueryClient();

const router = createRouter({
  routeTree,
  context: { queryClient },
  // As the staff app's: code ahead of the click, data the Query cache's, guards' side effects on click.
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: RouteNotFound,
});

// What the @confire/ui shells read and write, over the portal's own procedures (spec P1's seam): the
// configurator's value help pages `blocks.queryPage` (fenced to the client's models), views are
// the portal's — personal only — and the B1 entity reads are `docs.*` (§13.1), the company's own
// documents cut to the tenant's field list. The shapes mirror entities.*, so ListReport, ObjectPage
// and useDetailView run unchanged; nothing on the portal writes to SAP.
const readOnly = () => { throw new Error("Documents are read-only on the portal"); };
// A quotation prints through Quotations (its CardCode checked there): PrintActions and the timeline's previews
// call one `print` for every document.
const print = (i: { entity: string; docEntry: number }) => (i.entity === "Quotations"
  ? client.quotations.print({ docEntry: i.docEntry })
  : client.docs.print(i as Parameters<typeof client.docs.print>[0]));
const docsClient = {
  metadata: client.docs.metadata, one: client.docs.one, rows: client.docs.rows, print,
  create: readOnly, update: readOnly, neighbor: readOnly,
};
// The client side is called directly (PrintActions, record navigation); the orpc side builds query
// options and keys. Cast: docs.one takes a number key where entities.one takes any Key.
const docs = createTanstackQueryUtils({ entities: docsClient } as never) as unknown as { entities: UiSource["orpc"]["entities"] };

const uiSource: UiSource = {
  client: { entities: docsClient as unknown as UiSource["client"]["entities"], configs: { queryPage: client.blocks.queryPage } },
  orpc: { entities: docs.entities, views: orpc.views },
  useRole: () => useQuery(meQuery).data?.company?.role,
  useCurrency: () => useQuery(meQuery).data?.currency ?? undefined,
};

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

await Promise.all([applyStoredTheme(), polyfillBasque(formatLocale())]); // after i18n.ts: the language is restored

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
