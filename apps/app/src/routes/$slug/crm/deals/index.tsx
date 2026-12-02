import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ObjectStatus } from "@ui5/webcomponents-react";
import { dealStepLabel, outcomeOf } from "@confire/db/crm";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { CELL_TEXT } from "@confire/ui/list-report/Grid.tsx";
import { money } from "@confire/ui/format/money.ts";
import { useListView } from "@confire/ui/views/useListView.ts";
import type { ListFeature, ListQuery, SystemView, ViewState, Row } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc, useCurrency } from "../../../../orpc.ts";
import { useBoardView, ViewToggle } from "../../../../features/configurator/board/ViewToggle.tsx";
import { DealBoard } from "../../../../features/crm/DealBoard.tsx";
import { DealDialog, useT } from "../../../../features/crm/shared.tsx";

// CRM → Deals (CRM spec 2026-11-23 §5.3): views All, Mine, Stalled, and List | Board (`?view=board`, one
// pipeline as columns). Stalled is computed on read by the server.

export const Route = createFileRoute("/$slug/crm/deals/")({
  head: () => title(headT("CRM_DEALS")),
  validateSearch: (s: Record<string, unknown>) => s as { view?: string },
  component: Deals,
});

function Deals() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const board = useBoardView();
  const pipelines = useQuery(orpc.crm.pipelines.list.queryOptions());
  const [pipelineId, setPipelineId] = useState("");
  const [query, setQuery] = useState<ListQuery | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useListView(
    {
      ...orpc.crm.deals.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query && !board,
    },
    { route: "/crm/deals", keyOf: (r) => r.id },
  );
  const data = { ...list, onCreate: () => setCreating(true) };

  const steps = useMemo(() => new Map((pipelines.data ?? []).map((p) => [p.id, p.steps])), [pipelines.data]);
  const titleText = t("CRM_DEALS");
  const views: SystemView<ViewState>[] = [
    { key: "default", name: t("CRM_VIEW_ALL"), state: null, isDefault: true },
    { key: "mine", name: t("CRM_VIEW_MINE"), state: { filterValues: { mine: ["yes"], outcome: ["open"] } } },
    { key: "stalled", name: t("CRM_VIEW_STALLED"), state: { filterValues: { stalled: ["yes"] } } },
  ];
  const feature = useMemo<ListFeature>(() => {
    const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
    // Every pipeline's steps, once per key: the Step filter's choices.
    const stepOptions = [...new Map((pipelines.data ?? []).flatMap((p) => p.steps.map((s) => [s.key, dealStepLabel(s, t)] as const))).entries()]
      .map(([value, label]) => ({ value, label }));
    return {
      tableId: "crm:deals",
      title: titleText,
      columns: [
        { key: "name", label: t("CRM_DEAL_NAME"), type: "string", minWidth: 240 },
        { key: "companyName", label: t("CRM_COMPANY"), type: "string", groupable: true },
        { key: "step", label: t("CRM_STEP"), type: "enum", groupable: true, options: stepOptions },
        { key: "value", label: t("CRM_VALUE"), type: "number" },
        { key: "inStep", label: t("LIST_COL_IN_STEP"), type: "number", integer: true },
        { key: "assignee", label: t("CRM_ASSIGNEE"), type: "string", groupable: true },
        { key: "pipelineName", label: t("CRM_PIPELINE"), type: "string", groupable: true, hidden: (pipelines.data?.length ?? 0) < 2 },
        { key: "updatedAt", label: t("CRM_UPDATED"), type: "date" },
        { key: "stalled", label: t("CRM_STALLED"), type: "enum", options: yesNo, hidden: true },
        { key: "outcome", label: t("LIST_COL_OUTCOME"), type: "enum", hidden: true,
          options: ["open", "won", "lost"].map((o) => ({ value: o, label: t(`LIST_OUTCOME_${o.toUpperCase()}`) })) },
        { key: "mine", label: t("CRM_MINE"), type: "enum", options: yesNo, hidden: true },
      ],
      filterFields: [{ key: "name" }, { key: "step" }, { key: "outcome" }, { key: "stalled" }],
      systemViews: views,
    };
  }, [titleText, pipelines.data]);

  const cells = useMemo(() => ({
    step: (row: Row) => {
      const s = steps.get(String(row.pipelineId))?.find((x) => x.key === row.step);
      if (!s) return <span className={CELL_TEXT}>{String(row.step)}</span>;
      const o = outcomeOf(s);
      return (
        <ObjectStatus state={o === "won" ? "Positive" : o === "lost" ? "Negative" : row.stalled === "yes" ? "Critical" : "None"}>
          {dealStepLabel(s, t)}{row.stalled === "yes" ? ` · ${t("CRM_STALLED")}` : ""}
        </ObjectStatus>
      );
    },
    // As the board writes it (money): one figure, one format, list or board.
    value: (row: Row) => (row.value == null ? null : <span className={CELL_TEXT}>{money(Number(row.value), currency)}</span>),
    inStep: (row: Row) => <>{t("BOARD_DAYS", String(row.inStep))}</>,
  }), [steps, currency, titleText]);

  const chosen = pipelineId || pipelines.data?.find((p) => p.isDefault)?.id || "";
  return (
    <>
      <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)} cellTemplates={cells}
        viewSwitch={<ViewToggle />}
        content={board && pipelines.data ? (
          <DealBoard query={query} pipelines={pipelines.data} pipelineId={chosen} onPipeline={setPipelineId}
            title={titleText} toggle={<ViewToggle />} />
        ) : undefined} />
      {creating ? (
        <DealDialog open onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); void navigate({ to: "/$slug/crm/deals/$id", params: { id } }); }} />
      ) : null}
    </>
  );
}
