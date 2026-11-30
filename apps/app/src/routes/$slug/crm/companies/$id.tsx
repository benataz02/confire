import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Link, ObjectStatus, Text } from "@ui5/webcomponents-react";
import { EMPLOYEE_BANDS, outcomeOf, type Fact } from "@confire/db/crm";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { confirm } from "@confire/ui/confirm.ts";
import { money } from "@confire/ui/money.ts";
import { toast } from "@confire/ui/toast.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { client, orpc, useCurrency } from "../../../../orpc.ts";
import {
  ActivityComposer, ActivityTimeline, DatedCheck, DealDialog, stepWords, useCrmInvalidate, useT, type ActivityRow, type T,
} from "../../../../components/crm/shared.tsx";
import { PeoplePanel, type PersonRow } from "../../../../components/crm/PeoplePanel.tsx";
import "../../../../components/crm/crm.css";

// One company (CRM spec 2026-11-23 §5.3): its fields and facts saved with the page's Save; its people,
// activities and deals act at once, each through its own crm.* procedure. `/crm/companies/new` creates.

export const Route = createFileRoute("/$slug/crm/companies/$id")({
  head: () => title(headT("CRM_COMPANY")),
  component: function CompanyRoute() {
    const { id } = Route.useParams();
    return id === "new" ? <CompanyPage key="new" /> : <Loaded key={id} id={id} />;
  },
});

function Loaded({ id }: { id: string }) {
  const q = useQuery(orpc.crm.companies.get.queryOptions({ input: { id } }));
  if (q.error) return <PageError error={q.error} />;
  return q.data ? <CompanyPage detail={q.data} /> : <ObjectPageSkeleton />;
}

type Detail = Awaited<ReturnType<typeof client.crm.companies.get>>;

const recordOf = (d?: Detail): Row => {
  const c = d?.company;
  return {
    name: c?.name ?? "", website: c?.website ?? "", domain: c?.domain ?? "", phone: c?.phone ?? "", country: c?.country ?? "",
    region: c?.region ?? "", cnae: c?.cnae ?? "", employees: c?.employees ?? "", cardCode: c?.cardCode ?? "", ownerId: c?.ownerId ?? "",
    recontactAt: c?.recontactAt ? new Date(c.recontactAt).toISOString().slice(0, 10) : null,
    facts: Object.entries((c?.facts ?? {}) as Record<string, Fact>).map(([key, f]) => ({ key, value: f.value })),
  };
};

const sectionsOf = (t: T, staff: { userId: string; name: string }[]): Section[] => {
  const saved = (_r: Row, _edit: boolean, isNew: boolean) => !isNew;
  return [
    {
      id: "general", label: t("CRM_SECTION_GENERAL"),
      groups: [
        {
          id: "who", label: t("CRM_GROUP_COMPANY"), fields: [
            { key: "name", label: t("CRM_NAME"), required: true, validators: { maxLength: 200 } },
            { key: "website", label: t("CRM_WEBSITE"), placeholder: "https://", validators: { maxLength: 500 } },
            { key: "domain", label: t("CRM_DOMAIN"), help: t("CRM_DOMAIN_HELP"), validators: { maxLength: 253 } },
            { key: "phone", label: t("CRM_SWITCHBOARD"), validators: { maxLength: 40 } },
            { key: "cardCode", label: t("CRM_CARD_CODE"), help: t("CRM_CARD_CODE_HELP"), validators: { maxLength: 50 } },
          ],
        },
        {
          id: "where", label: t("CRM_GROUP_PROFILE"), fields: [
            { key: "country", label: t("CRM_COUNTRY"), placeholder: "ES", help: t("CRM_COUNTRY_HELP"), validators: { maxLength: 2, pattern: "^[A-Za-z]{0,2}$" } },
            { key: "region", label: t("CRM_REGION"), validators: { maxLength: 100 } },
            { key: "cnae", label: t("CRM_CNAE"), validators: { maxLength: 10 } },
            { key: "employees", label: t("CRM_EMPLOYEES"), options: EMPLOYEE_BANDS.map((b) => ({ value: b, label: b })) },
            { key: "ownerId", label: t("CRM_OWNER"), options: staff.map((s) => ({ value: s.userId, label: s.name })) },
            { key: "recontactAt", label: t("CRM_RECONTACT_AT"), type: "date", help: t("CRM_RECONTACT_HELP") },
          ],
        },
      ],
    },
    {
      id: "facts", label: t("CRM_FACTS"), visible: saved,
      table: {
        key: "facts",
        columns: [
          { key: "key", label: t("CRM_FACT"), width: 220, required: true },
          { key: "value", label: t("CRM_VALUE_TEXT") },
        ],
        newRow: () => ({ key: "", value: "" }),
      },
    },
    { id: "people", label: t("CRM_PEOPLE"), visible: saved },
    { id: "activities", label: t("CRM_ACTIVITIES"), visible: saved },
    { id: "deals", label: t("CRM_DEALS"), visible: saved },
  ];
};

function CompanyPage({ detail }: { detail?: Detail }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const currency = useCurrency();
  const id = detail?.company.id;
  const staff = useQuery(orpc.requests.assignable.queryOptions());
  const sections = useMemo(() => sectionsOf(t, staff.data ?? []), [t("CRM_NAME"), staff.data]);
  const data = useMemo(() => recordOf(detail), [detail]);
  const [dealOpen, setDealOpen] = useState(false);
  const create = useMutation(orpc.crm.companies.create.mutationOptions());
  const update = useMutation(orpc.crm.companies.update.mutationOptions());
  const quick = useMutation(orpc.crm.companies.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.crm.companies.remove.mutationOptions({
    onSuccess: () => { invalidate(); toast(t("CRM_COMPANY_DELETED")); void navigate({ to: "/$slug/crm/companies", ignoreBlocker: true }); },
  }));

  const toInput = (r: Row) => ({
    ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "facts" && k !== "recontactAt")),
    ...("recontactAt" in r ? { recontactAt: r.recontactAt ? new Date(String(r.recontactAt)) : null } : {}),
    ...("facts" in r ? { facts: (r.facts as { key: string; value: string }[]).map((f) => ({ key: String(f.key ?? ""), value: String(f.value ?? "") })) } : {}),
  });

  return (
    <>
    <ObjectPage entity="crm:company" localViews data={data} sections={sections} isNew={!id} alwaysEdit
      onLeave={() => navigate({ to: "/$slug/crm/companies" })}
      onSave={async (diff) => {
        if (!id) {
          const r = await create.mutateAsync({ name: String(diff.name ?? ""), ...toInput(diff) } as never);
          invalidate();
          toast(t("CRM_COMPANY_CREATED"));
          await navigate({ to: "/$slug/crm/companies/$id", params: { id: r.id }, replace: true });
          return;
        }
        await update.mutateAsync({ id, ...toInput(diff) } as never);
        invalidate();
        toast(t("CRM_SAVED"));
      }}
      header={{
        titleField: "name",
        subtitleFields: ["domain"],
        createTitle: t("CRM_NEW_COMPANY"),
        actions: id ? () => (
          <>
            <Button design="Transparent" icon="add" onClick={() => setDealOpen(true)}>{t("CRM_NEW_DEAL")}</Button>
            <Button design="Transparent" icon="delete" disabled={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: t("CRM_DELETE_COMPANY"), message: t("CRM_DELETE_COMPANY_MESSAGE", detail!.company.name), actionText: t("CRM_DELETE"), destructive: true }))
                  remove.mutate({ id });
              }}>{t("CRM_DELETE")}</Button>
          </>
        ) : undefined,
      }}
      breadcrumbs={[{ text: t("CRM_COMPANIES"), to: "/crm/companies" }]}
      messages={[remove.error, quick.error].flatMap((e, i) => (e ? [{ id: `action:${i}`, type: "Negative" as const, text: e.message, group: t("CRM_SECTION_GENERAL") }] : []))}
      sectionTemplates={detail ? {
        people: () => (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            {detail.company.phone ? (
              <DatedCheck text={t("CRM_EXCLUSION_SWITCHBOARD_N", detail.company.phone)} at={detail.company.exclusionCheckedAt} disabled={quick.isPending}
                onChange={(on) => quick.mutate({ id: detail.company.id, exclusionChecked: on })} />
            ) : null}
            <PeoplePanel company={detail.company} people={detail.people as PersonRow[]} />
          </div>
        ),
        activities: () => (
          <>
            <ActivityComposer companyId={detail.company.id} people={detail.people} />
            <ActivityTimeline rows={detail.activities as ActivityRow[]} />
          </>
        ),
        deals: () => (
          <div className="confire-crm-people">
            {detail.deals.length === 0 ? <Text className="confire-crm-muted">{t("CRM_NO_DEALS")}</Text> : null}
            {detail.deals.map((x) => (
              <article key={x.id} className="confire-crm-person">
                <header>
                  <div>
                    <Link onClick={() => void navigate({ to: "/$slug/crm/deals/$id", params: { id: x.id } })}>{x.name}</Link>
                    <Text className="confire-crm-muted">{x.pipelineName}</Text>
                  </div>
                  <div className="confire-crm-tags">
                    <ObjectStatus state={x.stepDef && outcomeOf(x.stepDef) === "won" ? "Positive" : x.stepDef && outcomeOf(x.stepDef) === "lost" ? "Negative" : x.stalled ? "Critical" : "Information"}>
                      {x.stepDef ? stepWords([x.stepDef], x.step, t) : x.step}{x.stalled ? ` · ${t("CRM_STALLED")}` : ""}
                    </ObjectStatus>
                    {x.value != null ? <Text>{money(x.value, currency)}</Text> : null}
                  </div>
                </header>
              </article>
            ))}
            <div><Button icon="add" design="Transparent" onClick={() => setDealOpen(true)}>{t("CRM_NEW_DEAL")}</Button></div>
          </div>
        ),
      } : undefined} />
    {dealOpen && detail ? (
      <DealDialog open company={{ id: detail.company.id, name: detail.company.name }} onClose={() => setDealOpen(false)}
        onCreated={(dealId) => { setDealOpen(false); void navigate({ to: "/$slug/crm/deals/$id", params: { id: dealId } }); }} />
    ) : null}
    </>
  );
}
