import { createFileRoute } from "@tanstack/react-router";
import { sectionSearch } from "@confire/ui/object-page/sectionParam.ts";
import { QuotationPage } from "../../features/quotations/QuotationPage.tsx";
import { orpc } from "../../orpc.ts";

// One of the company's requests.
export const Route = createFileRoute("/$slug/Requests/$id")({
  // Warms the query the page reads (same key): a request is Postgres only, so a hover costs no SAP call.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.requests.get.queryOptions({ input: { id: params.id } })),
  validateSearch: sectionSearch,
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return <QuotationPage key={id} quotation={{ requestId: id }} />;
}
