import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { DynamicPage, DynamicPageTitle, MessageStrip, ObjectStatus, Text, Title, Toolbar, ToolbarButton } from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { money } from "@confire/ui/format/money.ts";
import { sortRows } from "@confire/ui/format/sortRows.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../head.ts";
import { orpc } from "../../../orpc.ts";
import { dateTime, useT } from "../../../features/crm/shared.tsx";
import { FindCompaniesDialog } from "../../../features/crm/Prospecting.tsx";

// CRM → Runs (CRM spec 2026-11-23 §5.4): the list-building passes started by hand, newest first — what
// each was asked, how many companies it proposed, what it cost, why it stopped. Refreshed while one runs.

export const Route = createFileRoute("/$slug/crm/runs")({
  head: () => title(headT("CRM_RUNS")),
  component: Runs,
});

function Runs() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const q = useQuery({
    ...orpc.crm.runs.list.queryOptions(),
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === "running") ? 4000 : false),
  });
  const [finding, setFinding] = useState(false);
  const columns = useMemo<ListColumn[]>(() => [
    { key: "createdAt", label: t("CRM_RUN_STARTED_AT"), type: "date", width: 170 },
    { key: "brief", label: t("CRM_RUN_BRIEF") },
    { key: "status", label: t("CRM_RUN_STATUS"), width: 150 },
    { key: "found", label: t("CRM_RUN_FOUND"), type: "number", integer: true, width: 110 },
    { key: "costUsd", label: t("CRM_RUN_COST"), type: "number", width: 110 },
    { key: "error", label: t("CRM_RUN_NOTE") },
  ], [t("CRM_RUN_BRIEF")]);
  // The grid shares its width out evenly: fix the short columns so the brief and the note get the rest.
  const [state, setState] = useState<GridState>({
    columns: columns.map((c) => c.key), sortBy: [], groupBy: [], columnWidths: { createdAt: 170, status: 130, found: 110, costUsd: 100 },
  });
  const rows = useMemo(() => sortRows((q.data ?? []) as unknown as Row[], state.sortBy), [q.data, state.sortBy]);
  const cells = useMemo(() => ({
    createdAt: (r: Row) => <Text className="confire-crm-figure">{dateTime(r.createdAt as string)}</Text>,
    brief: (r: Row) => <Text title={String(r.brief)}>{String(r.brief)}</Text>,
    status: (r: Row) => (
      <ObjectStatus showDefaultIcon state={r.status === "done" ? "Positive" : r.status === "failed" ? "Negative" : "Information"}>
        {t(`CRM_RUN_${String(r.status).toUpperCase()}`)}
      </ObjectStatus>
    ),
    // a run counts what it proposed when it ends: no 0 while it is still looking
    found: (r: Row) => <Text className="confire-crm-figure">{r.status === "running" ? "—" : String(r.found)}</Text>,
    costUsd: (r: Row) => <Text className="confire-crm-figure">{money(Number(r.costUsd), "USD")}</Text>,
    error: (r: Row) => (r.error ? <Text title={String(r.error)}>{String(r.error)}</Text> : null),
  }), [t("CRM_RUN_DONE")]);

  return (
    <DynamicPage style={{ height: "100%" }}
      titleArea={<DynamicPageTitle heading={<Title>{t("CRM_RUNS")}</Title>}
        actionsBar={
          <Toolbar design="Transparent">
            <ToolbarButton design="Transparent" icon="inspection" text={t("CRM_REVIEW")} onClick={() => void navigate({ to: "/$slug/crm/review" })} />
            <ToolbarButton design="Emphasized" icon="search" text={t("CRM_FIND_COMPANIES")} onClick={() => setFinding(true)} />
          </Toolbar>
        } />}>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      <Grid columns={columns} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows} loading={q.isPending}
        keyOf={(r) => String(r.id)} cellTemplates={cells} loadAll={async () => rows} fill={false} noDataText={t("CRM_NO_RUNS")}
        onRowClick={() => void navigate({ to: "/$slug/crm/review" })} />
      {finding ? <FindCompaniesDialog open onClose={() => setFinding(false)} /> : null}
    </DynamicPage>
  );
}
