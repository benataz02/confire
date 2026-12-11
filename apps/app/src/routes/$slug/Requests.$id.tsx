import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { canRead } from "@confire/db/sap-access";
import { configSearch } from "@confire/ui/configurator/lines.ts";
import { sectionSearch } from "@confire/ui/object-page/sectionParam.ts";
import { useI18n } from "../../i18n.ts";
import { localizedB1Feature } from "../../features/docs/localize.ts";
import { QuotationCreate } from "../../features/docs/quotations/QuotationCreate.tsx";
import { RequestRecord } from "../../features/requests/RequestRecord.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { orpc } from "../../orpc.ts";
import { t, title } from "../../head.ts";

// A customer's request (spec 2026-12-08-requests-design.md): sent (or declined), SAP's create form for Quotations
// filled from it, whose Save posts it (`?form`: the form kept while the configurator is open; `?config`: the
// configuration open over it); posted, where the customer's order stands (RequestRecord, spec
// 2026-12-11-no-quotation-table-design.md §4.5).
export const Route = createFileRoute("/$slug/Requests/$id")({
  head: () => title(t("NAV_REQUESTS")),
  beforeLoad: ({ context }) => {
    if (!canRead(context.me.sap, "Quotations")) throw notFound();
  },
  // `?section`: the open tab (useSectionParam).
  validateSearch: (s: Record<string, unknown>) => ({ ...sectionSearch(s), ...configSearch(s) }),
  component: RequestPage,
});

function RequestPage() {
  const { id } = Route.useParams();
  const { form, config } = Route.useSearch();
  const i18n = useI18n();
  const feature = useMemo(() => localizedB1Feature("Quotations", (key, ...args) => i18n.getText(key, ...args))!, [i18n]);
  const view = useQuery(orpc.requests.get.queryOptions({ input: { id } }));
  if (view.error) return <PageError error={view.error} />;
  if (!view.data) return <ObjectPageSkeleton />;
  if (view.data.status !== "submitted" && view.data.status !== "declined") return <RequestRecord key={id} id={id} />;
  return <QuotationCreate key={id} feature={feature} search={{ request: id, form, config }} />;
}
