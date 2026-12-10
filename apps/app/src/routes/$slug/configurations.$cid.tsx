import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { ConfigProcessPage } from "../../features/configurator/ConfigProcessPage.tsx";

// A configuration's page on its own (configure-lines spec §5.7): an assistant's link. Configure on a quotation form
// draws the same page over the form instead (Configure.tsx).
export const Route = createFileRoute("/$slug/configurations/$cid")({
  head: () => title(t("NAV_QUOTATIONS")),
  component: () => {
    const { cid } = Route.useParams();
    return <ConfigProcessPage key={cid} id={cid} />;
  },
});
