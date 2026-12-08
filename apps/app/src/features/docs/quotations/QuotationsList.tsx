import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ListReport, ListReportSkeleton } from "@confire/ui/list-report/ListReport.tsx";
import { useBoardView, ViewToggle } from "@confire/ui/list-report/ViewToggle.tsx";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { useListView } from "@confire/ui/views/useListView.ts";
import type { ListQuery, Row } from "@confire/ui/types.ts";
import { orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { CloseQuotations, CopyTo } from "../documents.tsx";
import { useCodeNames } from "../localize.ts";
import { Board } from "./board/Board.tsx";
import { quotationsFeature } from "./quotations.tsx";
import { draftLink } from "./open.ts";

// Quotations' list, `/Quotations` like every SAP set's (quotations spec §5.8): portal customers' drafts first
// (DocumentStatus `draft`, Confire's beside SAP's), then every SAP quotation newest first; `?view=board` draws the
// board (the sides alone) in the grid's place. Its views are SAP Quotations' own (`b1:Quotations`), so the seeded
// Open / All / Assigned to me apply. A row opens as any SAP record (`/Quotations/<DocEntry>`), a draft in the
// create form filled from it.

const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };
const isDraft = (r: Row) => r.DocEntry == null;

export function QuotationsList() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  const meta = useFieldConstraints("Quotations");
  const named = useCodeNames(feature, meta.data);
  // `draft` is Confire's DocumentStatus, beside the members SAP's metadata lists (quotations/router.ts).
  const constraints = useMemo(() => {
    const status = named?.fields.DocumentStatus;
    if (!named || !status?.Options) return named;
    const Options = [{ value: "draft", label: ui.getText("UI_STEP_DRAFT") }, ...status.Options];
    return { ...named, fields: { ...named.fields, DocumentStatus: { ...status, Options } } };
  }, [named, ui]);
  const [query, setQuery] = useState<ListQuery | null>(null);
  const board = useBoardView();
  // Page 1 also asks for SAP's count; a down agent still lists the drafts (`sapError`).
  const options = orpc.quotations.rows.infiniteOptions({
    input: (cursor: string | undefined) => ({ query: query ?? NO_QUERY, ...(cursor ? { cursor } : { count: true }) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });
  const list = useListView({ ...options, enabled: !!query && !!meta.data && !board },
    { route: "/Quotations", keyOf: (r) => r.DocEntry, create: true });
  // SAP did not answer page 1: its drafts are listed, and the list says why the rest is missing.
  const sapError = list.pending || board ? undefined : qc.getQueryData(options.queryKey)?.pages[0]?.sapError;
  const data = { ...list, onRowClick: (r: Row) => (isDraft(r) ? void navigate(draftLink(String(r.QuotationId))) : list.onRowClick!(r)) };

  if (meta.error) return <PageError error={meta.error} />;
  if (meta.isPending || !constraints) return <ListReportSkeleton />;

  return (
    <ListReport
      feature={feature.list}
      constraints={constraints.fields}
      data={data}
      onQuery={setQuery}
      keyOf={(r) => String(r.Key)}
      viewSwitch={<ViewToggle />}
      content={board ? <Board title={feature.list.title} query={query} toggle={<ViewToggle />} /> : undefined}
      error={sapError ? new Error(`${text("QUOTATION_SAP_UNREAD")} (${sapError})`) : null}
      toolbarActions={({ rows, clear }) => {
        const sel = rows as Row[];
        const posted = sel.length > 0 && !sel.some(isDraft);
        const docEntry = sel.length === 1 && posted ? Number(sel[0]!.DocEntry) : NaN;
        return (
          <>
            {meta.data.printable ? <PrintActions key={docEntry} entity="Quotations" docEntry={docEntry} /> : null}
            <CopyTo entity="Quotations" flows={meta.data.flows} rows={sel} disabled={!posted} />
            {meta.data.writable && posted ? <CloseQuotations rows={sel} onClosed={clear} /> : null}
          </>
        );
      }}
    />
  );
}
