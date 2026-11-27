import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "../../../i18n.ts";
import { orpc, useCurrency } from "../../../orpc.ts";
import { viewsQuery } from "@confire/ui/views.ts";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/useListView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import { listColumns } from "../../../components/board/listColumns.tsx";
import { Board } from "../../../components/board/Board.tsx";
import { useBoardView, ViewToggle } from "../../../components/board/ViewToggle.tsx";

type TextFn = (key: string, ...args: Array<string | number>) => string;

/** The step columns are listColumns' (`steps`), shared with the configurations list. */
function requestsFeature(t: TextFn, steps: ReturnType<typeof listColumns>): ListFeature {
  return {
    tableId: "requests",
    title: t("NAV_REQUESTS"),
    columns: [
      { key: "name", label: t("ADMIN_COL_REQUEST") },
      { key: "cardName", label: t("ADMIN_COL_CUSTOMER"), groupable: true },
      { key: "cardCode", label: t("ADMIN_COL_BP"), width: 150, hidden: true, linkConfig: { route: "/b1/BusinessPartners" } },
      { key: "modelName", label: t("ADMIN_COL_MODEL"), groupable: true, hidden: true },
      ...steps.columns,
      { key: "assignee", label: t("ADMIN_COL_ASSIGNEE"), groupable: true },
      // The server computes it per caller: the seeded "Assigned to me" view filters on it.
      { key: "mine", label: t("ADMIN_COL_MINE"), type: "enum", options: [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }], hidden: true },
      // Someone holds it: the home's "new requests" are the ones nobody does.
      { key: "held", label: t("LIST_COL_HELD"), type: "enum", options: [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }], hidden: true },
      { key: "updatedAt", label: t("ADMIN_LAST_CHANGED"), type: "date", width: 150 },
    ],
    // All / Open / Assigned to me are the workspace's seeded shared views (server ui-views.ts).
    filterFields: [{ key: "cardName" }, ...steps.filterFields, { key: "assignee" }],
  };
}

// Portal → Requests (spec §10): the clients' requests from their first submit on — a client's draft
// is private. Any member. A row opens the request's page; its configuration page carries the moves.

export const Route = createFileRoute("/$slug/requests/")({
  head: () => title(t("NAV_REQUESTS")),
  // A hovered link (a home tile, a row's link) warms the views the list waits on, never awaited.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "requests")),
  validateSearch: (s: Record<string, unknown>) => s as { view?: string },
  component: Requests,
});

function Requests() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...args: Array<string | number>) => i18n.getText(key, ...args);
  const pipelines = useQuery(orpc.pipelines.list.queryOptions());
  const currency = useCurrency();
  const steps = useMemo(() => listColumns(t, (k) => ui.getText(k), pipelines.data ?? [], "portal", currency), [i18n, ui, pipelines.data, currency]);
  const feature = useMemo(() => requestsFeature(t, steps), [i18n, steps]);
  const cells = useMemo(() => ({ step: (row: Row) => <StepCell step={row.stepView as never} />, ...steps.cells }), [steps]);
  const [query, setQuery] = useState<ListQuery | null>(null);
  const board = useBoardView();
  const data = useListView(
    {
      ...orpc.requests.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query && !board,
    },
    { route: "/configurations", keyOf: (r) => r.id },
  );
  return <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)} cellTemplates={cells}
    viewSwitch={<ViewToggle />}
    content={board ? <Board source="requests" title={feature.title} query={query} toggle={<ViewToggle />} /> : undefined} />;
}
