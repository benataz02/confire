import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui5/webcomponents-react";
import { lifecycleOf } from "@confire/db/lifecycle";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { EditGrid } from "@confire/ui/list-report/EditGrid.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { QuotationTimeline, TimelineComposer, timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { FormField, HeaderConfig, ListColumn, Row, Section } from "@confire/ui/types.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { OrderedBeforeDialog } from "./OrderedBeforeDialog.tsx";
import { lineInvalid, patchInput, quotationTitle, rightsOf } from "./quotation.ts";

// One of the company's quotations (quotations spec §5.7, configure-lines spec §5.8): the same object page as the staff
// app's — the header, the lines on the standard grid and the timeline as sections — over the portal's
// `quotations.get`. Its own draft, not yet sent, is the customer's to edit (the reference, the comments and the lines:
// items it ordered before, and the supplier's published products configured on their item — Configure), then Submit;
// a sent one waits for the supplier (Withdraw while nothing has happened). A posted quotation is SAP's, read-only with
// SAP's prices: one the customer made here is accepted or declined, once quoted. Nothing here writes to SAP.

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
    validate: (r) => ((r.lines as Row[]).some(lineInvalid)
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
  const rows = record.formData.lines as Row[];
  /** Configure or a send writes the quotation at once: unsaved edits would then be a stale save. */
  const guarded = (run: () => unknown) => (record.dirty ? toast(t("PORTAL_SAVE_FIRST")) : run());

  // --- the actions ----------------------------------------------------------------------------------------
  const done = (msg: string) => () => { void invalidate(); toast(msg); };
  const submit = useMutation(orpc.quotations.submit.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_SUBMITTED", supplier)) }));
  const withdraw = useMutation(orpc.quotations.withdraw.mutationOptions({ onSuccess: done(t("PORTAL_TOAST_WITHDRAWN")) }));
  const answer = useMutation(orpc.quotations.answer.mutationOptions());
  const remove = useMutation(orpc.quotations.remove.mutationOptions({
    onSuccess: () => { void invalidate(); toast(t("PORTAL_TOAST_DELETED")); void navigate({ to: "/$slug/quotations", ignoreBlocker: true }); },
  }));
  const openConfig = (cid: string) => void navigate({ to: "/$slug/quotations/$id/configurations/$cid", params: { id: v.id!, cid } });
  const configure = useMutation(orpc.quotations.configure.mutationOptions({ onSuccess: (r) => { void invalidate(); openConfig(r.configId); } }));
  const acting = submit.isPending || withdraw.isPending || answer.isPending || remove.isPending || configure.isPending;
  const [dialog, setDialog] = useState(false);
  // Configured products need the Configurator besides the Portal (spec §5.9).
  const models = useQuery({ ...orpc.models.list.queryOptions(), enabled: me.configurator });
  const expectUpdatedAt = () => new Date(String(record.baseline?.updatedAt ?? v.updatedAt));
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
  const events = useQuery(orpc.quotations.timeline.list.queryOptions({ input: ref }));
  // Live SAP, so it may fail on its own without taking the events with it.
  const documents = useQuery({ ...orpc.quotations.timeline.documents.queryOptions({ input: ref }), enabled: v.posted, retry: false });
  const comment = useMutation(orpc.quotations.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  const [postError, setPostError] = useState<string | null>(null);

  const actionError = submit.error ?? withdraw.error ?? answer.error ?? remove.error ?? configure.error;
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
            onClick={() => submit.mutate({ id: v.id!, expectUpdatedAt: expectUpdatedAt() })}>
            {t("PORTAL_SUBMIT")}
          </Button>
        ) : null}
        {rights.withdraw ? (
          <Button design="Transparent" icon="undo" disabled={acting} onClick={() => withdraw.mutate({ id: v.id! })}>{t("PORTAL_WITHDRAW")}</Button>
        ) : null}
        {rights.answer ? <>
          <Button design="Positive" disabled={acting} onClick={() => void reply(true)}>{t("PORTAL_ACCEPT_QUOTE")}</Button>
          <Button design="Transparent" disabled={acting} onClick={() => void reply(false)}>{t("PORTAL_DECLINE_QUOTE")}</Button>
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
        sectionTemplates={{
          lines: (ctx) => (
            // No price is typed on the portal; SAP's show once posted, an indicative product's while drafting.
            <GridForm name={t("PORTAL_LINES")}>
              <EditGrid title={t("PORTAL_LINES")} table="lines" columns={lineColumns} rows={ctx.formData.lines as Row[]}
                readOnly={!ctx.isEditMode} fixedRows
                onChange={(l) => ctx.updateField("lines", l)}
                toolbarActions={ctx.isEditMode ? (sel) => (
                  <>
                    <Button design="Transparent" icon="add" onClick={() => setDialog(true)}>{t("PORTAL_ADD_LINE")}</Button>
                    {me.configurator ? (
                      <Button design="Transparent" icon="settings" disabled={acting}
                        onClick={() => configureLines(sel.rows.map((r) => r["#i"] as number).sort((a, b) => a - b))}>
                        {t("PORTAL_CONFIGURE")}
                      </Button>
                    ) : null}
                  </>
                ) : undefined} />
            </GridForm>
          ),
          timeline: () => (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem", width: "100%" }}>
              <QuotationTimeline side="external" currency={currency} lifecycle={lifecycle}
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
    // Templates: the lines, and the conversation.
    { id: "lines", label: t("PORTAL_LINES") },
    { id: "timeline", label: t("PORTAL_TIMELINE") },
  ];
}
