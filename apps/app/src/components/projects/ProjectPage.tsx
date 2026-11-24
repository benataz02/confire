import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, Button, ListItemStandard, SelectDialog, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, TableSelectionMulti, Text,
} from "@ui5/webcomponents-react";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { confirm } from "@confire/ui/confirm.ts";
import { toast } from "@confire/ui/toast.ts";
import { money } from "@confire/ui/money.ts";
import { formatLocale } from "@confire/ui/format.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import type { Row, Section } from "@confire/ui/types.ts";
import { client, orpc, useCurrency } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { copyToQuoteBlock } from "../configurator/copyToQuote.ts";

// A project's page (pipelines spec §5.6): its name and customer — a record with an explicit Save — and
// the configurations filed in it, with New configuration, Add existing, Remove and Copy to → Quotation.
// A project with a customer takes only that customer's configurations (the server's rule; its refusal
// is the page's message).

type Page = Awaited<ReturnType<typeof client.projects.get>>;

export function ProjectPage({ id }: { id?: string }) {
  const q = useQuery({ ...orpc.projects.get.queryOptions({ input: { id: id ?? "" } }), enabled: !!id });
  if (!id) return <Editor />;
  if (q.isPending) return <ObjectPageSkeleton />;
  if (q.error) return <PageError error={q.error} />;
  return <Editor page={q.data} />;
}

function Editor({ page }: { page?: Page }) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const id = page?.project.id;
  // Taken once: a refetch must not reset the record; a Save rebases it.
  const [data] = useState<Row>(() => ({ name: page?.project.name ?? "", cardCode: page?.project.cardCode ?? null, cardName: page?.project.cardName ?? null }));
  const sections = useMemo<Section[]>(() => [
    { id: "general", label: t("PROJECT_GENERAL"), fields: [
      { key: "name", label: t("PROJECT_NAME"), type: "string", required: true },
      { key: "cardCode", label: t("PROJECT_CUSTOMER"), type: "string", cfl: { dialogConfig: cfl.customers() }, link: { route: "/b1/BusinessPartners" },
        onRowSelect: (row) => ({ cardName: row.CardName ?? null }),
        onChange: (v) => (v ? undefined : { cardName: null }) },
      { key: "cardName", label: t("PROJECT_CUSTOMER_NAME"), type: "string", readonly: true },
    ] },
    ...(id ? [{ id: "configurations", label: t("PROJECT_CONFIGURATIONS") }] : []),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [i18n, id]);
  const changed = () => {
    void qc.invalidateQueries({ queryKey: orpc.projects.key() });
    void qc.invalidateQueries({ queryKey: orpc.configs.rows.key() });
  };
  const create = useMutation(orpc.projects.create.mutationOptions());
  const update = useMutation(orpc.projects.update.mutationOptions());
  const remove = useMutation(orpc.projects.remove.mutationOptions({
    onSuccess: () => { changed(); toast(t("PROJECT_TOAST_DELETED")); void navigate({ to: "/$slug/projects", ignoreBlocker: true }); },
  }));

  const customerOf = (r: Row) => (r.cardCode ? { cardCode: String(r.cardCode), cardName: String(r.cardName ?? r.cardCode) } : null);
  return (
    <ObjectPage entity="Project" localViews data={data} sections={sections} isNew={!id} alwaysEdit
      onLeave={() => navigate({ to: "/$slug/projects" })}
      onSave={async (diff, { formData }) => {
        if (!id) {
          const made = await create.mutateAsync({ name: String(formData.name).trim(), customer: customerOf(formData) });
          changed();
          await navigate({ to: "/$slug/projects/$id", params: { id: made.id }, replace: true });
          return formData;
        }
        await update.mutateAsync({
          id, ...("name" in diff ? { name: String(formData.name).trim() } : {}),
          ...("cardCode" in diff ? { customer: customerOf(formData) } : {}),
        });
        changed();
        toast(t("PROJECT_TOAST_SAVED"));
        return formData;
      }}
      header={{
        titleField: "name", subtitleFields: ["cardName"], createTitle: t("PROJECT_NEW"),
        actions: id ? () => (
          <Button design="Transparent" icon="delete" disabled={remove.isPending}
            onClick={async () => {
              if (await confirm({ title: t("PROJECT_DELETE_TITLE"), message: t("PROJECT_DELETE_MESSAGE", page!.project.name), actionText: t("PROJECT_DELETE"), destructive: true }))
                remove.mutate({ id });
            }}>{t("PROJECT_DELETE")}</Button>
        ) : undefined,
      }}
      breadcrumbs={[{ text: t("NAV_PROJECTS"), to: "/projects" }]}
      messages={remove.error ? [{ id: "remove", type: "Negative", text: t("PROJECT_ACTION_FAILED"), detail: remove.error.message, group: t("PROJECT_GENERAL") }] : []}
      sectionTemplates={{ configurations: () => (page ? <Configurations page={page} onChanged={changed} /> : null) }} />
  );
}

/** The configurations filed here: open one, file more, take some out, quote them together. */
function Configurations({ page, onChanged }: { page: Page; onChanged: () => void }) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const { project, configurations } = page;
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Add existing: the workspace's own configurations not filed here, the project's customer's when it has one.
  const candidates = useQuery({
    ...orpc.configs.rows.queryOptions({ input: { query: {
      select: [], orderby: [], ...(search ? { search } : {}),
      filter: project.cardCode ? [{ field: "cardCode", op: "eq", value: project.cardCode }] : [],
    }, top: 50 } }),
    enabled: adding,
  });
  const done = (msg: string) => { onChanged(); setSelected([]); setError(null); toast(msg); };
  const failed = (e: Error) => setError(e.message);
  const add = useMutation(orpc.projects.add.mutationOptions({ onSuccess: () => done(t("PROJECT_TOAST_ADDED")), onError: failed }));
  const unfile = useMutation(orpc.projects.unfile.mutationOptions({ onSuccess: () => done(t("PROJECT_TOAST_REMOVED")), onError: failed }));
  const rows = configurations.filter((c) => selected.includes(c.id)) as unknown as Row[];
  const block = copyToQuoteBlock(rows);
  const here = new Set(configurations.map((c) => c.id));
  const day = (d: Date | string) => new Date(d).toLocaleDateString(formatLocale());

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", width: "100%" }}>
      {error ? <Text style={{ color: "var(--sapNegativeTextColor)" }} role="alert">{error}</Text> : null}
      <Bar design="Header" endContent={
        <>
          <Button design="Transparent" icon="add" onClick={() => void navigate({ to: "/$slug/configs/new", search: { project: project.id } })}>{t("PROJECT_NEW_CONFIG")}</Button>
          <Button design="Transparent" icon="add-folder" accessibilityAttributes={{ hasPopup: "dialog" }} onClick={() => setAdding(true)}>{t("PROJECT_ADD_EXISTING")}</Button>
          <Button design="Transparent" icon="remove" disabled={!selected.length || unfile.isPending}
            onClick={() => unfile.mutate({ configIds: selected })}>{t("PROJECT_REMOVE")}</Button>
          <Button design="Transparent" icon="copy" disabled={!!block} tooltip={block ? t(block) : undefined}
            onClick={() => void navigate({ to: "/$slug/configs/quote", search: { ids: selected } })}>{t("PROJECT_COPY_TO_QUOTE")}</Button>
        </>
      } />
      <Table accessibleName={t("PROJECT_CONFIGURATIONS")} overflowMode="Popin"
        noDataText={t("PROJECT_NO_CONFIGS")}
        features={<TableSelectionMulti selected={selected.join(" ")} onChange={(e) => setSelected([...e.target.getSelectedAsSet()].map(String))} />}
        onRowClick={(e) => void navigate({ to: "/$slug/configs/$id", params: { id: String((e.detail.row as unknown as { rowKey: string }).rowKey) } })}
        headerRow={
          <TableHeaderRow>
            <TableHeaderCell>{t("CONFIG_COL_NAME")}</TableHeaderCell>
            <TableHeaderCell>{t("LIST_COL_STEP")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("LIST_COL_VALUE")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("CONFIG_COL_UPDATED")}</TableHeaderCell>
          </TableHeaderRow>
        }>
        {configurations.map((c) => (
          <TableRow key={c.id} rowKey={c.id} interactive>
            <TableCell><Text>{c.name || t("CONFIG_NEW")}</Text></TableCell>
            <TableCell><StepCell step={c.stepView} /></TableCell>
            <TableCell horizontalAlign="End"><Text>{c.value == null ? "" : money(c.value, currency)}</Text></TableCell>
            <TableCell horizontalAlign="End"><Text>{day(c.updatedAt)}</Text></TableCell>
          </TableRow>
        ))}
      </Table>
      <SelectDialog open={adding} selectionMode="Multiple" headerText={t("PROJECT_ADD_EXISTING")} searchPlaceholder={t("PROJECT_SEARCH_CONFIGS")}
        onSearchInput={(e) => setSearch(e.detail.value)} onSearchReset={() => setSearch("")} onClose={() => setAdding(false)}
        onConfirm={(e) => {
          const ids = e.detail.selectedItems.map((el) => (el as HTMLElement).dataset.id!).filter(Boolean);
          if (ids.length) add.mutate({ id: project.id, configIds: ids });
        }}>
        {(candidates.data?.rows ?? []).filter((r) => !here.has(r.id)).map((r) => (
          <ListItemStandard key={r.id} data-id={r.id} text={r.name} description={[r.customerName, r.projectName].filter(Boolean).join(" · ")} />
        ))}
      </SelectDialog>
    </div>
  );
}
