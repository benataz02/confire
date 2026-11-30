import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { EMPLOYEE_BANDS } from "@confire/db/crm";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/useListView.ts";
import type { ListFeature, ListQuery, SystemView, ViewState } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc } from "../../../../orpc.ts";
import { useT } from "../../../../components/crm/shared.tsx";

// CRM → Companies (CRM spec 2026-11-23 §5.3): views All, Mine, Parked, Due today, declared in code.

export const Route = createFileRoute("/$slug/crm/companies/")({
  head: () => title(headT("CRM_COMPANIES")),
  component: Companies,
});

function Companies() {
  const t = useT();
  const [query, setQuery] = useState<ListQuery | null>(null);
  const data = useListView(
    {
      ...orpc.crm.companies.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query,
    },
    { route: "/crm/companies", keyOf: (r) => r.id, create: "/crm/companies/new" },
  );
  const titleText = t("CRM_COMPANIES");
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  const views: SystemView<ViewState>[] = [
    { key: "default", name: t("CRM_VIEW_ALL"), state: null, isDefault: true },
    { key: "mine", name: t("CRM_VIEW_MINE"), state: { filterValues: { mine: ["yes"] } } },
    { key: "parked", name: t("CRM_VIEW_PARKED"), state: { filterValues: { parked: ["yes"] } } },
    { key: "due", name: t("CRM_VIEW_DUE"), state: { filterValues: { due: ["yes"] } } },
  ];
  const feature = useMemo<ListFeature>(() => ({
    tableId: "crm:companies",
    title: titleText,
    columns: [
      { key: "name", label: t("CRM_NAME"), type: "string", minWidth: 240 },
      { key: "domain", label: t("CRM_DOMAIN"), type: "string" },
      { key: "phone", label: t("CRM_SWITCHBOARD"), type: "string" },
      { key: "region", label: t("CRM_REGION"), type: "string", groupable: true },
      { key: "country", label: t("CRM_COUNTRY"), type: "string", groupable: true },
      { key: "employees", label: t("CRM_EMPLOYEES"), type: "enum", groupable: true, options: EMPLOYEE_BANDS.map((b) => ({ value: b, label: b })) },
      { key: "owner", label: t("CRM_OWNER"), type: "string", groupable: true },
      { key: "nextTask", label: t("CRM_NEXT_TASK"), type: "date" },
      { key: "lastActivity", label: t("CRM_LAST_ACTIVITY"), type: "date" },
      { key: "recontactAt", label: t("CRM_RECONTACT_AT"), type: "date", hidden: true },
      { key: "cardCode", label: t("CRM_CARD_CODE"), type: "string", hidden: true },
      { key: "createdAt", label: t("CRM_CREATED"), type: "date", hidden: true },
      { key: "mine", label: t("CRM_MINE"), type: "enum", hidden: true, options: yesNo },
      { key: "parked", label: t("CRM_PARKED"), type: "enum", hidden: true, options: yesNo },
      { key: "due", label: t("CRM_DUE_TODAY"), type: "enum", hidden: true, options: yesNo },
    ],
    filterFields: [{ key: "name" }, { key: "region" }, { key: "employees" }, { key: "parked" }, { key: "due" }],
    systemViews: views,
  }), [titleText]);

  return <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)} />;
}
