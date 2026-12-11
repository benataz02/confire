import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { errorBox, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { REQUEST_STATUSES } from "@confire/db/lifecycle";
import type { ListFeature, ListQuery } from "@confire/ui/types.ts";
import { orpc } from "../../orpc.ts";
import { MINE_FILTER } from "../docs/documents.tsx";
import { useI18n } from "../../i18n.ts";

// The customers' requests, staff side (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md
// §4.5): `/Requests`, every one sent, through its whole lifecycle, newest first; a row opens `/Requests/<id>` — sent,
// SAP's create form filled from it, whose Save posts it; posted, where the customer's order stands.

type T = (key: string, ...args: Array<string | number>) => string;

function requestsFeature(t: T, ui: (key: string) => string): ListFeature {
  const status = (value: string) => ({ value, label: stepLabel({ key: value }, ui) });
  return {
    tableId: "requests",
    title: t("NAV_REQUESTS"),
    columns: [
      { key: "CardCode", label: t("REQUEST_COL_CUSTOMER"), width: 140, linkConfig: { route: "/BusinessPartners" } },
      { key: "CardName", label: t("REQUEST_COL_NAME") },
      { key: "NumAtCard", label: t("REQUEST_COL_REFERENCE") },
      { key: "Status", label: t("REQUEST_COL_STATUS"), type: "enum", width: 130, groupable: true, options: REQUEST_STATUSES.filter((s) => s !== "draft").map(status) },
      { key: "DocDate", label: t("REQUEST_COL_DATE"), type: "date", width: 130 },
      { key: "updatedAt", label: t("REQUEST_COL_UPDATED"), type: "date", width: 130 },
    ],
    filterFields: [{ key: "CardCode" }, { key: "Status" }, { ...MINE_FILTER, label: t("ADMIN_COL_MINE") }],
    systemViews: [
      { key: "open", name: stepLabel({ key: "submitted" }, ui), state: { filterValues: { Status: ["submitted"] } }, isDefault: true },
    ],
  };
}

export function RequestsList() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t: T = (key, ...args) => i18n.getText(key, ...args);
  const feature = useMemo(() => requestsFeature(t, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  const [query, setQuery] = useState<ListQuery | null>(null);
  const data = useListView(
    {
      ...orpc.requests.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query,
    },
    { route: "/Requests", keyOf: (r) => r.Key },
  );
  return <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.Key)} />;
}

/** requests.decline: staff will not quote it. An optional note goes on its timeline. Resolves whether it was
 *  declined: the note's Cancel, or a refusal (its message box), did not. */
export function useDeclineRequest() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const qc = useQueryClient();
  const mutation = useMutation(orpc.requests.decline.mutationOptions({
    onSuccess: () => void qc.invalidateQueries({ queryKey: orpc.requests.key() }),
    onError: (e) => void errorBox({ title: i18n.getText("QUOTATION_ACTION_FAILED"), message: e.message }),
  }));
  const run = async (id: string) => {
    const label = stepLabel({ key: "declined" }, (k) => ui.getText(k));
    const note = await promptNote({ title: i18n.getText("QUOTATION_DECLINE_TITLE", label), actionText: label, message: i18n.getText("QUOTATION_DECLINE_MESSAGE") });
    if (note === null) return false;
    await mutation.mutateAsync({ id, ...(note ? { note } : {}) });
    toast(i18n.getText("QUOTATION_TOAST_MOVED", label));
    return true;
  };
  return { run: (id: string) => run(id).catch(() => false), pending: mutation.isPending };
}
