import { useCallback, useMemo, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Menu, MenuItem, type ButtonDomRef } from "@ui5/webcomponents-react";
import { meQuery, orpc, useCurrency, useSapAccess } from "../../../orpc.ts";
import { canWrite } from "@confire/db/sap-access";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { listColumns } from "../../../features/configurator/board/listColumns.tsx";
import { Board } from "../../../features/configurator/board/Board.tsx";
import { useBoardView, ViewToggle } from "../../../features/configurator/board/ViewToggle.tsx";
import { EntityLink } from "@confire/ui/shell/EntityLink.tsx";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../../i18n.ts";
import { copyToQuoteBlock } from "../../../features/configurator/copyToQuote.ts";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";

export const Route = createFileRoute("/$slug/configurations/")({
  head: () => title(t("NAV_CONFIGS")),
  // A hovered link (a home tile, a row's link) warms the views the list waits on, never awaited.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "configs")),
  // `?view=board` draws the board in the grid's place; the list's filters are the rest of the URL (ListReport's).
  validateSearch: (s: Record<string, unknown>) => s as { view?: string },
  component: Configs,
});

const CELLS = {
  step: (row: Row) => <StepCell step={row.stepView as never} />,
  // The last document opens on its own entity's page (an order, a delivery…), so the route is the row's.
  docNum: (row: Row) => row.docNum == null ? null : (
    <EntityLink route={`/b1/${String(row.docEntity)}`} target={String(row.docEntry)}>{String(row.docNum)}</EntityLink>
  ),
};

/** Copy to ▾ → Quotation: the configuration is the step before the quotation, as the quotation is
 *  before the order (features/b1/documents.tsx' CopyTo). Several rows, one customer's, are one
 *  quotation; it posts nothing — the quote page does. */
function CopyToQuotation({ rows }: { rows: Row[] }) {
  const i18n = useI18n();
  const navigate = useNavigate({ from: "/$slug" });
  const opener = useRef<ButtonDomRef>(null);
  const [open, setOpen] = useState(false);
  const block = copyToQuoteBlock(rows);
  return (
    <>
      <Button ref={opener} icon="copy" endIcon="slim-arrow-down" design="Transparent" disabled={!!block}
        tooltip={block ? i18n.getText(block) : undefined}
        accessibilityAttributes={{ hasPopup: "menu", expanded: open }}
        onClick={() => setOpen(true)}>
        {i18n.getText("CONFIG_COPY_TO")}
      </Button>
      {open ? (
        <Menu open opener={opener.current} onClose={() => setOpen(false)}
          onItemClick={() => void navigate({ to: "/$slug/configurations/quote", search: { ids: rows.map((r) => String(r.id)) } })}>
          <MenuItem text={i18n.getText("CONFIG_COPY_TARGET_QUOTATION")} />
        </Menu>
      ) : null}
    </>
  );
}

function Configs() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const sap = useSapAccess();
  const me = useQuery(meQuery);
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const models = useQuery(orpc.configs.models.queryOptions());
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: orpc.configs.rows.key() });
  };

  const [query, setQuery] = useState<ListQuery | null>(null);
  const board = useBoardView();
  const data = useListView(
    {
      ...orpc.configs.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query && !board,
    },
    { route: "/configurations", keyOf: (r) => r.id, create: "/configurations/new" },
  );

  const remove = useMutation(orpc.configs.remove.mutationOptions({ onSuccess: invalidate }));
  // Slower than the other two duplicates: the server recalculates the copy against live SAP before
  // it answers, which is why the button carries a pending label rather than just a disabled state.
  const duplicate = useMutation(
    orpc.configs.duplicate.mutationOptions({
      onSuccess: (r) => {
        invalidate();
        toast(t("CONFIG_TOAST_DUPLICATED"));
        void navigate({ to: "/$slug/configurations/$id", params: { id: r.id } });
      },
    }),
  );

  const del = useCallback(
    async (sel: Row[], clear: () => void) => {
      const one = sel.length === 1;
      const ok = await confirm({
        title: one ? t("CONFIG_DELETE_TITLE") : t("CONFIG_DELETE_TITLE_MANY"),
        message: one
          ? t("CONFIG_DELETE_ONE_RUNS", String(sel[0]!.name))
          : t("CONFIG_DELETE_MANY", String(sel.length)),
        actionText: t("CONFIG_DELETE"),
        destructive: true,
      });
      if (!ok) return; // the user backed out; the selection stays as it was
      try {
        await remove.mutateAsync({ ids: sel.map((r) => String(r.id)) });
      } catch {
        return; // remove.error is on screen; keep the selection so it can be narrowed down
      }
      clear();
      toast(one ? t("CONFIG_TOAST_DELETED") : t("CONFIG_TOAST_DELETED_MANY", String(sel.length)));
    },
    [remove, i18n],
  );

  const first = models.data?.[0]?.id;
  // The bundle object is stable across a language switch; the strings are not, so they are the deps.
  const title = t("CONFIG_LIST_TITLE");
  const colName = t("CONFIG_COL_NAME");
  const colModel = t("CONFIG_COL_MODEL");
  const colCustomer = t("CONFIG_COL_CUSTOMER");
  const colCardCode = t("CONFIG_COL_CARD_CODE");
  const colDocument = t("CONFIG_COL_DOCUMENT");
  const colUpdated = t("CONFIG_COL_UPDATED");
  const colMine = t("CONFIG_COL_MINE");
  const colPicked = t("CONFIG_COL_PICKED");
  const yes = t("ADMIN_YES");
  const no = t("ADMIN_NO");
  const currency = useCurrency();
  const steps = useMemo(() => listColumns(t, (k) => ui.getText(k), "internal", currency), [i18n, ui, currency]);
  const feature = useMemo<ListFeature>(() => ({
    // `customer` is jsonb; the server flattens it to customerName so it filters, sorts and searches
    // like any other column.
    tableId: "configs",
    title,
    columns: [
      { key: "name", label: colName, type: "string" },
      { key: "modelName", label: colModel, type: "string", groupable: true },
      { key: "cardCode", label: colCardCode, type: "string", linkConfig: { route: "/b1/BusinessPartners" } },
      { key: "customerName", label: colCustomer, type: "string", groupable: true },
      // Candidates picked, or only one (nothing to pick): what Copy to → Quotation needs.
      { key: "picked", label: colPicked, type: "enum", groupable: true, options: [{ value: "yes", label: yes }, { value: "no", label: no }] },
      ...steps.columns,
      // The step's SAP document (order, delivery, invoice), else the quotation: the DocNum, opened by
      // DocEntry (CELLS); the server leaves it empty for another company's document.
      { key: "docNum", label: colDocument, type: "number", integer: true },
      { key: "updatedAt", label: colUpdated, type: "date" },
      // The server computes it per caller: the home page's "My drafts" links here with ?mine=yes.
      { key: "mine", label: colMine, type: "enum", options: [{ value: "yes", label: yes }, { value: "no", label: no }], hidden: true },
    ],
    // The customer filters by its key through the BP value help, as the SAP document lists do.
    filterFields: [{ key: "name" }, { key: "cardCode", label: colCustomer, cfl: { dialogConfig: cfl.customers() } }, ...steps.filterFields, { key: "picked" }],
  // The step words change with the language, as `title` does.
  }), [title, colName, colModel, colCardCode, colCustomer, colDocument, colUpdated, colMine, colPicked, yes, no, steps]);

  return (
    <ListReport
      feature={feature}
      data={data}
      onQuery={setQuery}
      keyOf={(r) => String(r.id)}
      cellTemplates={{ ...CELLS, ...steps.cells }}
      viewSwitch={<ViewToggle />}
      content={board ? <Board source="configs" title={title} query={query} toggle={<ViewToggle />} /> : undefined}
      error={remove.error ?? duplicate.error}
      createDisabled={first ? undefined : t("CONFIG_NO_MODELS")}
      toolbarActions={({ rows: sel, clear }) => {
        // Only where staff may edit it, and never with a quotation (the server refuses it too).
        const quotedSel = sel.some((r) => r.quotable !== true || r.docEntry != null);
        return (
          <>
            {/* No quoting in a workspace that runs without SAP (CRM spec §5.3). */}
            {sap && canWrite(sap, "Quotations") && !me.data?.sapOptional ? <CopyToQuotation rows={sel} /> : null}
            <Button icon="copy" design="Transparent" disabled={sel.length !== 1 || duplicate.isPending}
              onClick={() => duplicate.mutate({ id: String(sel[0]!.id) })}>
              {duplicate.isPending ? t("CONFIG_DUPLICATING") : t("CONFIG_DUPLICATE")}
            </Button>
            <Button icon="delete" design="Transparent" disabled={!sel.length || quotedSel || remove.isPending}
              tooltip={quotedSel ? t("CONFIG_DELETE_LOCKED") : undefined}
              onClick={() => void del(sel, clear)}>
              {t("CONFIG_DELETE")}
            </Button>
          </>
        );
      }}
    />
  );
}
