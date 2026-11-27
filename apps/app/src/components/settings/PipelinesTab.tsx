import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Button, MessageStrip, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, TableRowActionNavigation, Text } from "@ui5/webcomponents-react";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { Block } from "./Block.tsx";

// Settings → Pipelines (pipelines spec §5.7): the workspace's pipelines — which origin each is the default
// for, its steps, how many configurations sit on it. A row opens its canvas; New pipeline starts from the
// staff default's steps. Delete is on the page, refused by the server while one is in use.

export function PipelinesTab() {
  const i18n = useI18n();
  const t = (key: string) => i18n.getText(key);
  const navigate = useNavigate({ from: "/$slug" });
  const q = useQuery(orpc.pipelines.list.queryOptions());
  const of = { internal: t("PIPELINE_DEFAULT_INTERNAL"), portal: t("PIPELINE_DEFAULT_PORTAL"), deal: t("PIPELINE_DEFAULT_DEAL") } as Record<string, string>;
  const open = (id: string) => void navigate({ to: "/$slug/pipelines/$id", params: { id } });
  return (
    <Block id="pipelines-list" title={t("PIPELINE_LIST_TITLE")}
      actions={<Button design="Transparent" icon="add" onClick={() => void navigate({ to: "/$slug/pipelines/new" })}>{t("PIPELINE_NEW")}</Button>}>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      <Table accessibleName={t("PIPELINE_LIST_TITLE")} loading={q.isPending} loadingDelay={0} overflowMode="Popin" rowActionCount={1}
        onRowClick={(e) => open(String((e.detail.row as unknown as { rowKey: string }).rowKey))}
        headerRow={
          <TableHeaderRow>
            <TableHeaderCell minWidth="12rem">{t("PIPELINE_PIPELINE_NAME")}</TableHeaderCell>
            <TableHeaderCell minWidth="10rem">{t("PIPELINE_DEFAULT_FOR")}</TableHeaderCell>
            <TableHeaderCell width="8rem" horizontalAlign="End">{t("PIPELINE_STEPS")}</TableHeaderCell>
            <TableHeaderCell width="10rem" horizontalAlign="End">{t("PIPELINE_COUNT")}</TableHeaderCell>
          </TableHeaderRow>
        }>
        {(q.data ?? []).map((p) => (
          <TableRow key={p.id} rowKey={p.id} interactive actions={<TableRowActionNavigation interactive onClick={() => open(p.id)} />}>
            <TableCell><Text style={{ fontFamily: "var(--sapFontBoldFamily)" }}>{p.name}</Text></TableCell>
            <TableCell><Text>{p.defaultFor ? of[p.defaultFor] ?? p.defaultFor : "—"}</Text></TableCell>
            <TableCell horizontalAlign="End"><Text>{String(p.active.length)}</Text></TableCell>
            <TableCell horizontalAlign="End"><Text>{String(Object.values(p.counts).reduce((a, n) => a + n, 0))}</Text></TableCell>
          </TableRow>
        ))}
      </Table>
    </Block>
  );
}
