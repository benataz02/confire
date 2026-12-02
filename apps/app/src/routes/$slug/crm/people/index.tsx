import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import type { ListFeature, ListQuery } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc } from "../../../../orpc.ts";
import { useT } from "../../../../features/crm/shared.tsx";

// CRM → People (CRM spec 2026-11-23 §5.3): every contact, where it came from, whether it was told (art. 14)
// and whether it objected. A row opens its company, where people are edited.

export const Route = createFileRoute("/$slug/crm/people/")({
  head: () => title(headT("CRM_PEOPLE")),
  component: People,
});

const SOURCES = ["manual", "vendor", "portal", "demo_form", "run"] as const;

function People() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const [query, setQuery] = useState<ListQuery | null>(null);
  const list = useListView({
    ...orpc.crm.people.rows.infiniteOptions({
      input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
      initialPageParam: undefined as number | undefined,
      getNextPageParam: (last) => last.nextSkip,
    }),
    enabled: !!query,
  });
  const data = { ...list, onRowClick: (r: Record<string, unknown>) => void navigate({ to: "/$slug/crm/companies/$id", params: { id: String(r.companyId) } }) };
  const titleText = t("CRM_PEOPLE");
  const feature = useMemo<ListFeature>(() => {
    const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
    return {
      tableId: "crm:people",
      title: titleText,
      columns: [
        { key: "name", label: t("CRM_NAME"), type: "string", minWidth: 240 },
        { key: "title", label: t("CRM_TITLE"), type: "string" },
        { key: "companyName", label: t("CRM_COMPANY"), type: "string", groupable: true },
        { key: "email", label: t("CRM_EMAIL"), type: "string" },
        { key: "phone", label: t("CRM_DIRECT_PHONE"), type: "string" },
        { key: "source", label: t("CRM_SOURCE"), type: "enum", groupable: true, options: SOURCES.map((s) => ({ value: s, label: t(`CRM_SOURCE_${s.toUpperCase()}`) })) },
        { key: "noticed", label: t("CRM_NOTICE_SENT"), type: "enum", options: yesNo },
        { key: "objected", label: t("CRM_OBJECTED"), type: "enum", options: yesNo },
        { key: "createdAt", label: t("CRM_CREATED"), type: "date", hidden: true },
      ],
      filterFields: [{ key: "name" }, { key: "companyName" }, { key: "source" }, { key: "objected" }],
    };
  }, [titleText]);
  return <ListReport feature={feature} data={data} onQuery={setQuery} keyOf={(r) => String(r.id)} readOnly />;
}
