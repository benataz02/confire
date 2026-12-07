import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { QuotationPage } from "../../../features/docs/quotations/QuotationPage.tsx";

// A draft quotation by Confire's id, on a path of its own: routes match case-insensitively, so a draft at
// /quotations/<id> would catch a posted quotation's /Quotations/<DocEntry>, the SAP record page.
export const Route = createFileRoute("/$slug/quotations/drafts/$id")({
  head: () => title(t("NAV_QUOTATIONS")),
  component: () => {
    const { id } = Route.useParams();
    return <QuotationPage key={id} id={id} />;
  },
});
