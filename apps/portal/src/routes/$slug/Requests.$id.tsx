import { createFileRoute } from "@tanstack/react-router";
import { sectionSearch } from "@confire/ui/object-page/sectionParam.ts";
import { configSearch } from "@confire/ui/configurator/lines.ts";
import { QuotationPage } from "../../features/quotations/QuotationPage.tsx";
import { orpc } from "../../orpc.ts";

// One of the company's requests. `?form`, `?config`: its form kept while the configurator is open over it.
export const Route = createFileRoute("/$slug/Requests/$id")({
  // Warms the query the page reads (same key): a request is Postgres only, so a hover costs no SAP call.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.requests.get.queryOptions({ input: { id: params.id } })),
  validateSearch: (s: Record<string, unknown>) => ({ ...sectionSearch(s), ...configSearch(s) }),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  const { form, config } = Route.useSearch();
  return <QuotationPage key={id} quotation={{ requestId: id }} form={form} config={config} />;
}
