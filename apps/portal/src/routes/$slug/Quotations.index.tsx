import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { DOCUMENT_STATUS } from "@confire/ui/format/documentStatus.ts";
import { requestStepView } from "@confire/db/lifecycle";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import type { TextFn } from "../../features/documents/labels.ts";
import { DOC_STATUS_KEY } from "../../features/documents/documents.ts";
import { quotationTitle } from "../../features/quotations/quotation.ts";
import { useI18n } from "../../i18n.ts";
import { meQuery, orpc } from "../../orpc.ts";

// Quotations (no-quotation-table spec §4.4): every SAP quotation of the company's CardCode newest first, read live.
// One posted from the company's request shows where that request stands (`status`) and opens it. Personal views only.
// A quotation is asked for with a request (`/Requests`).

const TABLE = "portal:quotations";

export const Route = createFileRoute("/$slug/Quotations/")({
  // A hovered link warms the views the list waits on; not awaited, so a click never waits for it.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, TABLE)),
  component: Quotations,
});

const NEWEST = [{ field: "DocEntry", direction: "desc" as const }];
const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };

/** The columns are declared: a field the supplier hides from the portal is dropped from SAP's read. */
function quotationsFeature(t: TextFn, supplier: string): ListFeature {
  const status = Object.entries(DOCUMENT_STATUS ?? {}).flatMap(([value]) => (DOC_STATUS_KEY[value] ? [{ value, label: t(DOC_STATUS_KEY[value]) }] : []));
  return {
    tableId: TABLE,
    title: t("PORTAL_QUOTATIONS"),
    columns: [
      { key: "DocNum", label: t("PORTAL_QUOTATION"), width: 180, sortable: false },
      { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF") },
      { key: "DocDate", label: t("PORTAL_DATE"), type: "date", width: 120 },
      { key: "DocDueDate", label: t("PORTAL_VALID_UNTIL"), type: "date", width: 120 },
      // The company's request's, joined by the server: no SAP field, so neither sorted nor filtered.
      { key: "status", label: t("PORTAL_STATUS"), width: 180, sortable: false },
      { key: "DocumentStatus", label: t("PORTAL_DOC_STATUS"), type: "enum", width: 120, options: status, hidden: true },
      { key: "DocTotal", label: t("PORTAL_TOTAL"), type: "number", width: 150, unitField: "DocCurrency" },
    ],
    filterFields: [
      { key: "DocNum", label: t("PORTAL_DOC_NUMBER", supplier).trim(), type: "number", exact: true },
      { key: "DocDate" },
    ],
    systemViews: [{ key: "all", name: t("PORTAL_VIEW_ALL"), state: { sortBy: NEWEST }, isDefault: true }],
  };
}

function Quotations() {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const me = useQuery(meQuery).data;
  const [query, setQuery] = useState<ListQuery | null>(null);
  // Page 1 asks for SAP's count too.
  const options = orpc.quotations.rows.infiniteOptions({
    input: (cursor: string | undefined) => ({ query: query ?? NO_QUERY, ...(cursor ? { cursor } : { count: true }) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });
  const data = useListView({ ...options, enabled: !!query }, { route: "/Quotations", keyOf: (r) => r.DocEntry });

  return (
    <ListReport feature={quotationsFeature(t, me?.tenant.name ?? "")} data={data} onQuery={setQuery}
      keyOf={(r) => String(r.Key)}
      cellTemplates={{
        DocNum: (r: Row) => <span>{quotationTitle(t, r)}</span>,
        status: (r: Row) => (r.status ? <StepCell step={requestStepView(String(r.status))} /> : null),
      }} />
  );
}
