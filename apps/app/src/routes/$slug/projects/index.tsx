import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { orpc } from "../../../orpc.ts";
import { viewsQuery } from "@confire/ui/views.ts";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/useListView.ts";
import type { ListFeature, ListQuery } from "@confire/ui/types.ts";
import { useI18n } from "../../../i18n.ts";

// Projects (pipelines spec §5.1, §5.6): folders of configurations — a name, maybe a customer. No step of
// their own: the configurations in one carry theirs.

export const Route = createFileRoute("/$slug/projects/")({
  head: () => title(t("NAV_PROJECTS")),
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "projects")),
  component: Projects,
});

function Projects() {
  const i18n = useI18n();
  const tx = (key: string) => i18n.getText(key);
  const [query, setQuery] = useState<ListQuery | null>(null);
  const data = useListView(
    {
      ...orpc.projects.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query,
    },
    { route: "/projects", keyOf: (r) => r.id, create: "/projects/new" },
  );
  const feature = useMemo<ListFeature>(() => ({
    tableId: "projects",
    title: tx("NAV_PROJECTS"),
    columns: [
      { key: "name", label: tx("PROJECT_NAME"), type: "string" },
      { key: "cardName", label: tx("PROJECT_CUSTOMER"), type: "string", groupable: true },
      { key: "cardCode", label: tx("CONFIG_COL_CARD_CODE"), type: "string", hidden: true, linkConfig: { route: "/b1/BusinessPartners" } },
      { key: "count", label: tx("PROJECT_COUNT"), type: "number", integer: true },
      { key: "updatedAt", label: tx("CONFIG_COL_UPDATED"), type: "date" },
      { key: "mine", label: tx("CONFIG_COL_MINE"), type: "enum", hidden: true,
        options: [{ value: "yes", label: tx("ADMIN_YES") }, { value: "no", label: tx("ADMIN_NO") }] },
    ],
    filterFields: [{ key: "name" }, { key: "cardName" }],
    systemViews: [
      // `default` takes Standard's place: All is the Standard view here.
      { key: "default", name: tx("PROJECT_VIEW_ALL"), state: null, isDefault: true },
      { key: "mine", name: tx("PROJECT_VIEW_MINE"), state: { filterValues: { mine: ["yes"] } } },
    ],
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the bundle's strings change with the language
  }), [i18n]);
  return <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)} />;
}
