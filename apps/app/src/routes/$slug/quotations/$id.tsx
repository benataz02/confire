import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { QuotationPage } from "../../../features/quotations/QuotationPage.tsx";

// A quotation by Confire's id: a draft, or a posted one with a side (the page reads SAP's then).
export const Route = createFileRoute("/$slug/quotations/$id")({
  head: () => title(t("NAV_QUOTATIONS")),
  component: () => {
    const { id } = Route.useParams();
    return <QuotationPage key={id} quotation={{ id }} />;
  },
});
