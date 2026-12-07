import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { ConfigProcessPage } from "../../../features/configurator/ConfigProcessPage.tsx";

// A configured block of a quotation: its configurator page, beside the quotation's (the trailing `_`), not in it.
export const Route = createFileRoute("/$slug/quotations/$id_/configurations/$cid")({
  head: () => title(t("NAV_QUOTATIONS")),
  component: () => {
    const { id, cid } = Route.useParams();
    return <ConfigProcessPage key={cid} id={cid} quotationId={id} />;
  },
});
