import { useState } from "react";
import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useBoardView, ViewToggle } from "@confire/ui/list-report/ViewToggle.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { configSearch } from "@confire/ui/configurator/lines.ts";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import { REQUEST_STATUSES } from "@confire/db/lifecycle";
import type { TextFn } from "../../features/documents/labels.ts";
import { mayDraft } from "../../features/quotations/quotation.ts";
import { QuotationPage } from "../../features/quotations/QuotationPage.tsx";
import { Board } from "../../features/quotations/Board.tsx";
import { useI18n } from "../../i18n.ts";
import { meQuery, orpc } from "../../orpc.ts";

// Requests (spec 2026-12-08-requests-design.md, no-quotation-table spec §4.5): the company's requests for a
// quotation, newest first, through their whole lifecycle — its drafts, those it sent, quoted, ordered, invoiced;
// `?view=board` draws them a column per status. Personal views only. `#create` (a buyer's or owner's) is a new
// request's form, as the staff app's create forms are (QuotationPage): nothing is stored until its Save, which opens
// the request.

const TABLE = "portal:requests";

export const Route = createFileRoute("/$slug/Requests/")({
  // `#create`'s `?form`, `?config`: the new request's form kept while the configurator is open over it.
  validateSearch: configSearch,
  // A hovered link warms the views the list waits on; not awaited, so a click never waits for it.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, TABLE)),
  component: RequestsPage,
});

const NEWEST = [{ field: "updatedAt", direction: "desc" as const }];

function requestsFeature(t: TextFn, statuses: { value: string; label: string }[]): ListFeature {
  return {
    tableId: TABLE,
    title: t("PORTAL_REQUESTS"),
    columns: [
      { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF") },
      { key: "DocDate", label: t("PORTAL_DATE"), type: "date", width: 120 },
      { key: "Status", label: t("PORTAL_STATUS"), type: "enum", width: 160, groupable: true, options: statuses },
      { key: "updatedAt", label: t("PORTAL_UPDATED"), type: "date", width: 130 },
    ],
    // `mine` is no column: the server computes it per caller (made by me).
    filterFields: [
      { key: "DocDate" }, { key: "Status" },
      { key: "mine", label: t("PORTAL_VIEW_MINE"), type: "enum", visible: false, options: [{ value: "yes", label: t("PORTAL_VIEW_MINE") }] },
    ],
    systemViews: [
      { key: "all", name: t("PORTAL_VIEW_ALL"), state: { sortBy: NEWEST }, isDefault: true },
      { key: "mine", name: t("PORTAL_VIEW_MINE"), state: { sortBy: NEWEST, filterValues: { mine: ["yes"] } } },
    ],
  };
}

function RequestsPage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const role = useQuery(meQuery).data?.company?.role;
  // A viewer starts none: its `#create` is the list.
  const { form, config } = Route.useSearch();
  return hash === "create" && mayDraft(role) ? <QuotationPage quotation={{ new: true }} form={form} config={config} /> : <Requests />;
}

function Requests() {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const ui = useUiI18n();
  const me = useQuery(meQuery).data;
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
    { route: "/Requests", keyOf: (r) => r.Key, ...(mayDraft(me?.company?.role) ? { create: true as const } : {}) },
  );
  // ponytail: the board's first 500 only (ListPageZ's cap); page it if a company keeps more under one filter.
  const cards = useQuery({ ...orpc.requests.rows.queryOptions({ input: { query: query!, top: 500 } }), enabled: !!query && board });
  const statuses = REQUEST_STATUSES.map((value) => ({ value, label: stepLabel({ key: value }, (k) => ui.getText(k)) }));
  return (
    <ListReport feature={requestsFeature(t, statuses)} data={data} onQuery={setQuery} keyOf={(r) => String(r.Key)}
      cellTemplates={{
        Status: (r: Row) => <StepCell step={r.stepView as never} />,
      }}
      viewSwitch={<ViewToggle />}
      error={board ? cards.error : null}
      content={board ? <Board title={t("PORTAL_REQUESTS")} toggle={<ViewToggle />} rows={cards.data?.rows ?? []} fetching={cards.isFetching} /> : undefined} />
  );
}
