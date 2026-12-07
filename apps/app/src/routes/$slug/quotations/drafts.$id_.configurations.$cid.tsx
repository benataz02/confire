import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { ConfigProcessPage } from "../../../features/configurator/ConfigProcessPage.tsx";

// A configured block of a quotation: its configurator page, beside the quotation's (the trailing `_`), not in it.
// The page reads its quotation off the block (`$id` only shapes the URL).
export const Route = createFileRoute("/$slug/quotations/drafts/$id_/configurations/$cid")({
  head: () => title(t("NAV_QUOTATIONS")),
  component: () => {
    const { cid } = Route.useParams();
    return <ConfigProcessPage key={cid} id={cid} />;
  },
});
