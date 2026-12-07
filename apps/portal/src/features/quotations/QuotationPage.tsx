import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, Dialog, Form, FormItem, Input, Label, MessageStrip, Option, Select } from "@ui5/webcomponents-react";
import type { ViewLine } from "@confire/db/schema";
import { lifecycleOf } from "@confire/db/lifecycle";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { QuotationLines } from "@confire/ui/quotation/QuotationLines.tsx";
import { lineInvalid, viewLine, withLine } from "@confire/ui/quotation/lines.ts";
import { QuotationTimeline, TimelineComposer, timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { chaptersOf, mergeEntries, stepDates } from "@confire/ui/timeline/chapters.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { JourneyBar } from "@confire/ui/journey/JourneyBar.tsx";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { uploadFile } from "@confire/ui/files.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { FormField, HeaderConfig, Row, Section } from "@confire/ui/types.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { journeyTexts } from "./Journey.tsx";
import { OrderedBeforeDialog } from "./OrderedBeforeDialog.tsx";
import { patchInput, quotationTitle, rightsOf } from "./quotation.ts";

// One of the company's quotations (quotations spec §5.2, §5.7): the same object page as the staff app's — the header,
// the lines with their configured products and the timeline as sections, the progress bar in the header — over the
// portal's `quotations.get`. Its own draft, not yet sent, is the customer's to edit (the reference, the comments and
// the lines: items it ordered before, new items, configured products), then Submit; a sent one waits for the supplier
// (Withdraw while nothing has happened). A posted quotation is SAP's, read-only with SAP's prices: on `quoted` the
// customer accepts it or asks for changes, whoever made it. Nothing here writes to SAP.

type Ref = { id: string } | { docEntry: number };
type View = Awaited<ReturnType<typeof client.quotations.get>>;
type T = (key: string, ...args: string[]) => string;

export function QuotationPage({ quotation }: { quotation: Ref }) {
  const i18n = useI18n();
  const t: T = (k, ...a) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const q = useQuery(orpc.quotations.get.queryOptions({ input: quotation }));
  const v = q.data;
  // SAP, off the page's path: an order, delivery or invoice moves the step on, then the page redraws.
  const progress = useQuery({ ...orpc.quotations.progress.queryOptions({ input: quotation }), enabled: !!v?.posted, retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: orpc.quotations.get.key() }); }, [progress.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };

  if (q.isPending) return <ObjectPageSkeleton />;
  if (q.error || !v) return <PageError error={q.error ?? new Error(t("PORTAL_NOT_FOUND"))} />;
  const rights = rightsOf(me.company.role, v);
  // A new form per state: sending, withdrawing or posting changes what the page may do, so the form starts over.
  return <QuotationForm key={`${v.posted}:${rights.edit}`} v={v} quotation={quotation} me={me} rights={rights} t={t} />;
}

function QuotationForm({ v, quotation, me, rights, t }: {
  v: View; quotation: Ref; me: Me & { company: NonNullable<Me["company"]> }; rights: ReturnType<typeof rightsOf>; t: T;
}) {
  const ui = useUiI18n();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const supplier = me.tenant.name;
  const currency = v.header.DocCurrency || me.currency || undefined;
  // A SAP-made quotation without a Confire side goes by its DocEntry; the server makes the side when it needs one.
  const ref: Ref = v.id ? { id: v.id } : quotation;
  const invalidate = () => qc.invalidateQueries({ queryKey: orpc.quotations.key() });
  const lifecycle = useMemo(() => lifecycleOf({ beas: true }), []);
  const title = quotationTitle(t, { DocNum: v.docNum, DocDate: v.header.DocDate });

  // `updatedAt` and the lines ride on the record: Save reads them off its baseline, the read the edits began on.
  const rowOf = (x: View): Row => ({ ...x.header, Title: title, Step: x.stepView.key, lines: x.lines, updatedAt: x.updatedAt });
  const data = useMemo<Row>(() => rowOf(v), [v]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => sectionsOf(t, v.header, rights.edit), [v.header, rights.edit]); // eslint-disable-line react-hooks/exhaustive-deps

  const record = useObjectRecord({
    data, sections, alwaysEdit: rights.edit, readonly: !rights.edit,
    validate: (r) => ((r.lines as ViewLine[]).some(lineInvalid)
      ? { other: [{ id: "lines", text: t("PORTAL_LINES_INVALID"), detail: t("PORTAL_LINES_INVALID_DETAIL"), section: "lines" }] }
      : {}),
    onSave: async (diff, { formData, baseline }) => {
      await client.quotations.patch(patchInput(v.id!, diff, formData, baseline));
      toast(t("PORTAL_TOAST_SAVED"));
      await invalidate();
      // The record as stored is the next edit's baseline (its new updatedAt), not what was sent.
      const fresh = qc.getQueryData(orpc.quotations.get.queryKey({ input: quotation }));
      return fresh ? rowOf(fresh) : undefined;
    },
    onLeave: () => navigate({ to: "/$slug/quotations" }),
  });
  const rows = record.formData.lines as ViewLine[];
  /** A block action or a send writes the quotation at once: unsaved edits would then be a stale save. */
  const guarded = (run: () => unknown) => (record.dirty ? toast(t("PORTAL_SAVE_FIRST")) : run());

  // --- the actions ----------------------------------------------------------------------------------------
  const done = (msg: string) => () => { void invalidate(); toast(msg); };
  const submit = useMutation(orpc.quotations.submit.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_SUBMITTED", supplier)) }));
  const withdraw = useMutation(orpc.quotations.withdraw.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_WITHDRAWN")) }));
  const answer = useMutation(orpc.quotations.answer.mutationOptions());
  const remove = useMutation(orpc.quotations.remove.mutationOptions({
    onSuccess: () => { void invalidate(); toast(t("PORTAL_TOAST_DELETED")); void navigate({ to: "/$slug/quotations", ignoreBlocker: true }); },
  }));
  const openBlock = (cid: string) => void navigate({ to: "/$slug/quotations/$id/configurations/$cid", params: { id: v.id!, cid } });
  const addBlock = useMutation(orpc.quotations.addBlock.mutationOptions({ onSuccess: (r) => { void invalidate(); openBlock(r.configId); } }));
  const removeBlock = useMutation(orpc.quotations.removeBlock.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_BLOCK_REMOVED")) }));
  const acting = submit.isPending || withdraw.isPending || answer.isPending || remove.isPending;
  const [dialog, setDialog] = useState<"item" | "block" | null>(null);
  // Configured products need the Configurator besides the Portal (spec §5.9).
  const models = useQuery({ ...orpc.models.list.queryOptions(), enabled: me.configurator });
  const modelName = (id: string) => models.data?.find((m) => m.id === id)?.name;

  const reply = async (accept: boolean) => {
    const note = accept
      ? await promptNote({ title: t("PORTAL_ACCEPT_QUOTE"), actionText: t("PORTAL_ACCEPT"), message: t("PORTAL_ACCEPT_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") })
      : await promptNote({ title: t("PORTAL_REQUEST_CHANGES"), actionText: t("PORTAL_REQUEST_CHANGES"), message: t("PORTAL_REQUEST_CHANGES_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") });
    if (note === null) return;
    answer.mutate({ ...ref, accept, ...(note ? { note } : {}) },
      { onSuccess: done(t(accept ? "PORTAL_TOAST_QUOTE_ACCEPTED" : "PORTAL_TOAST_CHANGES_REQUESTED", supplier)) });
  };

  // --- the timeline ---------------------------------------------------------------------------------------
  const events = useQuery(orpc.quotations.timeline.list.queryOptions({ input: ref }));
  // Live SAP, so it may fail on its own without taking the events with it.
  const documents = useQuery({ ...orpc.quotations.timeline.documents.queryOptions({ input: ref }), enabled: v.posted, retry: false });
  const comment = useMutation(orpc.quotations.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  const [postError, setPostError] = useState<string | null>(null);
  const keys = v.journey.labels.map((s) => s.key);
  const dates = stepDates(chaptersOf(mergeEntries(events.data?.events, documents.data), keys), keys.length)
    .map((d) => (d === undefined ? undefined : formatDate(d, "dayMonth")));

  const actionError = submit.error ?? withdraw.error ?? answer.error ?? remove.error ?? addBlock.error ?? removeBlock.error;
  const messages: PageMessage[] = [
    ...(actionError ? [{ id: "action", type: "Negative" as const, text: t("PORTAL_CHANGE_FAILED"), detail: actionError.message, group: title }] : []),
    ...timelineMessages({ readError: events.error, postError, group: t("PORTAL_TIMELINE"), section: "timeline" }, (k) => ui.getText(k)),
  ];

  const step = v.stepView;
  const header: HeaderConfig = {
    titleField: "Title",
    subtitleFields: ["NumAtCard"],
    facets: [
      { field: "Step", type: "status", label: t("PORTAL_STATUS"), statusMapping: { [step.key]: { state: step.state, text: stepLabel(step, (k) => ui.getText(k)) } } },
      ...(v.header.DocDueDate ? [{ field: "DocDueDate", type: "date" as const, label: t("PORTAL_VALID_UNTIL") }] : []),
      ...(v.header.DocTotal !== undefined ? [{ field: "DocTotal", type: "numeric" as const, label: t("PORTAL_TOTAL"), unitField: "DocCurrency" }] : []),
    ],
    actions: () => (
      <>
        {rights.submit ? (
          <Button design="Emphasized" icon="paper-plane" disabled={acting || record.dirty || !rows.length}
            tooltip={record.dirty ? t("PORTAL_SAVE_FIRST") : !rows.length ? t("PORTAL_SUBMIT_EMPTY") : undefined}
            // The draft as read when editing began: a change made since is refused, never sent unseen.
            onClick={() => submit.mutate({ id: v.id!, expectUpdatedAt: new Date(String(record.baseline?.updatedAt ?? v.updatedAt)) })}>
            {t("PORTAL_SUBMIT")}
          </Button>
        ) : null}
        {rights.withdraw ? (
          <Button design="Transparent" icon="undo" disabled={acting} onClick={() => withdraw.mutate({ id: v.id! })}>{t("PORTAL_WITHDRAW")}</Button>
        ) : null}
        {rights.answer ? <>
          <Button design="Positive" disabled={acting} onClick={() => void reply(true)}>{t("PORTAL_ACCEPT_QUOTE")}</Button>
          <Button design="Transparent" disabled={acting} onClick={() => void reply(false)}>{t("PORTAL_REQUEST_CHANGES")}</Button>
        </> : null}
        {v.posted && v.docEntry ? <PrintActions entity="Quotations" docEntry={v.docEntry} /> : null}
        {rights.remove ? (
          <Button design="Transparent" icon="delete" disabled={acting}
            onClick={async () => {
              if (await confirm({ title: t("PORTAL_DELETE_QUOTATION"), message: t("PORTAL_DELETE_QUOTATION_MESSAGE", title), actionText: t("PORTAL_DELETE"), destructive: true }))
                remove.mutate({ id: v.id! });
            }}>{t("PORTAL_DELETE")}</Button>
        ) : null}
      </>
    ),
  };

  return (
    <>
      <ObjectPage record={record} entity="portal:quotations" header={header} messages={messages}
        breadcrumbs={[{ text: t("PORTAL_QUOTATIONS"), to: "/quotations" }]}
        notice={
          // The timeline's column, so the bar sits over it.
          <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
            <JourneyBar side="external" step={v.journey.step} next={v.journey.next} labels={v.journey.labels} dates={dates}
              {...journeyTexts((k, ...a) => t(k, ...a.map(String)), (k) => ui.getText(k), v.journey, supplier)} />
          </div>
        }
        sectionTemplates={{
          lines: (ctx) => (
            // No price is typed on the portal; SAP's show once posted, a block's indicative ones on its own page.
            <QuotationLines lines={ctx.formData.lines as ViewLine[]} editable={ctx.isEditMode} prices={v.posted} posted={v.posted}
              currency={currency} modelName={modelName}
              onChange={(l) => ctx.updateField("lines", l)}
              onAddItem={() => setDialog("item")}
              onAddNew={() => ctx.updateField("lines", withLine(rows, viewLine({ kind: "new", ItemDescription: "", Quantity: 1 })))}
              onAddBlock={me.configurator ? () => guarded(() => setDialog("block")) : undefined}
              onOpenBlock={openBlock}
              onRemoveBlock={me.configurator ? (cid) => guarded(async () => {
                const b = rows.find((l) => l.kind === "block" && l.configId === cid);
                if (await confirm({
                  title: t("PORTAL_BLOCK_REMOVE_TITLE"), message: t("PORTAL_BLOCK_REMOVE_MESSAGE", b?.kind === "block" ? b.name : ""),
                  actionText: t("PORTAL_REMOVE"), destructive: true,
                })) removeBlock.mutate({ id: v.id!, configId: cid });
              }) : undefined} />
          ),
          timeline: () => (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem", width: "100%" }}>
              <QuotationTimeline side="external" currency={currency} lifecycle={lifecycle} chapters={v.journey.labels}
                events={events.data?.events} loading={events.isPending}
                documents={documents.data} documentsError={documents.error as Error | null} canPreview
                onOpenDocument={(entity, key) => void (entity === "Quotations"
                  ? navigate({ to: "/$slug/quotations/sap/$docEntry", params: { docEntry: String(key) } })
                  : navigate({ to: "/$slug/docs/$entity/$key", params: { entity, key: String(key) } }))} />
              <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
                {/* Every seat comments; buyers and owners attach files, on a quotation Confire has a side of.
                    ponytail: no upload on a SAP-made quotation before its first comment; upload by DocEntry if missed. */}
                <TimelineComposer side="external" onError={setPostError}
                  onComment={(note) => comment.mutateAsync({ ...ref, note })}
                  onUpload={rights.upload && v.id ? (file) => uploadFile(v.id!, file).then(() => invalidate()) : undefined} />
              </div>
            </div>
          ),
        }} />
      {dialog === "item" ? (
        <OrderedBeforeDialog onClose={() => setDialog(null)}
          onAdd={(item) => {
            setDialog(null);
            record.update((r) => ({ ...r, lines: withLine(r.lines as ViewLine[], viewLine({ kind: "item", ...item })) }));
          }} />
      ) : null}
      {dialog === "block" ? (
        <AddBlockDialog models={models.data ?? []} pending={addBlock.isPending} t={t} onClose={() => setDialog(null)}
          onAdd={(modelId, name) => addBlock.mutate({ id: v.id!, modelId, name }, { onSettled: () => setDialog(null) })} />
      ) : null}
    </>
  );
}

/** The header the customer reads: what the view carries (a posted quotation's, cut to the supplier's portal fields),
 *  plus its reference and comments while it edits its own draft. */
function sectionsOf(t: T, h: View["header"], edit: boolean): Section[] {
  const fields: (FormField & { show: boolean })[] = [
    { key: "DocDate", label: t("PORTAL_DATE"), type: "date", readonly: true, show: !!h.DocDate },
    { key: "DocDueDate", label: t("PORTAL_VALID_UNTIL"), type: "date", readonly: true, show: !!h.DocDueDate },
    { key: "NumAtCard", label: t("PORTAL_DOC_YOUR_REF"), type: "string", readonly: !edit, validators: { maxLength: 100 }, controlType: "input", show: edit || "NumAtCard" in h },
    { key: "Comments", label: t("PORTAL_COMMENTS"), type: "string", readonly: !edit, validators: { maxLength: 254 }, controlType: "textarea", wide: true, show: edit || "Comments" in h },
  ];
  return [
    { id: "general", label: t("PORTAL_GENERAL"), fields: fields.filter((f) => f.show).map(({ show: _, ...f }) => f) },
    // Templates: the lines with their configured products, and the conversation.
    { id: "lines", label: t("PORTAL_LINES") },
    { id: "timeline", label: t("PORTAL_TIMELINE") },
  ];
}

/** Add configured product: one of the supplier's published products and the line's name; its configurator opens. */
function AddBlockDialog({ models, pending, t, onClose, onAdd }: {
  models: { id: string; name: string; description: string | null }[]; pending: boolean; t: T;
  onClose: () => void; onAdd: (modelId: string, name: string) => void;
}) {
  const [modelId, setModelId] = useState("");
  const chosen = modelId || models[0]?.id || "";
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? models.find((m) => m.id === chosen)?.name ?? "";
  return (
    <Dialog open headerText={t("PORTAL_ADD_BLOCK")} onClose={onClose} style={{ width: "min(28rem, 90vw)" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" disabled={!chosen || !shown.trim() || pending} onClick={() => onAdd(chosen, shown.trim())}>{t("PORTAL_ADD")}</Button>
        <Button design="Transparent" onClick={onClose}>{t("PORTAL_CANCEL")}</Button>
      </>} />}>
      {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{t("PORTAL_CATALOG_EMPTY_SUB")}</MessageStrip> : null}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{t("PORTAL_PRODUCT")}</Label>}>
          <Select onChange={(e) => { setModelId(e.detail.selectedOption.dataset.id ?? ""); setName(null); }}>
            {models.map((m) => <Option key={m.id} data-id={m.id} selected={chosen === m.id} additionalText={m.description ?? undefined}>{m.name}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label required>{t("PORTAL_NAME")}</Label>}>
          <Input value={shown} maxlength={200} onInput={(e) => setName(e.target.value)} />
        </FormItem>
      </Form>
    </Dialog>
  );
}
