import { useMemo, useState } from "react";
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

// Quotations' list, `/Quotations` like every SAP set's (quotations spec §5.8): every SAP quotation newest first, with
// Confire's step; `?view=board` draws the board (the sides alone) in the grid's place. Its views are SAP Quotations'
// own (`b1:Quotations`), so the seeded Open / All / Assigned to me apply. A row opens as any SAP record
// (`/Quotations/<DocEntry>`). A portal customer's request is not here: `/Requests`.

const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };

export function QuotationsList() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  const meta = useFieldConstraints("Quotations");
  const constraints = useCodeNames(feature, meta.data);
  const [query, setQuery] = useState<ListQuery | null>(null);
  const board = useBoardView();
  // Page 1 also asks for SAP's count.
  const options = orpc.quotations.rows.infiniteOptions({
    input: (cursor: string | undefined) => ({ query: query ?? NO_QUERY, ...(cursor ? { cursor } : { count: true }) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });
  const data = useListView({ ...options, enabled: !!query && !!meta.data && !board },
    { route: "/Quotations", keyOf: (r) => r.DocEntry, create: true });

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
      toolbarActions={({ rows, clear }) => {
        const sel = rows as Row[];
        const posted = sel.length > 0;
        const docEntry = sel.length === 1 ? Number(sel[0]!.DocEntry) : NaN;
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
