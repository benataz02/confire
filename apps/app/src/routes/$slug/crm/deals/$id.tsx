import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Button, ComboBox, ComboBoxItem, Dialog, Form, FormItem, Input, Label, Link, MessageStrip, ObjectStatus, Option, Select, Text,
} from "@ui5/webcomponents-react";
import { lifecycleOf, stepColor, stepState } from "@confire/db/lifecycle";
import { dealStepLabel, outcomeOf, pipelineName } from "@confire/db/crm";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { confirm } from "@confire/ui/confirm.ts";
import { EntityLink } from "@confire/ui/EntityLink.tsx";
import { money } from "@confire/ui/money.ts";
import { toast } from "@confire/ui/toast.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import type { Row, Section } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { client, meQuery, orpc, useCurrency } from "../../../../orpc.ts";
import { b1Label } from "../../../../features/b1/localize.ts";
import { ActivityComposer, ActivityTimeline, dateOnly, useCrmInvalidate, useT, type ActivityRow, type T } from "../../../../components/crm/shared.tsx";
import { DealMoveMenu, useMoveDeal } from "../../../../components/crm/DealBoard.tsx";
import { AfterCallActions } from "../../../../components/crm/Prospecting.tsx";
import "../../../../components/crm/crm.css";

// One deal (CRM spec 2026-11-23 §5.3): its step on its pipeline with the step's criteria, its activities,
// and the configurations made for it — read, never written: their step as the app keeps it and their SAP
// and Beas documents (timeline.documents, as the configuration's own page reads them).

export const Route = createFileRoute("/$slug/crm/deals/$id")({
  head: () => title(headT("CRM_DEAL")),
  component: function DealRoute() {
    const { id } = Route.useParams();
    return <Loaded key={id} id={id} />;
  },
});

type Detail = Awaited<ReturnType<typeof client.crm.deals.get>>;

function Loaded({ id }: { id: string }) {
  const q = useQuery(orpc.crm.deals.get.queryOptions({ input: { id } }));
  if (q.error) return <PageError error={q.error} />;
  return q.data ? <DealPage d={q.data} /> : <ObjectPageSkeleton />;
}

const sectionsOf = (t: T, d: Detail, staff: { userId: string; name: string }[]): Section[] => [
  { id: "step", label: t("CRM_STEP") },
  {
    id: "general", label: t("CRM_SECTION_GENERAL"),
    fields: [
      { key: "name", label: t("CRM_DEAL_NAME"), required: true, validators: { maxLength: 200 } },
      { key: "companyName", label: t("CRM_COMPANY"), readonly: true },
      { key: "personId", label: t("CRM_CONTACT"), options: d.people.map((p) => ({ value: p.id, label: p.title ? `${p.name} · ${p.title}` : p.name })) },
      { key: "assigneeId", label: t("CRM_ASSIGNEE"), options: staff.map((s) => ({ value: s.userId, label: s.name })) },
      { key: "value", label: t("CRM_VALUE"), type: "number", validators: { min: 0 } },
    ],
  },
  { id: "configurations", label: t("CRM_CONFIGURATIONS") },
  { id: "activities", label: t("CRM_ACTIVITIES") },
];

function DealPage({ d }: { d: Detail }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const currency = useCurrency();
  const staff = useQuery(orpc.requests.assignable.queryOptions());
  const sections = useMemo(() => sectionsOf(t, d, staff.data ?? []), [t("CRM_STEP"), d, staff.data]);
  const data = useMemo<Row>(() => ({
    name: d.deal.name, companyName: d.company.name, personId: d.deal.personId ?? "", assigneeId: d.deal.assigneeId ?? "", value: d.deal.value,
  }), [d]);
  const update = useMutation(orpc.crm.deals.update.mutationOptions());
  const move = useMoveDeal();
  const remove = useMutation(orpc.crm.deals.remove.mutationOptions({
    onSuccess: () => { invalidate(); toast(t("CRM_DEAL_DELETED")); void navigate({ to: "/$slug/crm/deals", ignoreBlocker: true }); },
  }));
  const steps = d.pipeline.steps;
  const step = steps.find((s) => s.key === d.deal.step);

  return (
    <ObjectPage entity="crm:deal" localViews data={data} sections={sections} lockedFields={["companyName"]} alwaysEdit
      onLeave={() => navigate({ to: "/$slug/crm/deals" })}
      onSave={async (diff) => {
        await update.mutateAsync({
          id: d.deal.id,
          ...("name" in diff ? { name: String(diff.name) } : {}),
          ...("personId" in diff ? { personId: diff.personId ? String(diff.personId) : null } : {}),
          ...("assigneeId" in diff ? { assigneeId: diff.assigneeId ? String(diff.assigneeId) : null } : {}),
          ...("value" in diff ? { value: diff.value == null ? null : Number(diff.value) } : {}),
        });
        invalidate();
        toast(t("CRM_SAVED"));
      }}
      header={{
        titleField: "name",
        subtitleFields: ["companyName"],
        actions: () => (
          <>
            <DealMoveMenu steps={steps} current={d.deal.step} disabled={move.isPending} onMove={(to) => move.mutate({ id: d.deal.id, to })} />
            <Button design="Transparent" icon="delete" disabled={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: t("CRM_DELETE_DEAL"), message: t("CRM_DELETE_DEAL_MESSAGE", d.deal.name), actionText: t("CRM_DELETE"), destructive: true }))
                  remove.mutate({ id: d.deal.id });
              }}>{t("CRM_DELETE")}</Button>
          </>
        ),
      }}
      breadcrumbs={[{ text: t("CRM_DEALS"), to: "/crm/deals" }, { text: d.company.name, to: `/crm/companies/${d.company.id}` }]}
      messages={[move.error, remove.error].flatMap((e, i) => (e ? [{ id: `action:${i}`, type: "Negative" as const, text: e.message, group: t("CRM_STEP") }] : []))}
      fieldTemplates={{
        companyName: () => <Link onClick={() => void navigate({ to: "/$slug/crm/companies/$id", params: { id: d.company.id } })}>{d.company.name}</Link>,
      }}
      sectionTemplates={{
        step: () => (
          <div className="confire-crm-people">
            <div className="confire-crm-tags" style={{ alignItems: "center", gap: "0.75rem" }}>
              <ObjectStatus inverted state={step && outcomeOf(step) === "won" ? "Positive" : step && outcomeOf(step) === "lost" ? "Negative" : d.deal.stalled ? "Critical" : "Information"}>
                {step ? dealStepLabel(step, t) : d.deal.step}
              </ObjectStatus>
              <Text className="confire-crm-muted">
                {t("CRM_IN_STEP_SINCE", dateOnly(d.deal.stepAt))}
                {step?.stallDays ? ` · ${t("CRM_STALL_AFTER", String(step.stallDays))}` : ""}
                {` · ${pipelineName(d.pipeline.name, t)}`}
              </Text>
              {d.deal.stalled ? <ObjectStatus state="Critical" showDefaultIcon>{t("CRM_STALLED")}</ObjectStatus> : null}
              {d.deal.value != null ? <Text style={{ fontVariantNumeric: "tabular-nums" }}>{money(d.deal.value, currency)}</Text> : null}
            </div>
            {d.deal.qualification.problem || d.deal.qualification.decider || d.deal.qualification.timeline ? (
              <dl className="confire-crm-facts">
                {(["problem", "decider", "timeline"] as const).filter((k) => d.deal.qualification[k]).map((k) => (
                  <div key={k} style={{ display: "contents" }}><dt>{t(`CRM_QUAL_${k.toUpperCase()}`)}</dt><dd>{d.deal.qualification[k]}</dd></div>
                ))}
              </dl>
            ) : null}
            {step?.criteria?.length ? (
              <div>
                <h3 className="confire-crm-section-title">{t("CRM_PASSED_WHEN")}</h3>
                <ul style={{ margin: 0, paddingInlineStart: "1.25rem" }}>{step.criteria.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            ) : null}
          </div>
        ),
        configurations: () => <DealConfigurations d={d} />,
        activities: () => (
          <>
            <ActivityComposer companyId={d.company.id} dealId={d.deal.id} people={d.people} />
            <ActivityTimeline rows={d.activities as ActivityRow[]} steps={steps}
              actions={(a) => <AfterCallActions row={a} companyId={d.company.id} people={d.people} deal={{ id: d.deal.id, qualification: d.deal.qualification }} />} />
          </>
        ),
      }} />
  );
}

/** The configurations made for this deal, their steps and documents; New configuration and Link existing. */
function DealConfigurations({ d }: { d: Detail }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const me = useQuery(meQuery);
  const [adding, setAdding] = useState<"new" | "link" | null>(null);
  const unlink = useMutation(orpc.crm.deals.unlink.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_UNLINKED")); } }));
  return (
    <div className="confire-crm-people">
      {unlink.error ? <MessageStrip design="Negative" hideCloseButton>{unlink.error.message}</MessageStrip> : null}
      {d.configurations.length === 0 ? <Text className="confire-crm-muted">{t("CRM_NO_CONFIGURATIONS")}</Text> : null}
      {d.configurations.map((c) => (
        <article key={c.id} className="confire-crm-person">
          <header>
            <div>
              <Link onClick={() => void navigate({ to: "/$slug/configurations/$id", params: { id: c.id } })}>{c.name}</Link>
              <Text className="confire-crm-muted">{c.modelName}</Text>
            </div>
            <div className="confire-crm-tags">
              <StepCell step={{ key: c.step, state: stepState(lifecycleOf(c.portal, { beas: true }), c.step), color: stepColor(c.step) }} />
            </div>
            <Button design="Transparent" icon="disconnected" tooltip={t("CRM_UNLINK")} accessibleName={t("CRM_UNLINK")} disabled={unlink.isPending}
              onClick={() => unlink.mutate({ id: d.deal.id, configurationId: c.id })} />
          </header>
          {me.data?.sapOptional ? null : <Documents configId={c.id} />}
        </article>
      ))}
      <div className="confire-crm-tags">
        {me.data?.sapOptional ? null : <Button icon="add" design="Transparent" onClick={() => setAdding("new")}>{t("CRM_NEW_CONFIGURATION")}</Button>}
        <Button icon="chain-link" design="Transparent" onClick={() => setAdding("link")}>{t("CRM_LINK_CONFIGURATION")}</Button>
      </div>
      {adding === "new" ? <NewConfigurationDialog dealId={d.deal.id} defaultName={d.deal.name} onClose={() => setAdding(null)} /> : null}
      {adding === "link" ? <LinkConfigurationDialog dealId={d.deal.id} onClose={() => setAdding(null)} /> : null}
    </div>
  );
}

/** What SAP and Beas made of a configuration's quotations, live — a down agent costs these lines only. */
function Documents({ configId }: { configId: string }) {
  const t = useT();
  const docs = useQuery({ ...orpc.timeline.documents.queryOptions({ input: { configId } }), retry: false, staleTime: 60_000 });
  if (docs.error) return <Text className="confire-crm-muted">{t("CRM_DOCUMENTS_UNAVAILABLE")}</Text>;
  const quotations = docs.data?.quotations ?? [];
  if (!quotations.length) return null;
  return (
    <div className="confire-crm-channels">
      {quotations.flatMap((q) => [q.quotation, ...q.chain]).map((doc) => {
        const text = `${b1Label(doc.entity, t)} ${doc.docNum}`;
        return doc.entity === "Workorder" || doc.entity === "Reclamation"
          ? <Text key={`${doc.entity}:${doc.docEntry}`}>{text}</Text>
          : <EntityLink key={`${doc.entity}:${doc.docEntry}`} route={`/b1/${doc.entity}`} target={String(doc.docEntry)}>{text}</EntityLink>;
      })}
    </div>
  );
}

function NewConfigurationDialog({ dealId, defaultName, onClose }: { dealId: string; defaultName: string; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const models = useQuery(orpc.configs.models.queryOptions());
  const [modelId, setModelId] = useState("");
  const [name, setName] = useState(defaultName);
  const create = useMutation(orpc.crm.deals.newConfiguration.mutationOptions({
    onSuccess: (r) => { invalidate(); onClose(); void navigate({ to: "/$slug/configurations/$id", params: { id: r.id } }); },
  }));
  const chosen = modelId || models.data?.[0]?.id || "";
  return (
    <Dialog open headerText={t("CRM_NEW_CONFIGURATION")} onClose={onClose} style={{ width: "28rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={!chosen || !name.trim() || create.isPending}
            onClick={() => create.mutate({ id: dealId, modelId: chosen, name })}>{t("CRM_CREATE")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      {models.data?.length === 0 ? <MessageStrip design="Information" hideCloseButton>{t("CONFIG_NO_MODELS")}</MessageStrip> : null}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{t("CRM_MODEL")}</Label>}>
          <Select onChange={(e) => setModelId(e.detail.selectedOption.dataset.id ?? "")}>
            {(models.data ?? []).map((m) => <Option key={m.id} data-id={m.id} selected={chosen === m.id}>{m.name}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label required>{t("CRM_NAME")}</Label>}>
          <Input value={name} maxlength={200} onInput={(e) => setName(e.target.value)} />
        </FormItem>
      </Form>
      {create.error ? <MessageStrip design="Negative" hideCloseButton>{create.error.message}</MessageStrip> : null}
    </Dialog>
  );
}

function LinkConfigurationDialog({ dealId, onClose }: { dealId: string; onClose: () => void }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState("");
  const options = useQuery(orpc.crm.deals.linkable.queryOptions({ input: { search } }));
  const link = useMutation(orpc.crm.deals.link.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_LINKED")); onClose(); } }));
  return (
    <Dialog open headerText={t("CRM_LINK_CONFIGURATION")} onClose={onClose} style={{ width: "28rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={!picked || link.isPending} onClick={() => link.mutate({ id: dealId, configurationId: picked })}>{t("CRM_LINK")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{t("CRM_CONFIGURATION")}</Label>}>
          <ComboBox filter="None" loading={options.isFetching} value={options.data?.find((o) => o.id === picked)?.name ?? search}
            onInput={(e) => { setSearch(e.target.value); setPicked(""); }}
            onSelectionChange={(e) => setPicked((e.detail.item as HTMLElement | null)?.dataset.id ?? "")}>
            {(options.data ?? []).map((o) => <ComboBoxItem key={o.id} data-id={o.id} text={o.name} additionalText={o.modelName} />)}
          </ComboBox>
        </FormItem>
      </Form>
      <Text className="confire-crm-muted">{t("CRM_LINK_HINT")}</Text>
      {link.error ? <MessageStrip design="Negative" hideCloseButton>{link.error.message}</MessageStrip> : null}
    </Dialog>
  );
}
