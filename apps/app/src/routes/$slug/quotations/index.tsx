import { useMemo, useState } from "react";
import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui5/webcomponents-react";
import { canRead } from "@confire/db/sap-access";
import { ListReport, ListReportSkeleton } from "@confire/ui/list-report/ListReport.tsx";
import { useBoardView, ViewToggle } from "@confire/ui/list-report/ViewToggle.tsx";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { useListView } from "@confire/ui/views/useListView.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import type { ListQuery, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { t, title } from "../../../head.ts";
import { CloseQuotations, CopyTo } from "../../../features/docs/documents.tsx";
import { useCodeNames } from "../../../features/docs/localize.ts";
import { Board } from "../../../features/docs/quotations/board/Board.tsx";
import { quotationsFeature } from "../../../features/docs/quotations/quotations.tsx";
import { quotationName } from "../../../features/docs/quotations/name.ts";

// Quotations (quotations spec §5.8): Confire's drafts first (DocumentStatus `draft`, Confire's beside SAP's), then
// every SAP quotation newest first; `?view=board` draws the board (the sides alone) in the grid's place.
// The list's views are SAP Quotations' own (`b1:Quotations`), so the seeded Open / All / Assigned to me apply.

export const Route = createFileRoute("/$slug/quotations/")({
  head: () => title(t("NAV_QUOTATIONS")),
  // Every quotation procedure needs Read on Quotations (the server's fence); this is the not-found page instead.
  beforeLoad: ({ context }) => {
    if (!canRead(context.me.sap, "Quotations")) throw notFound();
  },
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "b1:Quotations")),
  // Free-form: the list's URL filters (`?DocumentStatus=draft&mine=yes`, the home tiles') and the view switch.
  validateSearch: (s: Record<string, unknown>) => s as Record<string, unknown> & { view?: string },
  component: Quotations,
});

const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };
const isDraft = (r: Row) => r.DocEntry == null;

function Quotations() {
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
    { route: "/quotations", keyOf: () => undefined, create: "/quotations/new" });
  // SAP did not answer page 1: its drafts are listed, and the list says why the rest is missing.
  const sapError = list.pending || board ? undefined : qc.getQueryData(options.queryKey)?.pages[0]?.sapError;
  // A draft opens on its page by its id, a SAP quotation on its SAP record by its DocEntry.
  const data = {
    ...list,
    onRowClick: (r: Row) => void (isDraft(r)
      ? navigate({ to: "/$slug/quotations/drafts/$id", params: { id: String(r.QuotationId) } })
      : navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(r.DocEntry) } })),
  };
  const remove = useMutation({
    mutationFn: async (ids: string[]) => { for (const id of ids) await client.quotations.remove({ id }); },
    onSettled: () => void qc.invalidateQueries({ queryKey: orpc.quotations.key() }),
  });

  const del = async (sel: Row[], clear: () => void) => {
    const one = sel.length === 1;
    if (!await confirm({
      title: text(one ? "QUOTATION_DELETE_TITLE" : "QUOTATION_DELETE_MANY_TITLE"),
      message: one ? text("QUOTATION_DELETE_MESSAGE", quotationName(text, sel[0]!)) : text("QUOTATION_DELETE_MANY", sel.length),
      actionText: text("QUOTATION_DELETE"), destructive: true,
    })) return;
    try {
      await remove.mutateAsync(sel.map((r) => String(r.QuotationId)));
    } catch {
      return; // remove.error is on screen; the selection stays to narrow down
    }
    clear();
    toast(one ? text("QUOTATION_DELETED") : text("QUOTATION_DELETED_MANY", sel.length));
  };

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
      error={remove.error ?? (sapError ? new Error(`${text("QUOTATION_SAP_UNREAD")} (${sapError})`) : null)}
      toolbarActions={({ rows, clear }) => {
        const sel = rows as Row[];
        const posted = sel.length > 0 && !sel.some(isDraft);
        const drafts = sel.length > 0 && sel.every(isDraft);
        const docEntry = sel.length === 1 && posted ? Number(sel[0]!.DocEntry) : NaN;
        return (
          <>
            {meta.data.printable ? <PrintActions key={docEntry} entity="Quotations" docEntry={docEntry} /> : null}
            <CopyTo entity="Quotations" flows={meta.data.flows} rows={sel} disabled={!posted} />
            {meta.data.writable && posted ? <CloseQuotations rows={sel} onClosed={clear} /> : null}
            <Button icon="delete" design="Transparent" disabled={!drafts || remove.isPending}
              tooltip={sel.length && !drafts ? text("QUOTATION_DELETE_ONLY_DRAFTS") : undefined}
              onClick={() => void del(sel, clear)}>
              {text("QUOTATION_DELETE")}
            </Button>
          </>
        );
      }}
    />
  );
}
