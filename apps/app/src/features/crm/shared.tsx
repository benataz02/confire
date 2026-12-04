import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button, CheckBox, ComboBox, ComboBoxItem, DateTimePicker, Dialog, Form, FormItem, Input, Label, MessageStrip, Option,
  SegmentedButton, SegmentedButtonItem, Select, StepInput, TextArea, Timeline, TimelineItem,
} from "@ui5/webcomponents-react";
import { dealStepLabel, pipelineName, type DealStep } from "@confire/db/crm";
import { datePattern, formatLocale, timePattern } from "@confire/ui/format/format.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import "./crm.css"; // here, not in the routes: a route file's bare import stays in the entry

// What the CRM's pages share (CRM spec 2026-11-23 §5.3): the words, the activity timeline and its composer,
// the deal dialog. Every write goes to the crm.* procedures; the server's crm.ts and deals.ts write.

export type T = (key: string, ...params: string[]) => string;
export function useT(): T {
  const i18n = useI18n();
  return (key, ...params) => i18n.getText(key, ...params);
}

/** Everything a CRM write may have changed, refetched. */
export function useCrmInvalidate() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: orpc.crm.key() });
}

export const dateTime = (v: Date | string | null | undefined) =>
  v ? new Date(v).toLocaleString(formatLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
export const dateOnly = (v: Date | string | null | undefined) =>
  v ? new Date(v).toLocaleDateString(formatLocale(), { day: "numeric", month: "short", year: "numeric" }) : "";

/** A DateTimePicker's value (`yyyy-MM-dd'T'HH:mm`, local) and back. */
export const PICKER_FORMAT = "yyyy-MM-dd'T'HH:mm";
export const toPicker = (d: Date | null) => {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
export const fromPicker = (v: string) => (v ? new Date(v) : null);
/** Tomorrow at nine: where a date the user still has to pick starts. */
export const tomorrowNine = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };

/** A pipeline's step by key, worded. */
export const stepWords = (steps: readonly DealStep[], key: string, t: (k: string) => string) => {
  const s = steps.find((x) => x.key === key);
  return s ? dealStepLabel(s, t) : key;
};

// --- activities ----------------------------------------------------------------------------------

export type ActivityRow = {
  id: string; kind: string; outcome: string | null; note: string | null; payload: { from: string; to: string } | null;
  dueAt: Date | string | null; doneAt: Date | string | null; createdAt: Date | string; userName: string | null;
  personId?: string | null; dealId?: string | null;
};

const KIND_ICON: Record<string, string> = {
  call: "call", meeting: "appointment-2", email: "email", note: "notes", task: "task", move: "process",
};

/** A company's or a deal's history, newest first. An open task carries Done; a move names its steps
 *  (`steps`: the deal's pipeline, when there is one). */
export function ActivityTimeline({ rows, steps = [], actions }: {
  rows: ActivityRow[]; steps?: readonly DealStep[];
  /** more a logged activity offers (phase 2's Fill from notes, Draft follow-up) */
  actions?: (row: ActivityRow) => ReactNode;
}) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const complete = useMutation(orpc.crm.activities.complete.mutationOptions({ onSuccess: invalidate }));
  if (!rows.length) return <Label wrappingType="Normal">{t("CRM_NO_ACTIVITY")}</Label>;
  return (
    <Timeline accessibleName={t("CRM_ACTIVITIES")}>
      {rows.map((a) => {
        const open = a.dueAt !== null && a.doneAt === null;
        const title = a.kind === "move" && a.payload
          ? t("CRM_MOVED", stepWords(steps, a.payload.from, t), stepWords(steps, a.payload.to, t))
          : [t(`CRM_KIND_${a.kind.toUpperCase()}`), a.outcome ? t(`CRM_OUTCOME_${a.outcome.toUpperCase()}`) : null].filter(Boolean).join(" · ");
        const when = open ? t("CRM_DUE", dateTime(a.dueAt)) : dateTime(a.doneAt ?? a.createdAt);
        return (
          <TimelineItem key={a.id} icon={KIND_ICON[a.kind] ?? "activity-items"} name={a.userName ?? undefined}
            titleText={title} subtitleText={when}
            state={open ? (new Date(a.dueAt!) < new Date() ? "Critical" : "Information") : "None"}>
            {a.note ? <div style={{ whiteSpace: "pre-wrap" }}>{a.note}</div> : null}
            {open ? (
              <Button design="Transparent" icon="accept" disabled={complete.isPending}
                onClick={() => complete.mutate({ id: a.id, done: true })}>{t("CRM_TASK_DONE")}</Button>
            ) : actions?.(a)}
          </TimelineItem>
        );
      })}
    </Timeline>
  );
}

const COMPOSER_KINDS = ["note", "call", "meeting", "email", "task"] as const;
type ComposerKind = (typeof COMPOSER_KINDS)[number];

/** Log a note, call, meeting or email, or set a task — inline, above the timeline. A task needs its date;
 *  a meeting may carry one (a meeting still to come is an open task). */
export function ActivityComposer({ companyId, dealId, people }: {
  companyId: string; dealId?: string; people: { id: string; name: string }[];
}) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const [kind, setKind] = useState<ComposerKind>("note");
  const [note, setNote] = useState("");
  const [due, setDue] = useState<Date | null>(null);
  const [personId, setPersonId] = useState<string>("");
  const create = useMutation(orpc.crm.activities.create.mutationOptions({
    onSuccess: () => { setNote(""); setDue(null); invalidate(); toast(t("CRM_LOGGED")); },
  }));
  const dated = kind === "task" || kind === "meeting";
  const blocked = (kind === "task" && !due) || (!note.trim() && kind !== "meeting" && kind !== "task");
  return (
    <div className="confire-crm-composer">
      <SegmentedButton accessibleName={t("CRM_ACTIVITY_KIND")}
        onSelectionChange={(e) => setKind(((e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.kind ?? "note") as ComposerKind)}>
        {COMPOSER_KINDS.map((k) => (
          <SegmentedButtonItem key={k} data-kind={k} icon={KIND_ICON[k]} selected={kind === k}>{t(`CRM_KIND_${k.toUpperCase()}`)}</SegmentedButtonItem>
        ))}
      </SegmentedButton>
      <TextArea rows={2} growing growingMaxRows={6} value={note} placeholder={t(`CRM_COMPOSER_${kind.toUpperCase()}`)}
        accessibleName={t("CRM_NOTE")} maxlength={4000} onInput={(e) => setNote(e.target.value)} />
      <div className="confire-crm-composer-row">
        {people.length ? (
          <Select accessibleName={t("CRM_PERSON")} onChange={(e) => setPersonId(e.detail.selectedOption.dataset.id ?? "")}>
            <Option data-id="" selected={!personId}>{t("CRM_NO_PERSON")}</Option>
            {people.map((p) => <Option key={p.id} data-id={p.id} selected={personId === p.id}>{p.name}</Option>)}
          </Select>
        ) : null}
        {dated ? (
          <DateTimePicker valueFormat={PICKER_FORMAT} displayFormat={`${datePattern()} ${timePattern()}`} value={toPicker(due)} accessibleName={t("CRM_DUE_AT")}
            placeholder={t("CRM_DUE_AT")} onChange={(e) => setDue(fromPicker(e.detail.value))} />
        ) : null}
        <span style={{ flex: 1 }} />
        <Button design="Emphasized" disabled={blocked || create.isPending}
          onClick={() => create.mutate({ companyId, dealId: dealId ?? null, personId: personId || null, kind, note: note || null, dueAt: dated ? due : null })}>
          {t(kind === "task" ? "CRM_ADD_TASK" : "CRM_LOG")}
        </Button>
      </div>
      {create.error ? <MessageStrip design="Negative" hideCloseButton>{create.error.message}</MessageStrip> : null}
    </div>
  );
}

// --- deals ---------------------------------------------------------------------------------------

/** New deal: a name, its company (fixed on a company's page), the pipeline (the default first) and a
 *  value. Opens the deal on create. */
export function DealDialog({ open, onClose, onCreated, company }: {
  open: boolean; onClose: () => void; onCreated: (id: string) => void;
  /** the company's page: no picker */
  company?: { id: string; name: string };
}) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const pipelines = useQuery({ ...orpc.crm.pipelines.list.queryOptions(), enabled: open });
  const [search, setSearch] = useState("");
  const companies = useQuery({
    ...orpc.crm.companies.rows.queryOptions({ input: { query: { select: [], filter: [], orderby: [], search }, top: 20 } }),
    enabled: open && !company,
  });
  const [companyId, setCompanyId] = useState(company?.id ?? "");
  const [name, setName] = useState(company?.name ?? "");
  const [pipelineId, setPipelineId] = useState("");
  const [value, setValue] = useState<number | null>(null);
  const create = useMutation(orpc.crm.deals.create.mutationOptions({
    onSuccess: (r) => { invalidate(); toast(t("CRM_DEAL_CREATED")); onCreated(r.id); },
  }));
  const chosen = pipelineId || pipelines.data?.[0]?.id || "";
  return (
    <Dialog open={open} headerText={t("CRM_NEW_DEAL")} onClose={onClose} style={{ width: "28rem" }}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", width: "100%", padding: "0.25rem 0" }}>
          <Button design="Emphasized" disabled={!companyId || !name.trim() || create.isPending}
            onClick={() => create.mutate({ companyId, name, pipelineId: chosen || null, value })}>{t("CRM_CREATE")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        {company ? null : (
          <FormItem labelContent={<Label required>{t("CRM_COMPANY")}</Label>}>
            <ComboBox value={companies.data?.rows.find((c) => c.id === companyId)?.name ?? search} filter="None" loading={companies.isFetching}
              onInput={(e) => { setSearch(e.target.value); setCompanyId(""); }}
              onSelectionChange={(e) => {
                const id = (e.detail.item as HTMLElement | null)?.dataset.id ?? "";
                setCompanyId(id);
                const c = companies.data?.rows.find((r) => r.id === id);
                if (c && !name.trim()) setName(c.name);
              }}>
              {(companies.data?.rows ?? []).map((c) => <ComboBoxItem key={c.id} data-id={c.id} text={c.name} additionalText={c.domain ?? undefined} />)}
            </ComboBox>
          </FormItem>
        )}
        <FormItem labelContent={<Label required>{t("CRM_DEAL_NAME")}</Label>}>
          <Input value={name} maxlength={200} onInput={(e) => setName(e.target.value)} />
        </FormItem>
        {(pipelines.data?.length ?? 0) > 1 ? (
          <FormItem labelContent={<Label>{t("CRM_PIPELINE")}</Label>}>
            <Select onChange={(e) => setPipelineId(e.detail.selectedOption.dataset.id ?? "")}>
              {pipelines.data!.map((p) => <Option key={p.id} data-id={p.id} selected={chosen === p.id}>{pipelineName(p.name, t)}</Option>)}
            </Select>
          </FormItem>
        ) : null}
        <FormItem labelContent={<Label>{t("CRM_VALUE")}</Label>}>
          <StepInput value={value ?? 0} min={0} step={1000} onChange={(e) => setValue(e.target.value || null)} />
        </FormItem>
      </Form>
      {create.error ? <MessageStrip design="Negative" hideCloseButton>{create.error.message}</MessageStrip> : null}
    </Dialog>
  );
}

/** A CheckBox whose label says when it was ticked. */
export function DatedCheck({ text, at, onChange, disabled }: { text: string; at: Date | string | null; onChange: (on: boolean) => void; disabled?: boolean }) {
  const t = useT();
  return <CheckBox text={at ? t("CRM_CHECKED_ON", text, dateOnly(at)) : text} checked={!!at} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
}
