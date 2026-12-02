import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Text, ToolbarButton } from "@ui5/webcomponents-react";
import { EMPLOYEE_BANDS } from "@confire/db/crm";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import type { ListFeature, ListQuery, SystemView, ViewState } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc } from "../../../../orpc.ts";
import { dateOnly, useT } from "../../../../features/crm/shared.tsx";
import { FindCompaniesDialog } from "../../../../features/crm/Prospecting.tsx";

// CRM → Companies (CRM spec 2026-11-23 §5.3): views All, Mine, Parked, Due today, declared in code — the
// active companies; phase 2 (§5.4) adds To review (what runs proposed) and Rejected, and Find companies.

export const Route = createFileRoute("/$slug/crm/companies/")({
  head: () => title(headT("CRM_COMPANIES")),
  component: Companies,
});

function Companies() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const [query, setQuery] = useState<ListQuery | null>(null);
  const [finding, setFinding] = useState(false);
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
    { key: "default", name: t("CRM_VIEW_ALL"), state: { filterValues: { state: ["active"] } }, isDefault: true },
    { key: "mine", name: t("CRM_VIEW_MINE"), state: { filterValues: { state: ["active"], mine: ["yes"] } } },
    { key: "parked", name: t("CRM_VIEW_PARKED"), state: { filterValues: { state: ["active"], parked: ["yes"] } } },
    { key: "due", name: t("CRM_VIEW_DUE"), state: { filterValues: { state: ["active"], due: ["yes"] } } },
    { key: "review", name: t("CRM_VIEW_REVIEW"), state: { filterValues: { state: ["proposed"] }, sortBy: [{ field: "fit", direction: "desc" }] } },
    { key: "rejected", name: t("CRM_VIEW_REJECTED"), state: { filterValues: { state: ["rejected"] }, columns: ["name", "domain", "region", "rejectReason", "fit"] } },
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
      { key: "fit", label: t("CRM_FIT_COLUMN"), type: "number", integer: true, minWidth: 150 },
      { key: "intentAt", label: t("CRM_INTENT_COLUMN"), type: "string", width: 130 },
      { key: "state", label: t("CRM_STATE"), type: "enum", hidden: true, options: ["active", "proposed", "rejected"].map((v) => ({ value: v, label: t(`CRM_STATE_${v.toUpperCase()}`) })) },
      { key: "rejectReason", label: t("CRM_REJECT_REASON"), type: "string", hidden: true },
    ],
    filterFields: [{ key: "name" }, { key: "region" }, { key: "employees" }, { key: "state" }, { key: "parked" }, { key: "due" }],
    systemViews: views,
  }), [titleText]);

  return (
    <>
      <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)}
        headerActions={<>
          <ToolbarButton design="Transparent" icon="inspection" text={t("CRM_REVIEW")} onClick={() => void navigate({ to: "/$slug/crm/review" })} />
          <ToolbarButton design="Transparent" icon="search" text={t("CRM_FIND_COMPANIES")} onClick={() => setFinding(true)} />
        </>}
        cellTemplates={{
          // Rules met, of the rules there are: an order, its reasons on the company's page.
          fit: (r) => (r.fit == null ? <span /> : <Text className="confire-crm-figure">{t("CRM_FIT_SHORT", String(r.fit))}</Text>),
          intentAt: (r) => <Text>{r.intentAt ? dateOnly(String(r.intentAt)) : ""}</Text>,
        }} />
      {finding ? <FindCompaniesDialog open onClose={() => setFinding(false)} /> : null}
    </>
  );
}
