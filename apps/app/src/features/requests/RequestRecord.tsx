import { useEffect, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ToolbarButton } from "@ui5/webcomponents-react";
import { lifecycleOf, REQUEST_STATUSES, requestStepView } from "@confire/db/lifecycle";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { errorBox, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { QuotationTimeline } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { client, orpc, useCurrency } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { requestName } from "../docs/quotations/name.ts";
import { RequestComposer } from "../docs/quotations/quotations.tsx";

// A posted request, staff side (spec 2026-12-11-no-quotation-table-design.md §4.5): where the customer's order stands
// — its status, the SAP quotation it was posted as (opened by DocEntry), what SAP made of it, its timeline — and the
// customer's answer to record while it is quoted. Opening it walks SAP once (requests.progress), off the page's path:
// the page reads again when the status moved. A submitted request is the create form instead (QuotationCreate).

const LC = lifecycleOf({ beas: true });

export function RequestRecord({ id }: { id: string }) {
  const view = useQuery(orpc.requests.get.queryOptions({ input: { id } }));
  if (view.error) return <PageError error={view.error} />;
  return view.data ? <Loaded id={id} view={view.data} /> : <ObjectPageSkeleton />;
}

type View = Awaited<ReturnType<typeof client.requests.get>>;

function Loaded({ id, view }: { id: string; view: View }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const currency = useCurrency();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const events = useQuery(orpc.requests.timeline.list.queryOptions({ input: { id } }));
  const posted = view.docEntry !== null;
  const docs = useQuery({ ...orpc.requests.documents.queryOptions({ input: { id } }), enabled: posted, retry: false, staleTime: 60_000 });
  // The walk on open: SAP's documents made since (in the SAP client, Beas) move it. Never the page's path.
  const progress = useQuery({ ...orpc.requests.progress.queryOptions({ input: { id } }), enabled: posted, retry: false, staleTime: 60_000 });
  useEffect(() => {
    if (!progress.data?.changed) return;
    for (const key of [orpc.requests.get.key(), orpc.requests.rows.key(), orpc.requests.timeline.key(), orpc.requests.documents.key()])
      void qc.invalidateQueries({ queryKey: key });
  }, [progress.data, qc]);
  const answer = useMutation(orpc.requests.answer.mutationOptions({
    onSuccess: () => void qc.invalidateQueries({ queryKey: orpc.requests.key() }),
    onError: (e) => void errorBox({ title: text("QUOTATION_ACTION_FAILED"), message: e.message }),
  }));
  const record = async (to: "accepted" | "declined") => {
    const label = stepLabel({ key: to }, (k) => ui.getText(k));
    const note = to === "declined"
      ? await promptNote({ title: text("QUOTATION_DECLINE_TITLE", label), actionText: label, message: text("QUOTATION_DECLINE_MESSAGE") })
      : undefined;
    if (note === null) return;
    await answer.mutateAsync({ id, to, ...(note ? { note } : {}) }).catch(() => undefined);
    toast(text("QUOTATION_TOAST_MOVED", label));
  };

  const data = useMemo<Row>(() => ({
    name: requestName(text, view.header), CardCode: view.header.CardCode ?? "", CardName: view.header.CardName ?? "",
    NumAtCard: view.header.NumAtCard ?? "", DocDate: view.header.DocDate ?? "", Status: view.status,
  }), [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections: Section[] = [
    { id: "timeline", label: text("QUOTATION_SECTION_TIMELINE") },
    {
      id: "general", label: text("ADMIN_SECTION_GENERAL"),
      fields: [
        { key: "CardCode", label: text("REQUEST_COL_CUSTOMER"), readonly: true },
        { key: "CardName", label: text("REQUEST_COL_NAME"), readonly: true },
        { key: "NumAtCard", label: text("REQUEST_COL_REFERENCE"), readonly: true },
        { key: "DocDate", label: text("REQUEST_COL_DATE"), type: "date", readonly: true },
      ],
    },
  ];
  const statusMapping = Object.fromEntries(REQUEST_STATUSES.map((s) => [s, { state: requestStepView(s).state, text: stepLabel({ key: s }, (k) => ui.getText(k)) }]));
  return (
    <ObjectPage entity="request" localViews readonly data={data} sections={sections} onSave={async () => {}}
      mode="tabs" tabFooters={{ timeline: <RequestComposer id={id} /> }}
      header={{
        titleField: "name", subtitleFields: ["CardName"],
        facets: [{ field: "Status", type: "status", label: text("REQUEST_COL_STATUS"), statusMapping }],
        actions: () => (
          <>
            {view.docEntry !== null ? (
              <ToolbarButton design="Transparent" icon="sales-quote" text={text("REQUEST_OPEN_QUOTATION")}
                onClick={() => void navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(view.docEntry) } })} />
            ) : null}
            {view.answers.map((to) => (
              <ToolbarButton key={to} design={to === "accepted" ? "Emphasized" : "Transparent"} disabled={answer.isPending}
                icon={to === "accepted" ? "accept" : "decline"} text={stepLabel({ key: to }, (k) => ui.getText(k))}
                onClick={() => void record(to)} />
            ))}
          </>
        ),
      }}
      sectionTemplates={{
        timeline: () => (
          <QuotationTimeline side="internal" currency={currency} lifecycle={LC} events={events.data?.events} loading={events.isPending}
            documents={posted ? docs.data : undefined} documentsError={docs.error}
            onOpenDocument={(entity, docEntry) => void navigate({ to: "/$slug/$entity/$key", params: { entity, key: String(docEntry) } })} />
        ),
      }}
      messages={progress.error ? [{ id: "progress", type: "Critical", text: text("BOARD_PROGRESS_FAILED"), detail: progress.error.message, group: text("QUOTATION_SECTION_TIMELINE") }] : []}
      breadcrumbs={[{ text: text("NAV_REQUESTS"), to: "/Requests" }]} />
  );
}
