import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import { REQUEST_STATUSES } from "@confire/db/lifecycle";
import type { TextFn } from "../../features/documents/labels.ts";
import { mayDraft, requestTitle } from "../../features/quotations/quotation.ts";
import { useI18n } from "../../i18n.ts";
import { meQuery, orpc } from "../../orpc.ts";

// Requests (spec 2026-12-08-requests-design.md): the company's requests for a quotation, newest first — its private
// ones, those it sent, those declined. Personal views only. `#create` (a buyer's or owner's) starts a new private one
// and opens it.

const TABLE = "portal:requests";

export const Route = createFileRoute("/$slug/Requests/")({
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
      { key: "Title", label: t("PORTAL_QUOTATION"), width: 200, sortable: false },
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
  return hash === "create" ? <NewRequest /> : <Requests />;
}

function Requests() {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const ui = useUiI18n();
  const me = useQuery(meQuery).data;
  const [query, setQuery] = useState<ListQuery | null>(null);
  const data = useListView(
    {
      ...orpc.requests.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query,
    },
    { route: "/Requests", keyOf: (r) => r.Key, ...(mayDraft(me?.company?.role) ? { create: true as const } : {}) },
  );
  const statuses = REQUEST_STATUSES.map((value) => ({ value, label: stepLabel({ key: value }, (k) => ui.getText(k)) }));
  return (
    <ListReport feature={requestsFeature(t, statuses)} data={data} onQuery={setQuery} keyOf={(r) => String(r.Key)}
      cellTemplates={{
        Title: (r: Row) => <span>{requestTitle(t, r)}</span>,
        Status: (r: Row) => <StepCell step={r.stepView as never} />,
      }} />
  );
}

/** A private request at once (its header is the server's: the company, today, the company's sales employee), then
 *  its page, replacing this URL so Back does not make another. A viewer starts none. */
function NewRequest() {
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const me = useQuery(meQuery).data;
  const create = useMutation(orpc.requests.create.mutationOptions({
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: orpc.requests.key() });
      void navigate({ to: "/$slug/Requests/$id", params: { id: r.id }, replace: true });
    },
  }));
  // Once per visit: StrictMode runs the effect twice on one instance, which keeps the ref.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !me) return;
    started.current = true;
    if (mayDraft(me.company?.role)) create.mutate(undefined);
    else void navigate({ to: "/$slug/Requests", replace: true });
  }, [create, me, navigate]);
  return create.error ? <PageError error={create.error} /> : <ObjectPageSkeleton />;
}
