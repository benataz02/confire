import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, DynamicPage, DynamicPageTitle, MessageStrip, ObjectStatus, Title, Toolbar, ToolbarButton } from "@ui5/webcomponents-react";
import { pipelineName } from "@confire/db/crm";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { sortRows } from "@confire/ui/format/sortRows.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc, useIsAdmin } from "../../../../orpc.ts";
import { useCrmInvalidate, useT } from "../../../../features/crm/shared.tsx";

// CRM → Pipelines (CRM spec 2026-11-23 §5.3), admins: Name, Default, Steps, Deals on it; New pipeline;
// Delete refused while a deal uses it (and for the default). A row opens the canvas.

export const Route = createFileRoute("/$slug/crm/pipelines/")({
  head: () => title(headT("CRM_PIPELINES")),
  component: Pipelines,
});

function Pipelines() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const admin = useIsAdmin();
  const q = useQuery(orpc.crm.pipelines.list.queryOptions());
  const remove = useMutation(orpc.crm.pipelines.remove.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_PIPELINE_DELETED")); } }));
  const columns = useMemo<ListColumn[]>(() => [
    { key: "name", label: t("CRM_NAME") },
    { key: "isDefault", label: t("CRM_DEFAULT"), width: 120 },
    { key: "stepCount", label: t("CRM_STEPS"), type: "number", integer: true, width: 110 },
    { key: "dealCount", label: t("CRM_DEALS"), type: "number", integer: true, width: 110 },
    { key: "actions", label: "", width: 70, sortable: false },
  ], [t("CRM_NAME")]);
  const [state, setState] = useState<GridState>({ columns: columns.map((c) => c.key), sortBy: [], groupBy: [], columnWidths: {} });
  const rows = useMemo(() => sortRows((q.data ?? []).map((p) => ({
    id: p.id, name: pipelineName(p.name, t), isDefault: p.isDefault, stepCount: p.steps.length, dealCount: p.dealCount,
  })) as Row[], state.sortBy), [q.data, state.sortBy]);
  const cells = useMemo(() => ({
    isDefault: (r: Row) => (r.isDefault ? <ObjectStatus state="Positive" showDefaultIcon>{t("CRM_DEFAULT")}</ObjectStatus> : <span />),
    actions: (r: Row) => admin && !r.isDefault ? (
      <Button design="Transparent" icon="delete" disabled={Number(r.dealCount) > 0 || remove.isPending}
        tooltip={Number(r.dealCount) > 0 ? t("CRM_PIPELINE_HAS_DEALS_SHORT") : t("CRM_DELETE")} accessibleName={t("CRM_DELETE")}
        onClick={async (e) => {
          e.stopPropagation();
          if (await confirm({ title: t("CRM_DELETE_PIPELINE"), message: t("CRM_DELETE_PIPELINE_MESSAGE", String(r.name)), actionText: t("CRM_DELETE"), destructive: true }))
            remove.mutate({ id: String(r.id) });
        }} />
    ) : <span />,
  }), [admin, remove.isPending]);

  return (
    <DynamicPage style={{ height: "100%" }}
      titleArea={<DynamicPageTitle heading={<Title>{t("CRM_PIPELINES")}</Title>}
        actionsBar={admin ? (
          <Toolbar design="Transparent">
            <ToolbarButton design="Emphasized" icon="add" text={t("CRM_NEW_PIPELINE")}
              onClick={() => void navigate({ to: "/$slug/crm/pipelines/$id", params: { id: "new" } })} />
          </Toolbar>
        ) : undefined} />}>
      {q.error ?? remove.error ? <MessageStrip design="Negative" hideCloseButton>{(q.error ?? remove.error)!.message}</MessageStrip> : null}
      <Grid columns={columns} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows} loading={q.isPending}
        keyOf={(r) => String(r.id)} cellTemplates={cells} loadAll={async () => rows} fill={false} noDataText={t("CRM_NO_PIPELINES")}
        onRowClick={(r) => void navigate({ to: "/$slug/crm/pipelines/$id", params: { id: String(r.id) } })} />
    </DynamicPage>
  );
}
