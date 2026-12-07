import { createFileRoute } from "@tanstack/react-router";
import { QuotationPage } from "../../../features/quotations/QuotationPage.tsx";
import { orpc } from "../../../orpc.ts";

// A quotation by its Confire id: a draft, or a posted one Confire has a side of (a bell row's link).
export const Route = createFileRoute("/$slug/quotations/$id")({
  // Warms the query the page reads (same key): a draft is Postgres only, so a hover costs no SAP call.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.quotations.get.queryOptions({ input: { id: params.id } })),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return <QuotationPage key={id} quotation={{ id }} />;
}
