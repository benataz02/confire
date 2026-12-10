import { createFileRoute, notFound } from "@tanstack/react-router";
import { sectionSearch } from "@confire/ui/object-page/sectionParam.ts";
import { QuotationPage } from "../../features/quotations/QuotationPage.tsx";

// A SAP quotation of the company by its DocEntry, whoever made it: its own read proves it is the company's.
export const Route = createFileRoute("/$slug/Quotations/$docEntry")({
  beforeLoad: ({ params }) => {
    if (!/^[1-9]\d*$/.test(params.docEntry)) throw notFound();
  },
  validateSearch: sectionSearch,
  component: Page,
});

function Page() {
  const { docEntry } = Route.useParams();
  return <QuotationPage key={docEntry} quotation={{ docEntry: Number(docEntry) }} />;
}
