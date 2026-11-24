import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ListItemStandard, SelectDialog } from "@ui5/webcomponents-react";
import { promptNote } from "@confire/ui/confirm.ts";
import { toast } from "@confire/ui/toast.ts";
import type { Row } from "@confire/ui/types.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// The configurations list's Add to project (pipelines spec §5.6): file the selected rows in a project, or
// in a new one named here. A project with a customer takes only that customer's configurations — the
// server's rule; its refusal is the toast.

export function AddToProject({ rows, onDone }: { rows: Row[]; onDone: () => void }) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const projects = useQuery({
    ...orpc.projects.rows.queryOptions({ input: { query: { select: [], filter: [], orderby: [], ...(search ? { search } : {}) }, top: 50 } }),
    enabled: open,
  });
  const done = (name: string) => {
    void qc.invalidateQueries({ queryKey: orpc.configs.rows.key() });
    void qc.invalidateQueries({ queryKey: orpc.projects.rows.key() });
    toast(t("PROJECT_TOAST_FILED", String(rows.length), name));
    onDone();
  };
  const failed = (e: Error) => toast(e.message);
  const add = useMutation(orpc.projects.add.mutationOptions({ onError: failed }));
  const create = useMutation(orpc.projects.create.mutationOptions({ onError: failed }));
  const configIds = rows.map((r) => String(r.id));

  const newProject = async () => {
    const name = (await promptNote({ title: t("PROJECT_NEW"), actionText: t("PROJECT_CREATE"), message: t("PROJECT_NEW_MESSAGE"), label: t("PROJECT_NAME") }))?.trim();
    if (!name) return;
    // One customer's rows make that customer's project; mixed ones a project for anyone.
    const codes = new Set(rows.map((r) => r.cardCode));
    const first = rows[0]!;
    const customer = codes.size === 1 && first.cardCode ? { cardCode: String(first.cardCode), cardName: String(first.customerName ?? first.cardCode) } : null;
    await create.mutateAsync({ name, customer, configIds });
    done(name);
  };

  return (
    <>
      <Button icon="folder-blank" design="Transparent" disabled={!rows.length || add.isPending || create.isPending}
        accessibilityAttributes={{ hasPopup: "dialog" }} onClick={() => setOpen(true)}>{t("PROJECT_ADD_TO")}</Button>
      <SelectDialog open={open} headerText={t("PROJECT_ADD_TO")} searchPlaceholder={t("PROJECT_SEARCH")}
        onSearchInput={(e) => setSearch(e.detail.value)} onSearchReset={() => setSearch("")}
        onClose={() => setOpen(false)}
        onConfirm={(e) => {
          const el = e.detail.selectedItems[0] as HTMLElement | undefined;
          if (!el) return;
          if (el.dataset.new) return void newProject().catch(() => {});
          void add.mutateAsync({ id: el.dataset.id!, configIds }).then(() => done(el.dataset.name ?? "")).catch(() => {});
        }}>
        <ListItemStandard data-new="1" icon="add-folder" text={t("PROJECT_NEW_ITEM")} />
        {(projects.data?.rows ?? []).map((p) => (
          <ListItemStandard key={p.id} data-id={p.id} data-name={p.name} icon="folder-blank" text={p.name}
            description={p.cardName ?? undefined} additionalText={String(p.count)} />
        ))}
      </SelectDialog>
    </>
  );
}
