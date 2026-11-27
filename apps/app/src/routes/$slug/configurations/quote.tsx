import { createFileRoute, redirect } from "@tanstack/react-router";
import { canWrite } from "@confire/db/sap-access";
import { t, title } from "../../../head.ts";
import { QuoteCreatePage } from "../../../components/configurator/QuoteCreatePage.tsx";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The quotation of one configuration (its page's Create quote) or of several of one customer (the
// Configurations list's Copy to → Quotation): `?ids=<id>,<id>`. Not nested under /configurations/$id, so the
// quotation gets the whole page rather than a section of the configurator's ObjectPage.
export const Route = createFileRoute("/$slug/configurations/quote")({
  validateSearch: (s: Record<string, unknown>): { ids: string[] } => ({
    ids: (Array.isArray(s.ids) ? s.ids.map(String) : String(s.ids ?? "").split(",")).filter((id) => UUID.test(id)),
  }),
  // Posting a quotation needs Write on Quotations; the server refuses it too.
  beforeLoad: ({ context, params }) => {
    if (!canWrite(context.me.sap, "Quotations")) throw redirect({ to: "/$slug/configurations", params });
  },
  head: () => title(t("NAV_CONFIGS")),
  component: () => {
    const { ids } = Route.useSearch();
    return <QuoteCreatePage key={ids.join(",")} configIds={ids} />;
  },
});
