import { quotationLink } from "../../../../features/docs/quotations/open.ts";
import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Button, ComboBox, ComboBoxItem, Dialog, Form, FormItem, Label, Link, MessageStrip, ObjectStatus, Text, ToolbarButton, ToolbarItem,
} from "@ui5/webcomponents-react";
import { dealStepLabel, outcomeOf, pipelineName } from "@confire/db/crm";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { EntityLink } from "@confire/ui/shell/EntityLink.tsx";
import { money } from "@confire/ui/format/money.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import type { Row, Section } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { client, meQuery, orpc, useCurrency } from "../../../../orpc.ts";
import { b1Label } from "../../../../features/docs/localize.ts";
import { quotationName } from "../../../../features/docs/quotations/name.ts";
import { ActivityComposer, ActivityTimeline, dateOnly, useCrmInvalidate, useT, type ActivityRow, type T } from "../../../../features/crm/shared.tsx";
import { DealMoveMenu, useMoveDeal } from "../../../../features/crm/DealBoard.tsx";
import { AfterCallActions } from "../../../../features/crm/Prospecting.tsx";

// One deal (CRM spec 2026-11-23 §5.3): its step on its pipeline with the step's criteria, its activities,
// and the quotations made for it — read, never written: their step as the app keeps it and their SAP and Beas
// documents (quotations.timeline.documents, as the quotation's own page reads them).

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
  { id: "quotations", label: t("CRM_QUOTATIONS") },
  { id: "activities", label: t("CRM_ACTIVITIES") },
];

function DealPage({ d }: { d: Detail }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const currency = useCurrency();
  const staff = useQuery(orpc.crm.staff.queryOptions());
  const sections = useMemo(() => sectionsOf(t, d, staff.data ?? []), [t("CRM_STEP"), d, staff.data]);
  const data = useMemo<Row>(() => ({
    name: d.deal.name, companyName: d.company.name, personId: d.deal.personId ?? "", assigneeId: d.deal.assigneeId ?? "", value: d.deal.value,
  }), [d]);
  const update = useMutation(orpc.crm.deals.update.mutationOptions());
  const move = useMoveDeal();
  // The quotations section's writes: their refusals are this page's messages.
  const unlink = useMutation(orpc.crm.deals.unlink.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_UNLINKED")); } }));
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
            {/* Also on the board's cards, outside a Toolbar: wrapped here, menu and all. */}
            <ToolbarItem>
              <DealMoveMenu steps={steps} current={d.deal.step} disabled={move.isPending} onMove={(to) => move.mutate({ id: d.deal.id, to })} />
            </ToolbarItem>
            <ToolbarButton design="Transparent" icon="delete" disabled={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: t("CRM_DELETE_DEAL"), message: t("CRM_DELETE_DEAL_MESSAGE", d.deal.name), actionText: t("CRM_DELETE"), destructive: true }))
                  remove.mutate({ id: d.deal.id });
              }} text={t("CRM_DELETE")} />
          </>
        ),
      }}
      breadcrumbs={[{ text: t("CRM_DEALS"), to: "/crm/deals" }, { text: d.company.name, to: `/crm/companies/${d.company.id}` }]}
      messages={[
        ...[move.error, remove.error].flatMap((e, i) => (e ? [{ id: `action:${i}`, type: "Negative" as const, text: e.message, group: t("CRM_STEP") }] : [])),
        ...[unlink.error].flatMap((e, i) => (e ? [{
          id: `quotations:${i}`, type: "Negative" as const, text: e.message, group: t("CRM_QUOTATIONS"), section: "quotations",
        }] : [])),
      ]}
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
        quotations: () => <DealQuotations d={d} unlink={unlink} />,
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

type Write<I> = { mutate: (input: I) => void; isPending: boolean };

/** The SAP quotations made for this deal, read live, where a portal request posted as one stands, and their
 *  documents; New quotation (SAP's create form for the deal's company, linked to the deal as it posts) and Link
 *  existing. Unlink's refusal is the page's message. */
function DealQuotations({ d, unlink }: {
  d: Detail; unlink: Write<{ id: string; docEntry: number }>;
}) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const me = useQuery(meQuery);
  const [linking, setLinking] = useState(false);
  return (
    <div className="confire-crm-people">
      {d.quotations.length === 0 ? <Text className="confire-crm-muted">{t("CRM_NO_QUOTATIONS")}</Text> : null}
      {d.quotations.map((c) => (
        <article key={c.docEntry} className="confire-crm-person">
          <header>
            <div>
              <Link onClick={() => void navigate(quotationLink(c))}>
                {quotationName(t, { DocNum: c.docNum ?? c.docEntry })}
              </Link>
              <Text className="confire-crm-muted">{c.cardName}</Text>
            </div>
            <div className="confire-crm-tags"><StepCell step={c.stepView ?? undefined} /></div>
            <Button design="Transparent" icon="disconnected" tooltip={t("CRM_UNLINK")} accessibleName={t("CRM_UNLINK")} disabled={unlink.isPending}
              onClick={() => unlink.mutate({ id: d.deal.id, docEntry: c.docEntry })} />
          </header>
          {me.data?.sapOptional ? null : <Documents docEntry={c.docEntry} />}
        </article>
      ))}
      <div className="confire-crm-tags">
        {me.data?.sapOptional ? null : (
          <Button icon="add" design="Transparent" onClick={() => void navigate({ to: "/$slug/$entity", params: { entity: "Quotations" }, hash: "create", search: { CardCode: d.company.cardCode, deal: d.deal.id } })}>{t("CRM_NEW_QUOTATION")}</Button>
        )}
        <Button icon="chain-link" design="Transparent" onClick={() => setLinking(true)}>{t("CRM_LINK_QUOTATION")}</Button>
      </div>
      {linking ? <LinkQuotationDialog dealId={d.deal.id} onClose={() => setLinking(false)} /> : null}
    </div>
  );
}

/** What SAP and Beas made of a quotation, live — a down agent costs these lines only. */
function Documents({ docEntry }: { docEntry: number }) {
  const t = useT();
  const docs = useQuery({ ...orpc.quotations.documents.queryOptions({ input: { docEntry } }), retry: false, staleTime: 60_000 });
  if (docs.error) return <Text className="confire-crm-muted">{t("CRM_DOCUMENTS_UNAVAILABLE")}</Text>;
  const quotations = docs.data?.quotations ?? [];
  if (!quotations.length) return null;
  return (
    <div className="confire-crm-channels">
      {quotations.flatMap((q) => [q.quotation, ...q.chain]).map((doc) => {
        const text = `${b1Label(doc.entity, t)} ${doc.docNum}`;
        return doc.entity === "Workorder" || doc.entity === "Reclamation"
          ? <Text key={`${doc.entity}:${doc.docEntry}`}>{text}</Text>
          : <EntityLink key={`${doc.entity}:${doc.docEntry}`} route={`/${doc.entity}`} target={String(doc.docEntry)}>{text}</EntityLink>;
      })}
    </div>
  );
}

function LinkQuotationDialog({ dealId, onClose }: { dealId: string; onClose: () => void }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const options = useQuery(orpc.crm.deals.linkable.queryOptions({ input: { search } }));
  const link = useMutation(orpc.crm.deals.link.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_LINKED")); onClose(); } }));
  return (
    <Dialog open headerText={t("CRM_LINK_QUOTATION")} onClose={onClose} style={{ width: "28rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={picked === null || link.isPending} onClick={() => link.mutate({ id: dealId, docEntry: picked! })}>{t("CRM_LINK")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{t("CRM_QUOTATION")}</Label>}>
          <ComboBox filter="None" loading={options.isFetching}
            value={(() => { const o = options.data?.find((x) => x.docEntry === picked); return o ? quotationName(t, { DocNum: o.docNum ?? o.docEntry }) : search; })()}
            onInput={(e) => { setSearch(e.target.value); setPicked(null); }}
            onSelectionChange={(e) => {
              const v = (e.detail.item as HTMLElement | null)?.dataset.docEntry;
              setPicked(v ? Number(v) : null);
            }}>
            {(options.data ?? []).map((o) => (
              <ComboBoxItem key={o.docEntry} data-doc-entry={o.docEntry} text={quotationName(t, { DocNum: o.docNum ?? o.docEntry })} additionalText={o.cardName ?? undefined} />
            ))}
          </ComboBox>
        </FormItem>
      </Form>
      <Text className="confire-crm-muted">{t("CRM_LINK_HINT")}</Text>
      {link.error ? <MessageStrip design="Negative" hideCloseButton>{link.error.message}</MessageStrip> : null}
    </Dialog>
  );
}
