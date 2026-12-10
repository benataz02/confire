import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, ToolbarButton } from "@ui5/webcomponents-react";
import { lifecycleOf } from "@confire/db/lifecycle";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { EditGrid } from "@confire/ui/list-report/EditGrid.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { QuotationTimeline, TimelineComposer, timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm, errorBox, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { FormField, HeaderConfig, ListColumn, Row, Section } from "@confire/ui/types.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { OrderedBeforeDialog } from "./OrderedBeforeDialog.tsx";
import { lineInvalid, patchInput, quotationTitle, requestTitle, rightsOf } from "./quotation.ts";

// One of the company's requests or quotations (requests spec 2026-12-08, quotations spec §5.7, configure-lines spec
// §5.8): the same object page as the staff app's — the header, then the timeline and the document (its general and its
// lines on the standard grid) as tabs. A request (`requests.get`), not yet sent, is the customer's to edit (the reference, the comments and the
// lines: items it ordered before, and the supplier's published products configured on their item — Configure), then
// Submit; a sent one waits for the supplier (Withdraw while nothing has happened). A quotation (`quotations.get`, by
// DocEntry) is SAP's, read-only with SAP's prices: one posted from the customer's request is accepted or declined,
// once quoted. Nothing here writes to SAP.

export type Ref = { requestId: string } | { docEntry: number };
type View = Awaited<ReturnType<typeof client.requests.get>> | Awaited<ReturnType<typeof client.quotations.get>>;
type T = (key: string, ...args: string[]) => string;

export function QuotationPage({ quotation }: { quotation: Ref }) {
  const i18n = useI18n();
  const t: T = (k, ...a) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const requestId = "requestId" in quotation ? quotation.requestId : null;
  const docEntry = "docEntry" in quotation ? quotation.docEntry : 0;
  const rq = useQuery({ ...orpc.requests.get.queryOptions({ input: { id: requestId ?? "" } }), enabled: !!requestId });
  const pq = useQuery({ ...orpc.quotations.get.queryOptions({ input: { docEntry } }), enabled: !requestId });
  const q = requestId ? rq : pq;
  const v: View | undefined = requestId ? rq.data : pq.data;
  // SAP, off the page's path: an order, delivery or invoice moves the step on, then the page redraws.
  const progress = useQuery({ ...orpc.quotations.progress.queryOptions({ input: { docEntry } }), enabled: !requestId, retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: orpc.quotations.get.key() }); }, [progress.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };

  if (q.isPending) return <ObjectPageSkeleton />;
  if (q.error || !v) return <PageError error={q.error ?? new Error(t("PORTAL_NOT_FOUND"))} />;
  const rights = rightsOf(me.company.role, v.posted ? { moves: v.moves } : v);
  // A new form per state: sending, withdrawing or posting changes what the page may do, so the form starts over.
  return <QuotationForm key={`${v.posted ? "posted" : v.status}:${rights.edit}`} v={v} quotation={quotation} me={me} rights={rights} t={t} />;
}

function QuotationForm({ v, quotation, me, rights, t }: {
  v: View; quotation: Ref; me: Me & { company: NonNullable<Me["company"]> }; rights: ReturnType<typeof rightsOf>; t: T;
}) {
  const ui = useUiI18n();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const supplier = me.tenant.name;
  const currency = v.header.DocCurrency || me.currency || undefined;
  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: orpc.requests.key() }), qc.invalidateQueries({ queryKey: orpc.quotations.key() }),
  ]);
  const lifecycle = useMemo(() => lifecycleOf({ beas: true }), []);
  // A request is named by the customer's reference (mandatory); "New request" until it has one.
  const title = v.posted ? quotationTitle(t, { DocNum: v.docNum }) : requestTitle(t, v.header);
  const list = v.posted ? "/$slug/Quotations" : "/$slug/Requests";

  // `updatedAt` and the lines ride on the record: Save reads them off its baseline, the read the edits began on.
  const rowOf = (x: View): Row => ({ ...x.header, Title: title, Step: x.stepView.key, lines: x.lines, updatedAt: x.updatedAt });
  const data = useMemo<Row>(() => rowOf(v), [v]); // eslint-disable-line react-hooks/exhaustive-deps
  // A request has no history until it is sent; then the timeline is the first tab, the document the second.
  const history = v.posted || v.status !== "private";
  const sections = useMemo(() => sectionsOf(t, v.header, rights.edit, history), [v.header, rights.edit, history]); // eslint-disable-line react-hooks/exhaustive-deps

  const record = useObjectRecord({
    data, sections, alwaysEdit: rights.edit, readonly: !rights.edit,
    validate: (r) => ({
      ...(String(r.NumAtCard ?? "").trim() ? {} : { fields: { NumAtCard: ui.getText("UI_ENTER_VALUE") } }),
      ...((r.lines as Row[]).some(lineInvalid)
        ? { other: [{ id: "lines", text: t("PORTAL_LINES_INVALID"), detail: t("PORTAL_LINES_INVALID_DETAIL"), section: "lines" }] }
        : {}),
    }),
    onSave: async (diff, { formData, baseline }) => {
      await client.requests.patch(patchInput(v.id!, diff, formData, baseline));
      toast(t("PORTAL_TOAST_SAVED"));
      await invalidate();
      // The record as stored is the next edit's baseline (its new updatedAt), not what was sent.
      const fresh = qc.getQueryData(orpc.requests.get.queryKey({ input: { id: v.id! } }));
      return fresh ? rowOf(fresh) : undefined;
    },
    onLeave: () => navigate({ to: list }),
  });
  const rows = record.formData.lines as Row[];
  /** Configure or a send writes the quotation at once: unsaved edits would then be a stale save. */
  const guarded = (run: () => unknown) => (record.dirty ? toast(t("PORTAL_SAVE_FIRST")) : run());

  // --- the actions ----------------------------------------------------------------------------------------
  const done = (msg: string) => () => { void invalidate(); toast(msg); };
  const submit = useMutation(orpc.requests.submit.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_SUBMITTED", supplier)) }));
  const withdraw = useMutation(orpc.requests.withdraw.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_WITHDRAWN")) }));
  const answer = useMutation(orpc.quotations.answer.mutationOptions());
  const remove = useMutation(orpc.requests.remove.mutationOptions({
    onSuccess: () => { void invalidate(); toast(t("PORTAL_TOAST_DELETED")); void navigate({ to: "/$slug/Requests", ignoreBlocker: true }); },
  }));
  const openConfig = (cid: string) => void navigate({ to: "/$slug/configurations/$cid", params: { cid } });
  const configure = useMutation(orpc.requests.configure.mutationOptions({ onSuccess: (r) => { void invalidate(); openConfig(r.configId); } }));
  const acting = submit.isPending || withdraw.isPending || answer.isPending || remove.isPending || configure.isPending;
  const [dialog, setDialog] = useState(false);
  // Configured products need the Configurator besides the Portal (spec §5.9).
  const models = useQuery({ ...orpc.models.list.queryOptions(), enabled: me.configurator });
  const expectUpdatedAt = () => new Date(String(record.baseline?.updatedAt ?? v.updatedAt));
  const docEntry = v.posted ? v.docEntry : null;
  /** Configure (§5.3): the lines picked, together; one configured line opens; none asks for a product. */
  const configureLines = (positions: number[]) => guarded(() => {
    const tags = [...new Set(positions.map((p) => rows[p]?.U_CF_Config).filter(Boolean))] as string[];
    if (positions.length && tags.length === 1 && positions.every((p) => rows[p]?.U_CF_Config === tags[0])) return openConfig(tags[0]!);
    if (!positions.length) return setDialog(true);
    configure.mutate({ id: v.id!, expectUpdatedAt: expectUpdatedAt(), lines: positions });
  });
  const lineColumns = useMemo<ListColumn[]>(() => {
    const edit = rights.edit;
    return [
      { key: "ItemCode", label: t("PORTAL_ITEM"), width: 160, readonly: true, metaEditable: false },
      { key: "ItemDescription", label: t("PORTAL_DESCRIPTION"), maxLength: 100, metaEditable: edit },
      { key: "Quantity", label: t("PORTAL_QUANTITY"), type: "number", width: 110, required: true, metaEditable: edit },
      { key: "Width1", label: t("PORTAL_WIDTH"), type: "number", width: 110, metaEditable: edit },
      { key: "Lengh1", label: t("PORTAL_LENGTH"), type: "number", width: 110, metaEditable: edit },
      { key: "WarehouseCode", label: t("PORTAL_WAREHOUSE"), width: 120, maxLength: 8, metaEditable: edit },
      // SAP's once posted; an indicative product's while drafting: read, never written.
      { key: "UnitPrice", label: t("PORTAL_UNIT_PRICE"), type: "number", width: 130, readonly: true },
      ...(v.posted ? [{ key: "LineTotal", label: t("PORTAL_TOTAL"), type: "number" as const, width: 130, readonly: true }] : []),
    ];
  }, [rights.edit, v.posted]); // eslint-disable-line react-hooks/exhaustive-deps

  const reply = async (accept: boolean) => {
    const note = accept
      ? await promptNote({ title: t("PORTAL_ACCEPT_QUOTE"), actionText: t("PORTAL_ACCEPT"), message: t("PORTAL_ACCEPT_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") })
      : await promptNote({ title: t("PORTAL_DECLINE_QUOTE"), actionText: t("PORTAL_DECLINE"), message: t("PORTAL_DECLINE_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") });
    if (note === null) return;
    answer.mutate({ id: v.id!, accept, ...(note ? { note } : {}) },
      { onSuccess: done(t(accept ? "PORTAL_TOAST_QUOTE_ACCEPTED" : "PORTAL_TOAST_QUOTE_DECLINED", supplier)) });
  };

  // --- the timeline ---------------------------------------------------------------------------------------
  const requestEvents = useQuery({ ...orpc.requests.timeline.list.queryOptions({ input: { id: v.id ?? "" } }), enabled: !v.posted });
  const quotationEvents = useQuery({ ...orpc.quotations.timeline.list.queryOptions({ input: { docEntry: docEntry ?? 0 } }), enabled: v.posted });
  const events = v.posted ? quotationEvents : requestEvents;
  // Live SAP, so it may fail on its own without taking the events with it.
  const documents = useQuery({ ...orpc.quotations.timeline.documents.queryOptions({ input: { docEntry: docEntry ?? 0 } }), enabled: v.posted, retry: false });
  const comment = (note: string) => (docEntry !== null ? client.quotations.timeline.comment({ docEntry, note }) : client.requests.timeline.comment({ id: v.id!, note }))
    .then(() => void invalidate());
  const [postError, setPostError] = useState<string | null>(null);

  const actionError = submit.error ?? withdraw.error ?? answer.error ?? remove.error ?? configure.error;
  const messages: PageMessage[] = [
    ...(actionError ? [{ id: "action", type: "Negative" as const, text: t("PORTAL_CHANGE_FAILED"), detail: actionError.message, group: title }] : []),
    ...timelineMessages({ readError: events.error, postError, group: t("PORTAL_TIMELINE"), section: "timeline" }, (k) => ui.getText(k)),
  ];
  // The messages button only while it edits: outside, a failure is a message box, once per new one.
  const quiet = !record.isEditMode;
  const failures = messages.map((m) => `${m.text}\n${m.detail ?? ""}`).join("\n\n");
  useEffect(() => {
    if (quiet) for (const m of messages) void errorBox({ title: m.text, message: m.detail ?? "" });
  }, [quiet, failures]); // eslint-disable-line react-hooks/exhaustive-deps
  const slide = record.isEditMode ? "confire-slide-down" : undefined;

  // Send, in the footer: alone while nothing is unsaved, else Save's "Save and send".
  const unnamed = !String(record.formData.NumAtCard ?? "").trim();
  const send = rights.submit ? {
    text: t("PORTAL_SEND"), saveText: t("PORTAL_SAVE_AND_SEND"), disabled: acting || !rows.length || unnamed,
    tooltip: !rows.length ? t("PORTAL_SUBMIT_EMPTY") : unnamed ? t("PORTAL_REF_FIRST") : undefined,
    // The draft as read when editing began, or as this Save stored it: a change made since is refused, never sent unseen.
    run: () => submit.mutate({
      id: v.id!,
      expectUpdatedAt: new Date(String(qc.getQueryData(orpc.requests.get.queryKey({ input: { id: v.id! } }))?.updatedAt ?? expectUpdatedAt())),
    }),
  } : undefined;

  const step = v.stepView;
  const header: HeaderConfig = {
    // A request's title is its reference as typed (documents.tsx' titleField + createTitle).
    titleField: v.posted ? "Title" : "NumAtCard",
    createTitle: t("PORTAL_HOME_NEW_REQUEST"),
    subtitleFields: v.posted ? ["NumAtCard"] : [],
    facets: [
      { field: "Step", type: "status", label: t("PORTAL_STATUS"), statusMapping: { [step.key]: { state: step.state, text: stepLabel(step, (k) => ui.getText(k)) } } },
      // A request's form carries its dates while it edits; outside edit mode they are the header's. A facet with no value is not drawn.
      ...(v.posted || !record.isEditMode ? [
        ...(v.posted ? [] : [{ field: "DocDate", type: "date" as const, label: t("PORTAL_DATE") }]),
        { field: "DocDueDate", type: "date" as const, label: t("PORTAL_VALID_UNTIL") },
      ] : []),
      ...(v.posted && v.header.DocTotal !== undefined ? [{ field: "DocTotal", type: "numeric" as const, label: t("PORTAL_TOTAL"), unitField: "DocCurrency" }] : []),
    ],
    actions: () => (
      <>
        {rights.withdraw ? (
          <ToolbarButton design="Transparent" icon="undo" disabled={acting} onClick={() => withdraw.mutate({ id: v.id! })} text={t("PORTAL_WITHDRAW")} />
        ) : null}
        {docEntry ? <PrintActions entity="Quotations" docEntry={docEntry} /> : null}
        {rights.remove ? (
          <ToolbarButton design="Transparent" icon="delete" disabled={acting}
            onClick={async () => {
              if (await confirm({ title: t("PORTAL_DELETE_REQUEST"), message: t("PORTAL_DELETE_REQUEST_MESSAGE", title), actionText: t("PORTAL_DELETE"), destructive: true }))
                remove.mutate({ id: v.id! });
            }} text={t("PORTAL_DELETE")} />
        ) : null}
      </>
    ),
  };

  return (
    <>
      <ObjectPage record={record} entity="portal:quotations" header={header} messages={messages} noMessages={quiet} next={send}
        mode="tabs" groups={[{ id: "document", label: t(v.posted ? "PORTAL_QUOTATION" : "PORTAL_REQUEST"), sections: ["general", "lines"] }]}
        breadcrumbs={[v.posted ? { text: t("PORTAL_QUOTATIONS"), to: "/Quotations" } : { text: t("PORTAL_REQUESTS"), to: "/Requests" }]}
        sectionTemplates={{
          general: (ctx) => <div className={slide}>{ctx.content}</div>,
          lines: (ctx) => (
            // No price is typed on the portal; SAP's show once posted, an indicative product's while drafting.
            <div className={slide}>
              <GridForm name={t("PORTAL_LINES")}>
                <EditGrid title={t("PORTAL_LINES")} table="lines" columns={lineColumns} rows={ctx.formData.lines as Row[]}
                  readOnly={!ctx.isEditMode} fixedRows
                  onChange={(l) => ctx.updateField("lines", l)}
                  toolbarActions={ctx.isEditMode ? (sel) => (
                    <>
                      <ToolbarButton design="Transparent" icon="add" onClick={() => setDialog(true)} text={t("PORTAL_ADD_LINE")} />
                      {me.configurator ? (
                        <ToolbarButton design="Transparent" icon="settings" disabled={acting}
                          onClick={() => configureLines(sel.rows.map((r) => r["#i"] as number).sort((a, b) => a - b))} text={t("PORTAL_CONFIGURE")} />
                      ) : null}
                    </>
                  ) : undefined} />
              </GridForm>
            </div>
          ),
          timeline: () => (
            <QuotationTimeline side="external" currency={currency} lifecycle={lifecycle}
              events={events.data?.events} loading={events.isPending}
              documents={documents.data} documentsError={documents.error as Error | null} canPreview
              onOpenDocument={(entity, key) => void (entity === "Quotations"
                ? navigate({ to: "/$slug/Quotations/$docEntry", params: { docEntry: String(key) } })
                : navigate({ to: "/$slug/docs/$entity/$key", params: { entity, key: String(key) } }))} />
          ),
        }}
        tabFooters={{
          // The answer to a quoted quotation, under the document it answers.
          ...(rights.answer ? {
            document: (
              <Bar design="FloatingFooter" endContent={<>
                <Button design="Emphasized" disabled={acting} onClick={() => void reply(true)}>{t("PORTAL_ACCEPT_QUOTE")}</Button>
                <Button design="Negative" disabled={acting} onClick={() => void reply(false)}>{t("PORTAL_DECLINE_QUOTE")}</Button>
              </>} />
            ),
          } : {}),
          // Every seat comments; buyers and owners attach files, on a request or a quotation Confire has a side of.
          // ponytail: no upload on a SAP-made quotation before its first comment; upload by DocEntry if missed.
          timeline: (
            <TimelineComposer side="external" floating onError={setPostError} onComment={comment}
              onUpload={rights.upload && v.id ? (file) => uploadFile(v.posted ? { quotationId: v.id! } : { requestId: v.id! }, file).then(() => invalidate()) : undefined} />
          ),
        }} />
      {dialog ? (
        <OrderedBeforeDialog models={me.configurator ? models.data ?? [] : []} onClose={() => setDialog(false)}
          onAdd={(item) => {
            setDialog(false);
            record.update((r) => ({ ...r, lines: [...(r.lines as Row[]), item] }));
          }}
          onModel={(modelId) => {
            setDialog(false);
            guarded(() => configure.mutate({ id: v.id!, expectUpdatedAt: expectUpdatedAt(), modelId }));
          }} />
      ) : null}
    </>
  );
}

/** The header the customer reads: what the view carries (a quotation's, cut to the supplier's portal fields), plus
 *  its reference and comments while it edits its own request. */
function sectionsOf(t: T, h: View["header"], edit: boolean, history: boolean): Section[] {
  const fields: (FormField & { show: boolean })[] = [
    { key: "DocDate", label: t("PORTAL_DATE"), type: "date", readonly: true, show: !!h.DocDate },
    { key: "DocDueDate", label: t("PORTAL_VALID_UNTIL"), type: "date", readonly: true, show: !!h.DocDueDate },
    { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF"), type: "string", readonly: !edit, required: edit, validators: { maxLength: 100 }, controlType: "input", show: edit || "NumAtCard" in h },
    { key: "Comments", label: t("PORTAL_COMMENTS"), type: "string", readonly: !edit, validators: { maxLength: 254 }, controlType: "textarea", wide: true, show: edit || "Comments" in h },
  ];
  // Templates: the conversation, and the lines.
  return [
    ...(history ? [{ id: "timeline", label: t("PORTAL_TIMELINE") }] : []),
    { id: "general", label: t("PORTAL_GENERAL"), fields: fields.filter((f) => f.show).map(({ show: _, ...f }) => f) },
    { id: "lines", label: t("PORTAL_LINES") },
  ];
}
