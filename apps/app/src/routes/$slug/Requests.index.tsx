import { createFileRoute, notFound } from "@tanstack/react-router";
import { canRead } from "@confire/db/sap-access";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { orpc } from "../../orpc.ts";
import { RequestsList } from "../../features/requests/requests.tsx";
import { t, title } from "../../head.ts";

// The customers' requests (spec 2026-12-08-requests-design.md), behind Read on SAP's Quotations as the server's.
export const Route = createFileRoute("/$slug/Requests/")({
  head: () => title(t("NAV_REQUESTS")),
  beforeLoad: ({ context }) => {
    if (!canRead(context.me.sap, "Quotations")) throw notFound();
  },
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "requests")),
  component: RequestsList,
});
