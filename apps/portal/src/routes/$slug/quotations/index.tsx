import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useBoardView, ViewToggle } from "@confire/ui/list-report/ViewToggle.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { stepOptions } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { DOCUMENT_STATUS } from "@confire/ui/format/documentStatus.ts";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import type { TextFn } from "../../../features/documents/labels.ts";
import { DOC_STATUS_KEY } from "../../../features/documents/documents.ts";
import { Board } from "../../../features/quotations/Board.tsx";
import { mayDraft, quotationTitle } from "../../../features/quotations/quotation.ts";
import { useI18n } from "../../../i18n.ts";
import { meQuery, orpc } from "../../../orpc.ts";

// Quotations (quotations spec §5.7): the company's drafts first, then every SAP quotation of its CardCode newest
// first, read live, each with Confire's step where it has one; `?view=board` draws the board. Personal views only.
// Buyers and owners start a new one.

const TABLE = "portal:quotations";

export const Route = createFileRoute("/$slug/quotations/")({
  // A hovered link warms the views the list waits on; not awaited, so a click never waits for it.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, TABLE)),
  component: Quotations,
});

/** journeyOf's next moves (@confire/db/lifecycle): the home tiles open this list on them. */
const NEXT = ["finish", "answer", "review", "progress", "done", "lost"];
/** Not yet answered or closed: a draft, sent, or quoted. */
const OPEN = ["finish", "review", "answer"];
const NEWEST = [{ field: "DocEntry", direction: "desc" as const }];
const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };

/** The columns are declared: drafts and SAP's rows share them (the server's side fields carry SAP's names), and
 *  a field the supplier hides from the portal is dropped from SAP's read. */
function quotationsFeature(t: TextFn, supplier: string, steps: { value: string; label: string }[]): ListFeature {
  const status = Object.entries(DOCUMENT_STATUS ?? {}).flatMap(([value]) => (DOC_STATUS_KEY[value] ? [{ value, label: t(DOC_STATUS_KEY[value]) }] : []));
  return {
    tableId: TABLE,
    title: t("PORTAL_QUOTATIONS"),
    columns: [
      { key: "DocNum", label: t("PORTAL_QUOTATION"), width: 180, sortable: false },
      { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF") },
      { key: "DocDate", label: t("PORTAL_DATE"), type: "date", width: 120 },
      { key: "DocDueDate", label: t("PORTAL_VALID_UNTIL"), type: "date", width: 120 },
      { key: "Step", label: t("PORTAL_STATUS"), type: "enum", width: 180, groupable: true, options: steps, sortable: false },
      { key: "DocumentStatus", label: t("PORTAL_DOC_STATUS"), type: "enum", width: 120, options: status, hidden: true },
      { key: "DocTotal", label: t("PORTAL_TOTAL"), type: "number", width: 150, unitField: "DocCurrency" },
    ],
    // `mine` and `next` are no columns: the server computes them per caller (made by me) and per step (the home's
    // tiles). A filter on Step, next or mine lists the quotations Confire has a side of.
    filterFields: [
      { key: "DocNum", label: t("PORTAL_DOC_NUMBER", supplier).trim(), type: "number", exact: true },
      { key: "DocDate" }, { key: "Step" },
      { key: "mine", label: t("PORTAL_VIEW_MINE"), type: "enum", visible: false, options: [{ value: "yes", label: t("PORTAL_VIEW_MINE") }] },
      {
        key: "next", label: t("PORTAL_HOME_COL_NEXT"), type: "enum", visible: false,
        options: NEXT.map((n) => ({ value: n, label: t(`PORTAL_LIST_NEXT_${n.toUpperCase()}`, supplier) })),
      },
    ],
    systemViews: [
      { key: "all", name: t("PORTAL_VIEW_ALL"), state: { sortBy: NEWEST }, isDefault: true },
      { key: "open", name: t("PORTAL_VIEW_OPEN"), state: { sortBy: NEWEST, filterValues: { next: OPEN } } },
      { key: "mine", name: t("PORTAL_VIEW_MINE"), state: { sortBy: NEWEST, filterValues: { next: OPEN, mine: ["yes"] } } },
    ],
  };
}

function Quotations() {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const ui = useUiI18n();
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const me = useQuery(meQuery).data;
  const steps = useQuery(orpc.quotations.steps.queryOptions());
  const [query, setQuery] = useState<ListQuery | null>(null);
  const [boardProblem, setBoardProblem] = useState<Error | null>(null);
  const board = useBoardView();
  // Page 1 asks for SAP's count too; a down agent still lists the drafts (`sapUnavailable`).
  const options = orpc.quotations.rows.infiniteOptions({
    input: (cursor: string | undefined) => ({ query: query ?? NO_QUERY, ...(cursor ? { cursor } : { count: true }) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });
  const list = useListView({ ...options, enabled: !!query && !board },
    { route: "/quotations", keyOf: () => undefined, ...(mayDraft(me?.company?.role) ? { create: "/quotations/new" } : {}) });
  const sapDown = !board && !list.pending && !!qc.getQueryData(options.queryKey)?.pages[0]?.sapUnavailable;
  // A draft (or any quotation Confire has a side of) opens by its id, a SAP quotation by its DocEntry.
  const data = {
    ...list,
    onRowClick: (r: Row) => void (r.QuotationId
      ? navigate({ to: "/$slug/quotations/$id", params: { id: String(r.QuotationId) } })
      : navigate({ to: "/$slug/quotations/sap/$docEntry", params: { docEntry: String(r.DocEntry) } })),
  };
  const supplier = me?.tenant.name ?? "";

  return (
    <ListReport feature={quotationsFeature(t, supplier, stepOptions(steps.data ?? [], (k) => ui.getText(k)))} data={data} onQuery={setQuery}
      keyOf={(r) => String(r.Key)}
      cellTemplates={{
        DocNum: (r: Row) => <span>{quotationTitle(t, r)}</span>,
        Step: (r: Row) => (r.stepView ? <StepCell step={r.stepView as never} /> : null),
      }}
      viewSwitch={<ViewToggle />}
      // SAP did not answer: the drafts are listed, and the list says why the rest is missing.
      error={board ? boardProblem : sapDown ? new Error(t("PORTAL_QUOTATIONS_SAP_DOWN", supplier)) : null}
      content={board ? <Board title={t("PORTAL_QUOTATIONS")} toggle={<ViewToggle />} onProblem={setBoardProblem} /> : undefined} />
  );
}
