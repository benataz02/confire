import { createFileRoute, notFound } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { QuotationPage } from "../../../features/quotations/QuotationPage.tsx";

// A SAP quotation by its DocEntry, however it was made (/b1/Quotations/<key> redirects here). Confire's side is
// made by the first write that needs one; opening writes nothing.
export const Route = createFileRoute("/$slug/quotations/sap/$docEntry")({
  head: ({ params }) => title(params.docEntry, t("NAV_QUOTATIONS")),
  beforeLoad: ({ params }) => {
    if (!/^[1-9]\d{0,9}$/.test(params.docEntry)) throw notFound();
  },
  component: () => {
    const { docEntry } = Route.useParams();
    return <QuotationPage key={docEntry} quotation={{ docEntry: Number(docEntry) }} />;
  },
});
