import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bar, Button, MessageStrip, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, Text, Title } from "@ui5/webcomponents-react";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// Settings → Pipelines (pipelines spec §5.7): the workspace's pipelines — which origin each is the default
// for, its steps, how many configurations sit on it. A row opens its canvas; New pipeline starts from the
// staff default's steps. Delete is on the page, refused by the server while one is in use.

export function PipelinesTab() {
  const i18n = useI18n();
  const t = (key: string) => i18n.getText(key);
  const navigate = useNavigate({ from: "/$slug" });
  const q = useQuery(orpc.pipelines.list.queryOptions());
  const of = { internal: t("PIPELINE_DEFAULT_INTERNAL"), portal: t("PIPELINE_DEFAULT_PORTAL"), deal: t("PIPELINE_DEFAULT_DEAL") } as Record<string, string>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      <Bar design="Header" startContent={<Title level="H5">{t("PIPELINE_LIST_TITLE")}</Title>}
        endContent={<Button design="Transparent" icon="add" onClick={() => void navigate({ to: "/$slug/pipelines/new" })}>{t("PIPELINE_NEW")}</Button>} />
      <Table accessibleName={t("PIPELINE_LIST_TITLE")} loading={q.isPending} overflowMode="Popin"
        onRowClick={(e) => void navigate({ to: "/$slug/pipelines/$id", params: { id: String((e.detail.row as unknown as { rowKey: string }).rowKey) } })}
        headerRow={
          <TableHeaderRow>
            <TableHeaderCell>{t("PIPELINE_PIPELINE_NAME")}</TableHeaderCell>
            <TableHeaderCell>{t("PIPELINE_DEFAULT_FOR")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("PIPELINE_STEPS")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("PIPELINE_COUNT")}</TableHeaderCell>
          </TableHeaderRow>
        }>
        {(q.data ?? []).map((p) => (
          <TableRow key={p.id} rowKey={p.id} interactive>
            <TableCell><Text>{p.name}</Text></TableCell>
            <TableCell><Text>{p.defaultFor ? of[p.defaultFor] ?? p.defaultFor : ""}</Text></TableCell>
            <TableCell horizontalAlign="End"><Text>{String(p.active.length)}</Text></TableCell>
            <TableCell horizontalAlign="End"><Text>{String(Object.values(p.counts).reduce((a, n) => a + n, 0))}</Text></TableCell>
          </TableRow>
        ))}
      </Table>
    </div>
  );
}
