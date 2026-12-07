import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { ConfigProcessPage } from "../../features/configurator/ConfigProcessPage.tsx";

// A configuration's page (configure-lines spec §5.7). `?form=<key>`: it was opened from a new quotation's create
// form, kept in session storage under that key, which the breadcrumb goes back to.
export const Route = createFileRoute("/$slug/configurations/$cid")({
  head: () => title(t("NAV_QUOTATIONS")),
  validateSearch: (s: Record<string, unknown>): { form?: string } => (typeof s.form === "string" && s.form ? { form: s.form } : {}),
  component: () => {
    const { cid } = Route.useParams();
    const { form } = Route.useSearch();
    return <ConfigProcessPage key={cid} id={cid} form={form} />;
  },
});
