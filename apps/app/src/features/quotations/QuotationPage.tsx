import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, Dialog, Form, FormItem, Input, Label, MessageStrip, Option, Select, Text } from "@ui5/webcomponents-react";
import type { ViewLine } from "@confire/db/schema";
import { lifecycleOf } from "@confire/db/lifecycle";
import { canWrite } from "@confire/db/sap-access";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { QuotationLines } from "@confire/ui/quotation/QuotationLines.tsx";
import { editableLines, lineEdits, lineInvalid, viewLine, withLine } from "@confire/ui/quotation/lines.ts";
import { QuotationTimeline, TimelineComposer, timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { chaptersOf, mergeEntries, stepDates } from "@confire/ui/timeline/chapters.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { JourneyBar } from "@confire/ui/journey/JourneyBar.tsx";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { withMail } from "@confire/ui/feedback/mailToast.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { uploadFile } from "@confire/ui/files.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useFieldConstraints, type EntityConstraints, type FieldConstraint } from "@confire/ui/views/metadata.ts";
import type { EntityFeature, Row } from "@confire/ui/types.ts";
import { client, meQuery, orpc, useCurrency, useIsAdmin } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { useNotifyClient } from "../../shell/NotifyClient.tsx";
import { CloseQuotations, CopyTo } from "../b1/documents.tsx";
import { useCodeNames } from "../b1/localize.ts";
import { MoveMenu, useMoveTo } from "./board/MoveMenu.tsx";
import { journeyText } from "./journeyText.ts";
import { HEADER_FIELDS, quotationsFeature } from "./quotations.ts";
import { quotationName } from "./name.ts";

const CflDialog = lazy(() => import("@confire/ui/cfl/CflDialog.tsx"));

// One quotation (quotations spec §5.2, §5.3, §5.8): the declared Quotations object page over `quotations.get` —
// the header, the lines with their configured blocks, and the timeline as a section, the progress bar in the
// header. One ObjectPage, not the overview's DynamicPage beside it: the spec's quotation page is the form, the
// progress bar and the timeline together, and a DynamicPage cannot sit in an ObjectPage.
// A draft is Confire's and edited for good (Save patches it); a posted quotation is SAP's, read-only until staff
// move it back to draft (a reopen), when Save sends SAP the Update. Post to SAP turns a draft into SAP's.

type Ref = { id: string } | { docEntry: number };
type View = Awaited<ReturnType<typeof client.quotations.get>>;
type T = (key: string, ...args: Array<string | number>) => string;

const HEADER = new Set<string>(HEADER_FIELDS);

/** What Save sends of the header: the changed fields QuotationHeaderZ takes, CardName with a new CardCode.
 *  shortcut: a cleared customer, date or sales employee is not sent (the draft keeps the old one); give the
 *  server a way to unset a field if that is ever asked for. */
function headerPatch(diff: Row, formData: Row): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of HEADER_FIELDS) {
    if (!(k in diff)) continue;
    const v = diff[k];
    // The value help puts the code's text in the form (useCodeNames' enum); the schema wants a number.
    if (k === "SalesPersonCode") { if (v !== null && v !== "") out[k] = Number(v); continue; }
    if (v === null || (v === "" && k !== "Comments" && k !== "NumAtCard")) continue;
    out[k] = v;
  }
  if ("CardCode" in out && formData.CardName) out.CardName = formData.CardName;
  return out;
}

export function QuotationPage({ quotation }: { quotation: Ref }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text: T = (k, ...a) => i18n.getText(k, ...a.map(String));
  const qc = useQueryClient();
  const q = useQuery(orpc.quotations.get.queryOptions({ input: quotation }));
  const v = q.data;
  // SAP, off the page's path: an order, delivery or invoice made in SAP moves the step on, then the page redraws.
  const progress = useQuery({ ...orpc.quotations.progress.queryOptions({ input: { id: v?.id ?? "" } }), enabled: !!v?.id && v.posted, retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: orpc.quotations.get.key() }); }, [progress.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  // SAP's field labels and types, from sap_cache (Postgres): a draft opens with the agent down too.
  const meta = useFieldConstraints("Quotations");
  const constraints = useCodeNames(feature, meta.data);
  const me = useQuery(meQuery).data;

  if (q.isPending || meta.isPending || (meta.data && !constraints)) return <ObjectPageSkeleton />;
  if (q.error || meta.error || !v || !constraints) return <PageError error={q.error ?? meta.error ?? new Error(text("ADMIN_NOT_FOUND"))} />;
  // Only a draft is edited (canEdit: staff's, a customer's unsent draft never reaches staff); a reopened SAP
  // quotation also needs SAP still holding it open and the user's Write on Quotations.
  const editable = v.step === "draft" && (!v.posted || (v.open && !!me?.sap && canWrite(me.sap, "Quotations")));
  // A new record per state: posting or a reopen changes what the page may do, so the form starts over.
  return <QuotationForm key={`${v.posted}:${editable}`} v={v} quotation={quotation} feature={feature} meta={constraints}
    editable={editable} text={text} />;
}

function QuotationForm({ v, quotation, feature, meta, editable, text }: {
  v: View; quotation: Ref; feature: EntityFeature; meta: EntityConstraints; editable: boolean; text: T;
}) {
  const ui = useUiI18n();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const isAdmin = useIsAdmin();
  const me = useQuery(meQuery).data;
  const configurator = !!me?.license?.configurator;
  const ref: Ref = v.id ? { id: v.id } : quotation;
  const invalidate = () => qc.invalidateQueries({ queryKey: orpc.quotations.key() });
  const lifecycle = useMemo(() => lifecycleOf({ beas: true }), []);

  const data = useMemo<Row>(() => ({
    ...v.header, DocEntry: v.docEntry, DocNum: v.docNum, Step: v.step ?? "quoted", lines: v.lines,
    Title: quotationName(text, { DocNum: v.docNum, DocDate: v.header.DocDate }),
  }), [v]); // eslint-disable-line react-hooks/exhaustive-deps
  // The header writes what quotations.patch / update take, whatever the user's SAP Write says (a draft needs
  // Read only); `lines` is the template's, declared so a lines-only edit is a change to save.
  const constraints = useMemo<EntityConstraints>(() => ({
    ...meta,
    writable: editable,
    fields: {
      ...Object.fromEntries(Object.entries(meta.fields).map(([k, f]) => [k, {
        ...f, Editable: editable && HEADER.has(k) && !(k === "CardCode" && v.fromPortal),
      }])),
      lines: { Editable: editable } as FieldConstraint,
    },
  }), [meta, editable, v.fromPortal]);

  const record = useObjectRecord({
    data, sections: feature.detail.sections, constraints, alwaysEdit: editable, readonly: !editable,
    // Replaces the declared rules: a draft may lack a customer (posting asks for one) and the server checks
    // the header; the lines must be clean before anything is sent.
    validate: (r) => ((r.lines as ViewLine[]).some(lineInvalid)
      ? { other: [{ id: "lines", text: text("QUOTATION_LINES_INVALID"), detail: text("QUOTATION_LINES_INVALID_DETAIL"), section: "lines" }] }
      : {}),
    onSave: async (diff, { formData, baseline }) => {
      const header = headerPatch(diff, formData);
      const lines = formData.lines as ViewLine[];
      const h = Object.keys(header).length ? { header } : {};
      if (!v.posted) {
        await client.quotations.patch({
          id: v.id!, ...h, ...(lines !== baseline.lines ? { lines: editableLines(lines) } : {}),
          expectUpdatedAt: new Date(v.updatedAt!),
        });
        toast(text("QUOTATION_SAVED"));
      } else {
        const e = lineEdits(v.lines, lines);
        await client.quotations.update({
          id: v.id!, commandId: v.commandId!, ...h, ...(e.lines.length ? { lines: e.lines } : {}), ...(e.add.length ? { add: e.add } : {}),
        });
        toast(text("QUOTATION_UPDATED", String(v.docNum ?? v.docEntry)));
      }
      await invalidate();
    },
    onLeave: () => navigate({ to: "/$slug/quotations" }),
  });
  const rows = record.formData.lines as ViewLine[];
  /** A block action writes the quotation at once: unsaved edits would then be a stale save. */
  const guarded = (run: () => unknown) => (record.dirty ? toast(text("QUOTATION_SAVE_FIRST")) : run());

  // --- the actions ----------------------------------------------------------------------------------------
  const mover = useMoveTo();
  const opened = (id: string) => void navigate({ to: "/$slug/quotations/$id", params: { id } });
  const duplicate = useMutation(orpc.quotations.duplicate.mutationOptions({
    onSuccess: (r) => { void invalidate(); toast(text("QUOTATION_DUPLICATED")); opened(r.id); },
  }));
  const remove = useMutation(orpc.quotations.remove.mutationOptions({
    onSuccess: () => { void invalidate(); toast(text("QUOTATION_DELETED")); void navigate({ to: "/$slug/quotations", ignoreBlocker: true }); },
  }));
  const openBlock = (cid: string) => void navigate({ to: "/$slug/quotations/$id/configurations/$cid", params: { id: v.id!, cid } });
  const addBlock = useMutation(orpc.quotations.addBlock.mutationOptions({ onSuccess: (r) => { void invalidate(); openBlock(r.configId); } }));
  const duplicateBlock = useMutation(orpc.quotations.duplicateBlock.mutationOptions({
    onSuccess: () => { void invalidate(); toast(text("QUOTATION_BLOCK_DUPLICATED")); },
  }));
  // The commandId is the one `get` answered: a retry never makes a second SAP document.
  const post = useMutation(orpc.quotations.post.mutationOptions({
    onSuccess: (r) => {
      toast(withMail(text("QUOTATION_POSTED", String(r.docNum ?? r.docEntry)), r.mail, (k, ...a) => text(k, ...a)));
      void invalidate();
    },
  }));
  const removeBlock = useMutation(orpc.quotations.removeBlock.mutationOptions({
    onSuccess: () => { void invalidate(); toast(text("QUOTATION_BLOCK_REMOVED")); },
  }));
  const [dialog, setDialog] = useState<"item" | "block" | "post" | null>(null);
  const models = useQuery({ ...orpc.configs.models.queryOptions(), enabled: configurator });
  const modelName = (id: string) => models.data?.find((m) => m.id === id)?.name;

  // --- the timeline ---------------------------------------------------------------------------------------
  const events = useQuery({ ...orpc.quotations.timeline.list.queryOptions({ input: { id: v.id ?? "" } }), enabled: !!v.id });
  // Live SAP, so it may fail on its own without taking the events with it.
  const documents = useQuery({ ...orpc.quotations.timeline.documents.queryOptions({ input: { id: v.id ?? "" } }), enabled: !!v.id && v.posted, retry: false });
  const comment = useMutation(orpc.quotations.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  const [postError, setPostError] = useState<string | null>(null);
  const keys = v.journey.labels.map((s) => s.key);
  const dates = stepDates(chaptersOf(mergeEntries(events.data?.events, documents.data), keys), keys.length)
    .map((d) => (d === undefined ? undefined : formatDate(d, "dayMonth")));

  const actionError = post.error ?? mover.error ?? duplicate.error ?? remove.error ?? addBlock.error ?? duplicateBlock.error ?? removeBlock.error;
  const messages: PageMessage[] = [
    ...(actionError ? [{ id: "action", type: "Negative" as const, text: text("QUOTATION_ACTION_FAILED"), detail: actionError.message, group: String(data.Title) }] : []),
    ...timelineMessages({ readError: events.error, postError, group: text("QUOTATION_SECTION_TIMELINE"), section: "timeline" }, (k) => ui.getText(k)),
  ];

  const sap = me?.sap;
  const step = v.stepView;
  const header = {
    ...feature.detail.header,
    facets: feature.detail.header.facets?.map((f) => (f.field === "Step"
      ? { ...f, statusMapping: { [step.key]: { state: step.state, text: stepLabel(step, (k) => ui.getText(k)) } } } : f)),
    actions: () => (
      <>
        {v.moves.length ? (
          <MoveMenu moves={v.moves} lifecycle={lifecycle} design="Transparent" disabled={mover.pending || record.dirty}
            onMove={(to) => void mover.run(ref, to, { lifecycle }).catch(() => {})} />
        ) : null}
        {/* Staff post every quotation (spec §2); a workspace without SAP posts none. */}
        {!v.posted && editable && sap && canWrite(sap, "Quotations") && !me?.sapOptional ? (
          <Button design="Emphasized" icon="paper-plane" disabled={post.isPending || record.dirty || !record.formData.CardCode}
            tooltip={record.dirty ? text("QUOTATION_SAVE_FIRST") : !record.formData.CardCode ? text("QUOTATION_POST_NEEDS_CUSTOMER") : undefined}
            onClick={() => setDialog("post")}>{text("QUOTATION_POST")}</Button>
        ) : null}
        {v.posted && meta.printable ? <PrintActions entity="Quotations" docEntry={v.docEntry!} disabled={record.dirty} /> : null}
        {v.posted ? <CopyTo entity="Quotations" flows={meta.flows} rows={[data]} disabled={record.dirty} /> : null}
        {v.posted && meta.writable ? <CloseQuotations rows={[data]} disabled={record.dirty} onClosed={() => void invalidate()} /> : null}
        {v.id ? (
          <Button design="Transparent" icon="copy" disabled={duplicate.isPending} onClick={() => duplicate.mutate({ id: v.id! })}>
            {text("QUOTATION_DUPLICATE")}
          </Button>
        ) : null}
        {!v.posted && editable ? (
          <Button design="Transparent" icon="delete" disabled={remove.isPending}
            onClick={async () => {
              if (await confirm({
                title: text("QUOTATION_DELETE_TITLE"), message: text("QUOTATION_DELETE_MESSAGE", String(data.Title)),
                actionText: text("QUOTATION_DELETE"), destructive: true,
              })) remove.mutate({ id: v.id! });
            }}>{text("QUOTATION_DELETE")}</Button>
        ) : null}
      </>
    ),
  };

  return (
    <>
      <ObjectPage record={record} entity="Quotations" header={header} messages={messages}
        breadcrumbs={[{ text: text("NAV_QUOTATIONS"), to: "/quotations" }]}
        notice={
          // The timeline's column, so the bar sits over it.
          <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
            <JourneyBar side="internal" step={v.journey.step} next={v.journey.next} labels={v.journey.labels} dates={dates}
              {...journeyText(text, (k) => ui.getText(k), v.journey, String(v.header.CardName ?? ""))} />
          </div>
        }
        sectionTemplates={{
          lines: (ctx) => (
            <QuotationLines lines={ctx.formData.lines as ViewLine[]} editable={ctx.isEditMode} prices posted={v.posted}
              currency={v.header.DocCurrency ?? currency} modelName={modelName}
              onChange={(l) => ctx.updateField("lines", l)}
              onAddItem={() => setDialog("item")}
              onAddNew={() => ctx.updateField("lines", withLine(rows, viewLine({ kind: "new", ItemDescription: "", Quantity: 1 })))}
              // Blocks need the Configurator (spec §5.9) and a quotation Confire has a side of.
              onAddBlock={configurator && v.id ? () => guarded(() => setDialog("block")) : undefined}
              onOpenBlock={openBlock}
              onDuplicateBlock={configurator && v.id ? (cid) => guarded(() => duplicateBlock.mutate({ id: v.id!, configId: cid })) : undefined}
              onRemoveBlock={configurator && v.id ? (cid) => guarded(async () => {
                const b = rows.find((l) => l.kind === "block" && l.configId === cid);
                if (await confirm({
                  title: text("QUOTATION_BLOCK_REMOVE_TITLE"), message: text("QUOTATION_BLOCK_REMOVE_MESSAGE", b?.kind === "block" ? b.name : ""),
                  actionText: text("QUOTATION_REMOVE"), destructive: true,
                })) removeBlock.mutate({ id: v.id!, configId: cid });
              }) : undefined} />
          ),
          timeline: () => (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem", width: "100%" }}>
              <QuotationTimeline side="internal" currency={currency} lifecycle={lifecycle} chapters={v.journey.labels}
                events={v.id ? events.data?.events : []} loading={!!v.id && events.isPending}
                documents={documents.data} documentsError={documents.error as Error | null} canPreview={isAdmin}
                onOpenDocument={(entity, key) => void (entity === "Quotations"
                  ? navigate({ to: "/$slug/quotations/sap/$docEntry", params: { docEntry: String(key) } })
                  : navigate({ to: "/$slug/b1/$entity/$key", params: { entity, key: String(key) } }))} />
              <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
                {/* A comment on a SAP-made quotation makes its side; a file needs one already.
                    ponytail: no upload before the first comment there; upload by DocEntry if that is missed. */}
                <TimelineComposer side="internal" onError={setPostError}
                  onComment={(note, internal) => comment.mutateAsync({ ...ref, note, internal })}
                  onUpload={v.id ? (file, internal) => uploadFile(v.id!, file, internal).then(() => invalidate()) : undefined} />
              </div>
            </div>
          ),
        }} />
      {dialog === "item" ? (
        <Suspense fallback={null}>
          <CflDialog config={cfl.items({ title: text("QUOTATION_ADD_ITEM") })} initialSearch="" multiSelect
            onClose={() => setDialog(null)}
            onSelect={(picked) => {
              setDialog(null);
              record.update((r) => ({
                ...r,
                lines: picked.reduce<ViewLine[]>((ls, x) => withLine(ls, viewLine({
                  kind: "item", ItemCode: String(x.ItemCode), ItemDescription: String(x.ItemName ?? ""), Quantity: 1,
                })), r.lines as ViewLine[]),
              }));
            }} />
        </Suspense>
      ) : null}
      {dialog === "block" ? (
        <AddBlockDialog models={models.data ?? []} pending={addBlock.isPending} text={text} onClose={() => setDialog(null)}
          onAdd={(modelId, name) => addBlock.mutate({ id: v.id!, modelId, name }, { onSettled: () => setDialog(null) })} />
      ) : null}
      {dialog === "post" ? (
        <PostDialog text={text} onClose={() => setDialog(null)}
          onPost={(notify) => post.mutate({ id: v.id!, commandId: v.commandId!, ...(notify === undefined ? {} : { notify }) })} />
      ) : null}
    </>
  );
}

/** Add configured product: a model and the block's name; the configurator opens on it. */
function AddBlockDialog({ models, pending, text, onClose, onAdd }: {
  models: { id: string; name: string }[]; pending: boolean; text: T; onClose: () => void; onAdd: (modelId: string, name: string) => void;
}) {
  const [modelId, setModelId] = useState("");
  const chosen = modelId || models[0]?.id || "";
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? models.find((m) => m.id === chosen)?.name ?? "";
  return (
    <Dialog open headerText={text("QUOTATION_ADD_BLOCK")} onClose={onClose} style={{ width: "28rem" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" disabled={!chosen || !shown.trim() || pending} onClick={() => onAdd(chosen, shown.trim())}>{text("QUOTATION_ADD")}</Button>
        <Button design="Transparent" onClick={onClose}>{text("QUOTATION_CANCEL")}</Button>
      </>} />}>
      {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{text("QUOTATION_NO_MODELS")}</MessageStrip> : null}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{text("QUOTATION_BLOCK_MODEL")}</Label>}>
          <Select onChange={(e) => setModelId(e.detail.selectedOption.dataset.id ?? "")}>
            {models.map((m) => <Option key={m.id} data-id={m.id} selected={chosen === m.id}>{m.name}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label required>{text("QUOTATION_BLOCK_NAME")}</Label>}>
          <Input value={shown} maxlength={200} onInput={(e) => setName(e.target.value)} />
        </FormItem>
      </Form>
    </Dialog>
  );
}

/** Post to SAP: what posting does, and the workspace mailbox's "notify the client" when one is connected. */
function PostDialog({ text, onClose, onPost }: { text: T; onClose: () => void; onPost: (notify: boolean | undefined) => void }) {
  const notify = useNotifyClient("Quotations");
  return (
    <Dialog open headerText={text("QUOTATION_POST_TITLE")} onClose={onClose} style={{ width: "30rem" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" onClick={() => { onPost(notify.notify); onClose(); }}>{text("QUOTATION_POST")}</Button>
        <Button design="Transparent" onClick={onClose}>{text("QUOTATION_CANCEL")}</Button>
      </>} />}>
      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <Text>{text("QUOTATION_POST_MESSAGE")}</Text>
        {notify.control}
      </div>
    </Dialog>
  );
}
