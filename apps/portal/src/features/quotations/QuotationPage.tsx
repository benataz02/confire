import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, ToolbarButton } from "@ui5/webcomponents-react";
import { lifecycleOf, requestStepView } from "@confire/db/lifecycle";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { ConfigOverlay, Configure, useConfigOverlay, type ConfigureApi } from "@confire/ui/configurator/Configure.tsx";
import { dropForm, loadForm, saveForm } from "@confire/ui/configurator/lines.ts";
import { QuotationTimeline, TimelineComposer, timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm, errorBox, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { CflDialogConfig, FormField, HeaderConfig, ListColumn, Row, Section } from "@confire/ui/types.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { createInput, lineInvalid, patchInput, requestLine, requestTitle, rightsOf } from "../requests/request.ts";
import { quotationTitle } from "./quotation.ts";
import { BlockPage } from "./BlockPage.tsx";

// One of the company's requests or SAP quotations (requests spec 2026-12-08, configure-lines spec §5.8,
// no-quotation-table spec §4.5): the same object page as the staff app's — the header, then the timeline and the
// document (its general and its lines on the standard grid) as tabs. A new request (`/Requests#create`) is this form
// in create mode, as the staff app's create forms are: nothing is stored until its Save (`requests.create`), which
// opens the request. A request (`requests.get`), a draft, is the customer's to edit (the reference, the comments and
// the lines: Add line, then an item it was quoted or bought before; Configure, as on the staff app's quotation forms,
// for one of the supplier's published products, its configurator drawn over the form: Configure.tsx), then Submit; a
// sent one waits for the supplier (Withdraw while nothing has happened). Once quoted, its document is SAP's quotation,
// read live (`quotations.get`, its own CardCode fence), its timeline SAP's documents too, and the customer accepts or
// declines it; opening it walks SAP once (`requests.progress`). A quotation by DocEntry (`/Quotations/<DocEntry>`) is
// SAP's, read-only; one posted from the company's request opens that request. Nothing here writes to SAP.

export type Ref = { requestId: string } | { docEntry: number } | { new: true };
type RequestView = Awaited<ReturnType<typeof client.requests.get>>;
type SapView = Awaited<ReturnType<typeof client.quotations.get>>;
/** What the document tab shows: the request's own, or SAP's quotation. */
type Doc = RequestView | SapView;
type T = (key: string, ...args: string[]) => string;

/** A new request's form before its Save: the customer's to fill; the rest of its header is the server's then. */
const NEW_REQUEST: RequestView = {
  id: "", posted: false, docEntry: null, status: "draft", stepView: requestStepView("draft"), header: {}, lines: [], updatedAt: "",
  canEdit: true, canSubmit: false, canWithdraw: false, canDecline: false, answers: [],
};

/** Configure's procedures, the customer's: a line as the request stores it (no price a read put on it). */
const customerConfigure = (models: () => Promise<{ id: string; name: string; quoteItemCode: string }[]>): ConfigureApi => ({
  models,
  create: (i) => client.blocks.create({ modelId: i.modelId, ...(i.lines ? { lines: i.lines.map(requestLine) } : {}) }),
  calculate: (i) => client.blocks.calculate({ id: i.id, lines: i.lines.map(requestLine) }),
});

/** `form`, `config`: the form kept while the configurator is open over it (a reload resumes it). */
export function QuotationPage({ quotation, form, config }: { quotation: Ref; form?: string; config?: string }) {
  const i18n = useI18n();
  const t: T = (k, ...a) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const requestId = "requestId" in quotation ? quotation.requestId : null;
  const docEntry = "docEntry" in quotation ? quotation.docEntry : 0;
  const isNew = "new" in quotation;
  const rq = useQuery({ ...orpc.requests.get.queryOptions({ input: { id: requestId ?? "" } }), enabled: !!requestId });
  const req: RequestView | undefined = isNew ? NEW_REQUEST : rq.data;
  // SAP's quotation: the route's, or the one the request was posted as — live, and the request stands without it.
  const sapEntry = docEntry || req?.docEntry || 0;
  const pq = useQuery({ ...orpc.quotations.get.queryOptions({ input: { docEntry: sapEntry } }), enabled: sapEntry > 0, retry: false });
  // A quotation posted from the company's request is that request's page.
  const ownRequest = docEntry ? pq.data?.requestId : null;
  useEffect(() => {
    if (ownRequest) void navigate({ to: "/$slug/Requests/$id", params: { id: ownRequest }, replace: true });
  }, [ownRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  // The walk, off the page's path: an order, delivery or invoice made since moves the request on, then it redraws.
  const progress = useQuery({ ...orpc.requests.progress.queryOptions({ input: { id: requestId ?? "" } }), enabled: !!req?.docEntry, retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: orpc.requests.key() }); }, [progress.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };

  // A request's page waits for its SAP quotation (one fast read, no retry); a failed one leaves the request's own.
  const q = requestId ? rq : pq;
  if (q.isPending && !req || (sapEntry > 0 && pq.isPending) || ownRequest) return <ObjectPageSkeleton />;
  if (!req && !pq.data) return <PageError error={q.error ?? new Error(t("PORTAL_NOT_FOUND"))} />;
  const rights = rightsOf(me.company.role, req ?? {});
  // A new form per state: sending, withdrawing or quoting changes what the page may do, so the form starts over.
  return <QuotationForm key={`${req?.status ?? "sap"}:${!!pq.data}:${rights.edit}`} req={req} sap={pq.data}
    sapError={req?.docEntry ? pq.error : null} progressError={progress.error} isNew={isNew} me={me} rights={rights} t={t}
    form={form} config={config} />;
}

function QuotationForm({ req, sap, sapError, progressError, isNew, me, rights, t, form, config }: {
  req: RequestView | undefined; sap: SapView | undefined; sapError: Error | null; progressError: Error | null;
  isNew: boolean; me: Me & { company: NonNullable<Me["company"]> }; rights: ReturnType<typeof rightsOf>; t: T;
  form?: string; config?: string;
}) {
  const ui = useUiI18n();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const supplier = me.tenant.name;
  const doc: Doc = sap ?? req!;
  const posted = !!sap;
  const currency = doc.header.DocCurrency || me.currency || undefined;
  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: orpc.requests.key() }), qc.invalidateQueries({ queryKey: orpc.quotations.key() }),
  ]);
  const lifecycle = useMemo(() => lifecycleOf({ beas: true }), []);
  // A request is named by the customer's reference (mandatory); "New request" until it has one.
  const title = sap ? quotationTitle(t, { DocNum: sap.docNum }) : requestTitle(t, req!.header);
  const list = req ? "/$slug/Requests" : "/$slug/Quotations";

  // `updatedAt` and the lines ride on the record: Save reads them off its baseline, the read the edits began on.
  // A new request has no status yet, a staff-made quotation none: a facet with no value is not drawn.
  const rowOf = (x: Doc): Row => {
    const own = "stepView" in x ? x : req;
    return { ...x.header, Title: title, ...(own && !isNew ? { Step: own.stepView.key } : {}), lines: x.lines, updatedAt: own?.updatedAt ?? "" };
  };
  const data = useMemo<Row>(() => rowOf(doc), [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  // A request has no history until it is sent; then the timeline is the first tab, the document the second.
  const history = !!req && req.status !== "draft";
  // The item value help (ordered-before.ts): what the company was quoted, ordered, delivered or invoiced before and,
  // with the Configurator, the supplier's published products (Configure then configures the line). Each read once a
  // minute: the type-ahead and Save's check search it in the browser.
  const models = () => qc.fetchQuery({ ...orpc.models.list.queryOptions(), staleTime: 60_000 });
  const lineColumns = useMemo<ListColumn[]>(() => {
    const edit = rights.edit;
    const items: CflDialogConfig = {
      title: "Item", keyField: "ItemCode", searchFields: ["ItemCode", "ItemDescription"], showAdaptFilters: false,
      source: { kind: "rows", key: "portal:items", rows: async () => {
        const [ordered, published] = await Promise.all([
          qc.fetchQuery({ ...orpc.orderedBefore.queryOptions(), staleTime: 60_000, retry: false }),
          me.configurator ? models() : [],
        ]);
        return [
          ...published.map((m) => ({ ItemCode: m.quoteItemCode, ItemDescription: `${m.name} (${t("PORTAL_CONFIGURED_PRODUCT")})`, name: m.name })),
          ...ordered,
        ];
      } },
      columns: [
        { key: "ItemCode", label: t("PORTAL_ITEM"), width: 160 },
        { key: "ItemDescription", label: t("PORTAL_DESCRIPTION") },
        { key: "lastDate", label: t("PORTAL_LAST_DATE"), type: "date", width: 140 },
        { key: "lastQuantity", label: t("PORTAL_LAST_QUANTITY"), type: "number", width: 140 },
      ],
    };
    return [
      {
        key: "ItemCode", label: t("PORTAL_ITEM"), width: 160, minWidth: 160, required: true, metaEditable: edit, cflConfig: items,
        // The last document's quantity, as a start; a product's name, not its label.
        onRowSelect: (row) => ({ ItemDescription: row.name ?? row.ItemDescription ?? null, ...(row.lastQuantity ? { Quantity: row.lastQuantity } : {}) }),
      },
      { key: "ItemDescription", label: t("PORTAL_DESCRIPTION"), maxLength: 100, metaEditable: edit },
      { key: "Quantity", label: t("PORTAL_QUANTITY"), type: "number", width: 110, required: true, metaEditable: edit },
      { key: "Width1", label: t("PORTAL_WIDTH"), type: "number", width: 110, metaEditable: edit },
      { key: "Lengh1", label: t("PORTAL_LENGTH"), type: "number", width: 110, metaEditable: edit },
      { key: "WarehouseCode", label: t("PORTAL_WAREHOUSE"), width: 120, maxLength: 8, metaEditable: edit },
      // SAP's once posted; an indicative product's while drafting: read, never written.
      { key: "UnitPrice", label: t("PORTAL_UNIT_PRICE"), type: "number", width: 130, readonly: true },
      ...(posted ? [{ key: "LineTotal", label: t("PORTAL_TOTAL"), type: "number" as const, width: 130, readonly: true }] : []),
    ];
  }, [rights.edit, posted]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => sectionsOf(t, doc.header, rights.edit, history, lineColumns), [doc.header, rights.edit, history, lineColumns]); // eslint-disable-line react-hooks/exhaustive-deps

  // The form as kept while the configurator was open over it: a reload there resumes it.
  const [formKey] = useState(() => form ?? crypto.randomUUID());
  const [resume] = useState(() => (form && config && rights.edit ? loadForm(form) : null));
  const record = useObjectRecord({
    data, sections, isNew, alwaysEdit: rights.edit, readonly: !rights.edit, ...(resume ? { resume } : {}),
    validate: (r) => ({
      ...(String(r.NumAtCard ?? "").trim() ? {} : { fields: { NumAtCard: ui.getText("UI_ENTER_VALUE") } }),
      ...((r.lines as Row[]).some(lineInvalid)
        ? { other: [{ id: "lines", text: t("PORTAL_LINES_INVALID"), detail: t("PORTAL_LINES_INVALID_DETAIL"), section: "lines" }] }
        : {}),
    }),
    onSave: async (diff, { formData, baseline }) => {
      if (isNew) {
        // Stored with its lines, the drafts they configure linked (requests.ts); then its page.
        const { id } = await client.requests.create(createInput(formData));
        dropForm(formKey);
        toast(t("PORTAL_TOAST_SAVED"));
        void invalidate();
        await navigate({ to: "/$slug/Requests/$id", params: { id }, replace: true, ignoreBlocker: true });
        return;
      }
      const latest = qc.getQueryData(orpc.requests.get.queryKey({ input: { id: req!.id } }));
      await client.requests.patch(patchInput(req!.id, diff, formData, baseline, latest ? rowOf(latest) : undefined));
      dropForm(formKey);
      toast(t("PORTAL_TOAST_SAVED"));
      await invalidate();
      // The record as stored is the next edit's baseline (its new updatedAt), not what was sent.
      const fresh = qc.getQueryData(orpc.requests.get.queryKey({ input: { id: req!.id } }));
      return fresh ? rowOf(fresh) : undefined;
    },
    onLeave: () => navigate({ to: list }),
    // A new request lives on the list's path (`/Requests#create`): the same form with or without its configurator
    // over it, its key in the URL says so (below), its pathname cannot. As staff's QuotationCreate.
    ...(isNew ? { sameRecord: (c, n) => c.pathname === n.pathname && n.search.form === formKey } : {}),
  });
  // A new request's URL names its form's key from the start, so the configurator's way back (Back, to this entry)
  // lands on it and the leave guard sees the same form. Replaced, ignoring the guard: nothing is left.
  useEffect(() => {
    if (isNew && !form) void navigate({ to: "/$slug/Requests", hash: "create", search: { form: formKey }, replace: true, ignoreBlocker: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = record.formData.lines as Row[];
  // --- the actions ----------------------------------------------------------------------------------------
  const done = (msg: string) => () => { void invalidate(); toast(msg); };
  const submit = useMutation(orpc.requests.submit.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_SUBMITTED", supplier)) }));
  const withdraw = useMutation(orpc.requests.withdraw.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_WITHDRAWN")) }));
  const answer = useMutation(orpc.requests.answer.mutationOptions());
  const remove = useMutation(orpc.requests.remove.mutationOptions({
    onSuccess: () => { void invalidate(); toast(t("PORTAL_TOAST_DELETED")); void navigate({ to: "/$slug/Requests", ignoreBlocker: true }); },
  }));
  const acting = submit.isPending || withdraw.isPending || answer.isPending || remove.isPending;
  const id = req?.id ?? "";
  const expectUpdatedAt = () => new Date(String(record.baseline?.updatedAt ?? req?.updatedAt));
  const docEntry = sap?.docEntry ?? null;
  const overlay = useConfigOverlay({ formKey, config, formData: record.formData, store: (next) => saveForm(formKey, next) });

  const reply = async (accept: boolean) => {
    const note = accept
      ? await promptNote({ title: t("PORTAL_ACCEPT_QUOTE"), actionText: t("PORTAL_ACCEPT"), message: t("PORTAL_ACCEPT_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") })
      : await promptNote({ title: t("PORTAL_DECLINE_QUOTE"), actionText: t("PORTAL_DECLINE"), message: t("PORTAL_DECLINE_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") });
    if (note === null) return;
    answer.mutate({ id, to: accept ? "accepted" : "declined", ...(note ? { note } : {}) },
      { onSuccess: done(t(accept ? "PORTAL_TOAST_QUOTE_ACCEPTED" : "PORTAL_TOAST_QUOTE_DECLINED", supplier)) });
  };

  // --- the timeline: the request's, once sent ------------------------------------------------------------
  const events = useQuery({ ...orpc.requests.timeline.list.queryOptions({ input: { id } }), enabled: history });
  // Live SAP, so it may fail on its own without taking the events with it.
  const documents = useQuery({ ...orpc.requests.documents.queryOptions({ input: { id } }), enabled: !!req?.docEntry, retry: false });
  const comment = (note: string) => client.requests.timeline.comment({ id, note }).then(() => void invalidate());
  const [postError, setPostError] = useState<string | null>(null);

  const actionError = submit.error ?? withdraw.error ?? answer.error ?? remove.error;
  // SAP's quotation or the walk not answering: the request's own document and history still stand.
  const sapProblem = sapError ?? progressError;
  const messages: PageMessage[] = [
    ...(actionError ? [{ id: "action", type: "Negative" as const, text: t("PORTAL_CHANGE_FAILED"), detail: actionError.message, group: title }] : []),
    ...(sapProblem ? [{ id: "sap", type: "Critical" as const, text: t("PORTAL_HOME_SAP_DOWN", supplier, sapProblem.message), group: title }] : []),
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
      id,
      expectUpdatedAt: new Date(String(qc.getQueryData(orpc.requests.get.queryKey({ input: { id } }))?.updatedAt ?? expectUpdatedAt())),
    }),
  } : undefined;

  const step = req?.stepView;
  const header: HeaderConfig = {
    // A request's title is its reference as typed (documents.tsx' titleField + createTitle).
    titleField: posted ? "Title" : "NumAtCard",
    createTitle: t("PORTAL_HOME_NEW_REQUEST"),
    subtitleFields: posted ? ["NumAtCard"] : [],
    facets: [
      ...(step ? [{ field: "Step", type: "status" as const, label: t("PORTAL_STATUS"), statusMapping: { [step.key]: { state: step.state, text: stepLabel(step, (k) => ui.getText(k)) } } }] : []),
      // A request's form carries its dates while it edits; outside edit mode they are the header's. A facet with no value is not drawn.
      ...(posted || !record.isEditMode ? [
        ...(posted ? [] : [{ field: "DocDate", type: "date" as const, label: t("PORTAL_DATE") }]),
        { field: "DocDueDate", type: "date" as const, label: t("PORTAL_VALID_UNTIL") },
      ] : []),
      ...(sap && sap.header.DocTotal !== undefined ? [{ field: "DocTotal", type: "numeric" as const, label: t("PORTAL_TOTAL"), unitField: "DocCurrency" }] : []),
    ],
    actions: () => (
      <>
        {rights.withdraw ? (
          <ToolbarButton design="Transparent" icon="undo" disabled={acting} onClick={() => withdraw.mutate({ id })} text={t("PORTAL_WITHDRAW")} />
        ) : null}
        {docEntry ? <PrintActions entity="Quotations" docEntry={docEntry} /> : null}
        {rights.remove && !isNew ? (
          <ToolbarButton design="Transparent" icon="delete" disabled={acting}
            onClick={async () => {
              if (await confirm({ title: t("PORTAL_DELETE_REQUEST"), message: t("PORTAL_DELETE_REQUEST_MESSAGE", title), actionText: t("PORTAL_DELETE"), destructive: true }))
                remove.mutate({ id });
            }} text={t("PORTAL_DELETE")} />
        ) : null}
      </>
    ),
  };

  // The configurator's way back: only a draft request configures, so only a request's page.
  const back = isNew ? { text: t("PORTAL_HOME_NEW_REQUEST"), to: "/Requests", hash: "create" } : { text: title, to: `/Requests/${id}` };
  return (
    <ConfigOverlay config={config} page={(id) => <BlockPage id={id} back={{ ...back, onPress: overlay.close }} />}>
    <ObjectPage record={record} entity="portal:quotations" header={header} messages={messages} noMessages={quiet} next={send}
      tableActions={rights.edit && me.configurator ? {
        lines: (sel) => <Configure sel={sel} record={record} linesKey="lines" api={customerConfigure(models)} open={overlay.open} />,
      } : undefined}
      mode="tabs" groups={[{ id: "document", label: t(posted ? "PORTAL_QUOTATION" : "PORTAL_REQUEST"), sections: ["general", "lines"] }]}
      breadcrumbs={[req ? { text: t("PORTAL_REQUESTS"), to: "/Requests" } : { text: t("PORTAL_QUOTATIONS"), to: "/Quotations" }]}
      sectionTemplates={{
        general: (ctx) => <div className={slide}>{ctx.content}</div>,
        lines: (ctx) => <div className={slide}>{ctx.content}</div>,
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
        // The answer to a quoted request, under the quotation it answers.
        ...(rights.answer ? {
          document: (
            <Bar design="FloatingFooter" endContent={<>
              <Button design="Emphasized" disabled={acting} onClick={() => void reply(true)}>{t("PORTAL_ACCEPT_QUOTE")}</Button>
              <Button design="Negative" disabled={acting} onClick={() => void reply(false)}>{t("PORTAL_DECLINE_QUOTE")}</Button>
            </>} />
          ),
        } : {}),
        // Every seat comments; buyers and owners attach files. Only a sent request has a timeline.
        timeline: (
          <TimelineComposer side="external" floating onError={setPostError} onComment={comment}
            onUpload={rights.upload && id ? (file) => uploadFile({ requestId: id }, file).then(() => invalidate()) : undefined} />
        ),
      }} />
    </ConfigOverlay>
  );
}

/** The header the customer reads: what the view carries (a quotation's, cut to the supplier's portal fields), plus
 *  its reference and comments while it edits its own request. */
function sectionsOf(t: T, h: Doc["header"],edit: boolean, history: boolean, lines: ListColumn[]): Section[] {
  const fields: (FormField & { show: boolean })[] = [
    { key: "DocDate", label: t("PORTAL_DATE"), type: "date", readonly: true, show: !!h.DocDate },
    { key: "DocDueDate", label: t("PORTAL_VALID_UNTIL"), type: "date", readonly: true, show: !!h.DocDueDate },
    { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF"), type: "string", readonly: !edit, required: edit, validators: { maxLength: 100 }, controlType: "input", show: edit || "NumAtCard" in h },
    { key: "Comments", label: t("PORTAL_COMMENTS"), type: "string", readonly: !edit, validators: { maxLength: 254 }, controlType: "textarea", wide: true, show: edit || "Comments" in h },
  ];
  // The conversation is a template. No price is typed on the portal; SAP's show once posted, an indicative
  // product's while drafting. Add line adds an empty line.
  return [
    ...(history ? [{ id: "timeline", label: t("PORTAL_TIMELINE") }] : []),
    { id: "general", label: t("PORTAL_GENERAL"), fields: fields.filter((f) => f.show).map(({ show: _, ...f }) => f) },
    { id: "lines", label: t("PORTAL_LINES"), table: { key: "lines", columns: lines } },
  ];
}
