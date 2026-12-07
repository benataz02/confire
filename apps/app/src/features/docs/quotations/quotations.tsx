import { lazy, Suspense, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, Dialog, Form, FormItem, Input, Label, MessageStrip, Option, Select, Text } from "@ui5/webcomponents-react";
import type { ViewLine } from "@confire/db/schema";
import { lifecycleOf, stepState } from "@confire/db/lifecycle";
import { canWrite } from "@confire/db/sap-access";
import { QuotationLines } from "@confire/ui/quotation/QuotationLines.tsx";
import { viewLine, withLine } from "@confire/ui/quotation/lines.ts";
import { QuotationTimeline, TimelineComposer } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { confirm, errorBox } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { withMail } from "@confire/ui/feedback/mailToast.ts";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { EntityFeature, FormContext, HeaderActionContext, ListColumn, Row, Section } from "@confire/ui/types.ts";
import { meQuery, orpc, useCurrency } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { useNotifyClient } from "../../../shell/NotifyClient.tsx";
import { documentFeature, MINE_FILTER, useMoveTo } from "../documents.tsx";
import { localizeFeature, type AdminText } from "../localize.ts";

// The Quotations feature, declared (quotations spec §5.2, §5.8) as documents.tsx declares SAP's: the Sales
// Quotations document feature with Confire's columns on its list (the step, from the portal) — one list for drafts
// and SAP's alike, whose views stay `b1:Quotations`'s, so a workspace keeps the views it saved on SAP's list — and on
// the draft's page Confire's actions, the lines a section template (QuotationLines, which knows blocks) and the
// timeline, a portal customer's only. A posted quotation is SAP's: documents.tsx's own page (Print, Copy to, Close).
// The record (QuotationPage's rowOf) is the draft's header plus Confire's side: `id`, `Step`, `moves`, `commandId`,
// `lines`, `FromPortal`, `OnPortal`, `Title`. A draft is always editing, so `isEditMode` is "editable".

const CflDialog = lazy(() => import("@confire/ui/cfl/CflDialog.tsx"));

/** Every step a page may show, Beas' too (the server answers which apply). */
const LC = lifecycleOf({ beas: true });

/** A refused action: a message box, as CloseQuotations' is — a button has no field to put it on. */
function useFailed() {
  const i18n = useI18n();
  return (e: Error) => void errorBox({ title: i18n.getText("QUOTATION_ACTION_FAILED"), message: e.message });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: orpc.quotations.key() });
}

// --- the header's actions ---------------------------------------------------------------------------

/** A draft's actions. Every one writes the quotation at once, so unsaved edits disable it (a stale save). */
function QuotationActions({ ctx }: { ctx: HeaderActionContext }) {
  const i18n = useI18n();
  const r = ctx.formData;
  const id = String(r.id);
  const me = useQuery(meQuery).data;
  const mover = useMoveTo();
  // Staff post every quotation (spec §2); a workspace without SAP posts none.
  const post = ctx.isEditMode && !!me?.sap && canWrite(me.sap, "Quotations") && !me.sapOptional;
  return (
    <>
      {post ? <Post r={r} dirty={ctx.dirty} /> : null}
      <Duplicate id={id} />
      {/* A customer's sent draft is declined, never deleted: it is the customer's record too. */}
      {(r.moves as string[]).includes("declined") ? (
        <Button design="Transparent" icon="decline" disabled={ctx.dirty || mover.pending} onClick={() => mover.run(id, "declined")}>
          {i18n.getText("QUOTATION_DECLINE")}
        </Button>
      ) : ctx.isEditMode && !r.FromPortal ? <Delete id={id} title={String(r.Title)} /> : null}
    </>
  );
}

/** Post to SAP. The commandId is the one `get` answered: a retry never makes a second SAP document. */
function Post({ r, dirty }: { r: Row; dirty: boolean }) {
  const i18n = useI18n();
  const invalidate = useInvalidate();
  const [open, setOpen] = useState(false);
  const post = useMutation(orpc.quotations.post.mutationOptions({
    onSuccess: (p) => {
      toast(withMail(i18n.getText("QUOTATION_POSTED", String(p.docNum ?? p.docEntry)), p.mail, (k, ...a) => i18n.getText(k, ...a)));
      void invalidate();
    },
    onError: useFailed(),
  }));
  return (
    <>
      <Button design="Emphasized" icon="paper-plane" disabled={post.isPending || dirty || !r.CardCode}
        tooltip={dirty ? i18n.getText("QUOTATION_SAVE_FIRST") : !r.CardCode ? i18n.getText("QUOTATION_POST_NEEDS_CUSTOMER") : undefined}
        onClick={() => setOpen(true)}>{i18n.getText("QUOTATION_POST")}</Button>
      {open ? (
        <PostDialog onClose={() => setOpen(false)}
          onPost={(notify) => post.mutate({ id: String(r.id), commandId: String(r.commandId), ...(notify === undefined ? {} : { notify }) })} />
      ) : null}
    </>
  );
}

/** What posting does, and the workspace mailbox's "notify the client" when one is connected. */
function PostDialog({ onClose, onPost }: { onClose: () => void; onPost: (notify: boolean | undefined) => void }) {
  const i18n = useI18n();
  const notify = useNotifyClient("Quotations");
  return (
    <Dialog open headerText={i18n.getText("QUOTATION_POST_TITLE")} onClose={onClose} style={{ width: "30rem" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" onClick={() => { onPost(notify.notify); onClose(); }}>{i18n.getText("QUOTATION_POST")}</Button>
        <Button design="Transparent" onClick={onClose}>{i18n.getText("QUOTATION_CANCEL")}</Button>
      </>} />}>
      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <Text>{i18n.getText("QUOTATION_POST_MESSAGE")}</Text>
        {notify.control}
      </div>
    </Dialog>
  );
}

function Duplicate({ id }: { id: string }) {
  const i18n = useI18n();
  const invalidate = useInvalidate();
  const navigate = useNavigate({ from: "/$slug" });
  const duplicate = useMutation(orpc.quotations.duplicate.mutationOptions({
    onSuccess: (r) => {
      void invalidate();
      toast(i18n.getText("QUOTATION_DUPLICATED"));
      void navigate({ to: "/$slug/quotations/drafts/$id", params: { id: r.id } });
    },
    onError: useFailed(),
  }));
  return (
    <Button design="Transparent" icon="copy" disabled={duplicate.isPending} onClick={() => duplicate.mutate({ id })}>
      {i18n.getText("QUOTATION_DUPLICATE")}
    </Button>
  );
}

function Delete({ id, title }: { id: string; title: string }) {
  const i18n = useI18n();
  const invalidate = useInvalidate();
  const navigate = useNavigate({ from: "/$slug" });
  const remove = useMutation(orpc.quotations.remove.mutationOptions({
    onSuccess: () => {
      void invalidate();
      toast(i18n.getText("QUOTATION_DELETED"));
      void navigate({ to: "/$slug/quotations", ignoreBlocker: true });
    },
    onError: useFailed(),
  }));
  return (
    <Button design="Transparent" icon="delete" disabled={remove.isPending}
      onClick={async () => {
        if (await confirm({
          title: i18n.getText("QUOTATION_DELETE_TITLE"), message: i18n.getText("QUOTATION_DELETE_MESSAGE", title),
          actionText: i18n.getText("QUOTATION_DELETE"), destructive: true,
        })) remove.mutate({ id });
      }}>{i18n.getText("QUOTATION_DELETE")}</Button>
  );
}

// --- the sections -----------------------------------------------------------------------------------

/** The lines with their blocks. A block action writes the quotation at once, so unsaved edits come first. */
function Lines({ ctx }: { ctx: FormContext }) {
  const i18n = useI18n();
  const invalidate = useInvalidate();
  const failed = useFailed();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const r = ctx.formData;
  const rows = r.lines as ViewLine[];
  const id = String(r.id);
  // Blocks need the Configurator (spec §5.9).
  const blocks = !!useQuery(meQuery).data?.license?.configurator;
  const models = useQuery({ ...orpc.configs.models.queryOptions(), enabled: blocks });
  const [dialog, setDialog] = useState<"item" | "block" | null>(null);
  const openBlock = (cid: string) => void navigate({ to: "/$slug/quotations/drafts/$id/configurations/$cid", params: { id, cid } });
  const addBlock = useMutation(orpc.quotations.addBlock.mutationOptions({ onSuccess: (b) => { void invalidate(); openBlock(b.configId); }, onError: failed }));
  const duplicateBlock = useMutation(orpc.quotations.duplicateBlock.mutationOptions({
    onSuccess: () => { void invalidate(); toast(i18n.getText("QUOTATION_BLOCK_DUPLICATED")); }, onError: failed,
  }));
  const removeBlock = useMutation(orpc.quotations.removeBlock.mutationOptions({
    onSuccess: () => { void invalidate(); toast(i18n.getText("QUOTATION_BLOCK_REMOVED")); }, onError: failed,
  }));
  const guarded = (run: () => unknown) => (ctx.dirty ? toast(i18n.getText("QUOTATION_SAVE_FIRST")) : run());

  return (
    <>
      <QuotationLines lines={rows} editable={ctx.isEditMode} prices
        currency={(r.DocCurrency as string | undefined) ?? currency} modelName={(m) => models.data?.find((x) => x.id === m)?.name}
        onChange={(l) => ctx.updateField("lines", l)}
        onAddItem={() => setDialog("item")}
        onAddNew={() => ctx.updateField("lines", withLine(rows, viewLine({ kind: "new", ItemDescription: "", Quantity: 1 })))}
        onAddBlock={blocks ? () => guarded(() => setDialog("block")) : undefined}
        onOpenBlock={openBlock}
        onDuplicateBlock={blocks ? (cid) => guarded(() => duplicateBlock.mutate({ id, configId: cid })) : undefined}
        onRemoveBlock={blocks ? (cid) => guarded(async () => {
          const b = rows.find((l) => l.kind === "block" && l.configId === cid);
          if (await confirm({
            title: i18n.getText("QUOTATION_BLOCK_REMOVE_TITLE"),
            message: i18n.getText("QUOTATION_BLOCK_REMOVE_MESSAGE", b?.kind === "block" ? b.name : ""),
            actionText: i18n.getText("QUOTATION_REMOVE"), destructive: true,
          })) removeBlock.mutate({ id, configId: cid });
        }) : undefined} />
      {dialog === "item" ? (
        <Suspense fallback={null}>
          <CflDialog config={cfl.salesItems({ title: i18n.getText("QUOTATION_ADD_ITEM") })} initialSearch="" multiSelect
            onClose={() => setDialog(null)}
            onSelect={(picked) => {
              setDialog(null);
              ctx.update((x) => ({
                ...x,
                lines: picked.reduce<ViewLine[]>((ls, p) => withLine(ls, viewLine({
                  kind: "item", ItemCode: String(p.ItemCode), ItemDescription: String(p.ItemName ?? ""), Quantity: 1,
                })), x.lines as ViewLine[]),
              }));
            }} />
        </Suspense>
      ) : null}
      {dialog === "block" ? (
        <AddBlockDialog models={models.data ?? []} pending={addBlock.isPending} onClose={() => setDialog(null)}
          onAdd={(modelId, name) => addBlock.mutate({ id, modelId, name }, { onSettled: () => setDialog(null) })} />
      ) : null}
    </>
  );
}

/** Add configured product: a model and the block's name; the configurator opens on it. */
function AddBlockDialog({ models, pending, onClose, onAdd }: {
  models: { id: string; name: string }[]; pending: boolean; onClose: () => void; onAdd: (modelId: string, name: string) => void;
}) {
  const i18n = useI18n();
  const [modelId, setModelId] = useState("");
  const chosen = modelId || models[0]?.id || "";
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? models.find((m) => m.id === chosen)?.name ?? "";
  return (
    <Dialog open headerText={i18n.getText("QUOTATION_ADD_BLOCK")} onClose={onClose} style={{ width: "28rem" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" disabled={!chosen || !shown.trim() || pending} onClick={() => onAdd(chosen, shown.trim())}>{i18n.getText("QUOTATION_ADD")}</Button>
        <Button design="Transparent" onClick={onClose}>{i18n.getText("QUOTATION_CANCEL")}</Button>
      </>} />}>
      {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{i18n.getText("QUOTATION_NO_MODELS")}</MessageStrip> : null}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{i18n.getText("QUOTATION_BLOCK_MODEL")}</Label>}>
          <Select onChange={(e) => setModelId(e.detail.selectedOption.dataset.id ?? "")}>
            {models.map((m) => <Option key={m.id} data-id={m.id} selected={chosen === m.id}>{m.name}</Option>)}
          </Select>
        </FormItem>
        <FormItem labelContent={<Label required>{i18n.getText("QUOTATION_BLOCK_NAME")}</Label>}>
          <Input value={shown} maxlength={200} onInput={(e) => setName(e.target.value)} />
        </FormItem>
      </Form>
    </Dialog>
  );
}

/** The conversation with a portal customer. A failed read is the page's message (QuotationPage); a refused comment or
 *  file a message box. */
function Timeline({ ctx }: { ctx: FormContext }) {
  const ui = useUiI18n();
  const invalidate = useInvalidate();
  const currency = useCurrency();
  const id = String(ctx.formData.id);
  const events = useQuery(orpc.quotations.timeline.list.queryOptions({ input: { id } }));
  const comment = useMutation(orpc.quotations.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem", width: "100%" }}>
      <QuotationTimeline side="internal" currency={currency} lifecycle={LC} events={events.data?.events} loading={events.isPending} />
      <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
        <TimelineComposer side="internal"
          onError={(m) => void (m && errorBox({ title: ui.getText("UI_COMMENT_REFUSED"), message: m }))}
          onComment={(note, internal) => comment.mutateAsync({ id, note, internal })}
          onUpload={(file, internal) => uploadFile(id, file, internal).then(() => invalidate())} />
      </div>
    </div>
  );
}

// --- the feature ------------------------------------------------------------------------------------

export function quotationsFeature(t: AdminText, ui: (key: string) => string): EntityFeature {
  const base = documentFeature("Quotations", { label: "Quotations", one: "quotation", icon: "sales-quote" });
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  const confire: ListColumn[] = [
    // Confire's: a filter on it lists Confire's sides only.
    { key: "FromPortal", label: t("QUOTATION_COL_FROM_PORTAL"), type: "enum", hidden: true, options: yesNo },
  ];
  const at = base.list.columns.findIndex((c) => c.key === "DocumentStatus");
  const sections: Section[] = [
    ...base.detail.sections.filter((s) => s.id === "general"),
    { id: "lines", label: "Lines" },
    // Held only with a customer on the portal (quotations.get's `onPortal`): a conversation needs someone there.
    { id: "timeline", label: t("QUOTATION_SECTION_TIMELINE"), visible: (r) => r.OnPortal === true },
  ];
  const f: EntityFeature = {
    ...base,
    list: {
      ...base.list,
      title: "Quotations",
      columns: [...base.list.columns.slice(0, at), ...confire, ...base.list.columns.slice(at)],
      filterFields: [
        ...(base.list.filterFields ?? []).filter((x) => x.key !== MINE_FILTER.key),
        { key: "FromPortal" }, MINE_FILTER,
      ],
    },
    detail: {
      ...base.detail,
      header: {
        // Title: quotationName, put on the record by the page; the step is a status facet.
        titleField: "Title",
        subtitleFields: ["CardName", "NumAtCard"],
        facets: [
          {
            field: "Step", type: "status", label: t("QUOTATION_COL_STEP"),
            statusMapping: Object.fromEntries(LC.steps.map((s) => [s.key, { state: stepState(LC, s.key), text: stepLabel(s, ui) }])),
          },
          ...(base.detail.header.facets ?? []),
        ],
        actions: (ctx) => <QuotationActions ctx={ctx} />,
      },
      sections,
      templates: {
        sectionTemplates: {
          lines: (ctx) => <Lines ctx={ctx} />,
          timeline: (ctx) => <Timeline ctx={ctx} />,
        },
      },
    },
  };
  return localizeFeature(f, t);
}
