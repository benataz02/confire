import { useMemo } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { canRead } from "@confire/db/sap-access";
import { sectionSearch } from "@confire/ui/object-page/sectionParam.ts";
import { useI18n } from "../../i18n.ts";
import { localizedB1Feature } from "../../features/docs/localize.ts";
import { QuotationCreate } from "../../features/docs/quotations/QuotationCreate.tsx";
import { t, title } from "../../head.ts";

// A customer's request (spec 2026-12-08-requests-design.md): SAP's create form for Quotations filled from it, whose
// Save posts it (`?form`: the form kept while the configurator is open; `?config`: the configuration open over it).
export const Route = createFileRoute("/$slug/Requests/$id")({
  head: () => title(t("NAV_REQUESTS")),
  beforeLoad: ({ context }) => {
    if (!canRead(context.me.sap, "Quotations")) throw notFound();
  },
  // `?section`: the open tab (useSectionParam).
  validateSearch: (s: Record<string, unknown>): { form?: string; config?: string; section?: string } => ({
    ...sectionSearch(s),
    ...(typeof s.form === "string" ? { form: s.form } : {}),
    ...(typeof s.config === "string" ? { config: s.config } : {}),
  }),
  component: RequestPage,
});

function RequestPage() {
  const { id } = Route.useParams();
  const { form, config } = Route.useSearch();
  const i18n = useI18n();
  const feature = useMemo(() => localizedB1Feature("Quotations", (key, ...args) => i18n.getText(key, ...args))!, [i18n]);
  return <QuotationCreate key={id} feature={feature} search={{ request: id, form, config }} />;
}
