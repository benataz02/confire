import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Button, CheckBox, DateTimePicker, Dialog, Form, FormItem, Icon, Input, Label, Link, MessageStrip, ObjectStatus, StepInput, Text, TextArea,
} from "@ui5/webcomponents-react";
import type { Fact, Fit, FitReason, Intent } from "@confire/db/crm";
import { toast } from "@confire/ui/feedback/toast.ts";
import { client, orpc } from "../../orpc.ts";
import { datePattern, timePattern } from "@confire/ui/format/format.ts";
import { dateOnly, fromPicker, PICKER_FORMAT, toPicker, useCrmInvalidate, useT, type ActivityRow, type T } from "./shared.tsx";
import "./crm.css";

// Phase 2 of the CRM (spec 2026-11-23 §5.4) on the app's shells: fit and intent shown apart, each fit
// reason with the fact and quote it rests on; Find companies; Fill from notes and Draft follow-up. The
// server keeps a web fact only when a fetched page holds its quote, so every ✦ here links to that page.

type Settings = Awaited<ReturnType<typeof client.crm.settings.get>>;

/** The CRM settings every member reads (fit's wording: the rubric's questions, the ICP's rules). */
export const useCrmSettings = () => useQuery({ ...orpc.crm.settings.get.queryOptions(), staleTime: 60_000 });

/** A fact's name: its rubric question when it is one, else its key. */
export const factLabel = (key: string, s: Settings | undefined) => s?.rubric.find((q) => q.key === key)?.question ?? key;

const reasonText = (r: FitReason, s: Settings | undefined, t: T) => {
  switch (r.code) {
    case "country": return t("CRM_FIT_COUNTRY", s?.icp.countries.join(", ") ?? "");
    case "region": return t("CRM_FIT_REGION", s?.icp.regions.join(", ") ?? "");
    case "employees": return t("CRM_FIT_EMPLOYEES", s?.icp.employees.join(", ") ?? "");
    case "cnae": return t("CRM_FIT_CNAE", s?.icp.cnae.join(", ") ?? "");
    case "sap_b1": return t("CRM_FIT_SAP_B1");
    case "rubric": return factLabel(r.key ?? "", s);
  }
};

/** The ✦ of a fact the web gave: the page it was read off, the quote on hover and beside it. */
export function SourceMark({ fact }: { fact: Fact }) {
  const t = useT();
  if (!("url" in fact.source)) return null;
  const host = (() => { try { return new URL(fact.source.url).host.replace(/^www\./, ""); } catch { return fact.source.url; } })();
  return (
    <Link href={fact.source.url} target="_blank" className="confire-crm-ai-mark" title={fact.source.quote}
      accessibleName={t("CRM_SOURCE_OF", host)}>
      <Icon name="ai" mode="Decorative" />{host}
    </Link>
  );
}

/** Fit (the workspace's rules and rubric, reason by reason) beside intent (dated signals). Never one
 *  number: the score only orders the desk and the review queue. */
export function FitIntent({ fit, facts, intent }: { fit: Fit | null; facts: Record<string, Fact>; intent: Intent[] }) {
  const t = useT();
  const settings = useCrmSettings();
  return (
    <div className="confire-crm-fit">
      <section aria-label={t("CRM_FIT")}>
        <h3 className="confire-crm-section-title">{t("CRM_FIT")}</h3>
        {fit?.reasons.length ? (
          <ul className="confire-crm-reasons">
            {fit.reasons.map((r, i) => {
              const f = r.fact ? facts[r.fact] : undefined;
              const web = f && "url" in f.source ? f.source : null;
              return (
                <li key={i}>
                  {/* "None" has no default icon: give the unknowns one, so the column reads as one list. */}
                  <ObjectStatus showDefaultIcon state={r.ok === true ? "Positive" : r.ok === false ? "Negative" : "None"}
                    icon={r.ok == null ? <Icon name="question-mark" mode="Decorative" /> : undefined}>
                    {t(r.ok === true ? "CRM_FIT_YES" : r.ok === false ? "CRM_FIT_NO" : "CRM_FIT_UNKNOWN")}
                  </ObjectStatus>
                  <div>
                    <Text>{reasonText(r, settings.data, t)}</Text>
                    {web ? <blockquote className="confire-crm-quote">“{web.quote}” <SourceMark fact={f!} /></blockquote> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <Text className="confire-crm-muted">{t("CRM_FIT_NONE")}</Text>}
      </section>
      <section aria-label={t("CRM_INTENT")}>
        <h3 className="confire-crm-section-title">{t("CRM_INTENT")}</h3>
        {intent.length ? (
          <ul className="confire-crm-signals">
            {intent.map((s, i) => (
              <li key={i}>
                <time className="confire-crm-date">{dateOnly(s.at)}</time>
                <div>
                  <Text className="confire-crm-person-name">{t(`CRM_SIGNAL_${s.kind.toUpperCase()}`)}</Text>
                  {s.text ? <Text className="confire-crm-signal-text" title={s.text}>{s.text}</Text> : null}
                  {"url" in s && s.url ? <Link href={s.url} target="_blank">{t("CRM_SIGNAL_OPEN")}</Link> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : <Text className="confire-crm-muted">{t("CRM_INTENT_NONE")}</Text>}
      </section>
    </div>
  );
}

// --- Find companies --------------------------------------------------------------------------------

/** Companies → Find companies: a brief and filters; the run works in the background and its proposals
 *  land in To review. */
export function FindCompaniesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const settings = useCrmSettings();
  const [brief, setBrief] = useState("");
  const [theirstack, setTheirstack] = useState(true);
  const [web, setWeb] = useState(true);
  const [country, setCountry] = useState("ES");
  const [provinces, setProvinces] = useState("");
  const [max, setMax] = useState(20);
  const [research, setResearch] = useState(false);
  const start = useMutation(orpc.crm.runs.start.mutationOptions({
    onSuccess: () => { invalidate(); toast(t("CRM_RUN_STARTED")); onClose(); void navigate({ to: "/$slug/crm/runs" }); },
  }));
  const tsKey = settings.data?.keys.theirstack || settings.data?.serverTheirstack;
  const sources = [...(theirstack && tsKey ? ["theirstack" as const] : []), ...(web ? ["web" as const] : [])];
  return (
    <Dialog open={open} headerText={t("CRM_FIND_COMPANIES")} onClose={onClose} style={{ width: "34rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={brief.trim().length < 3 || !sources.length || !/^[A-Za-z]{2}$/.test(country) || start.isPending}
            onClick={() => start.mutate({
              brief, filters: {
                sources, country: country.toUpperCase(), max, research,
                provinces: provinces.split(",").map((p) => p.trim()).filter((p) => p.length >= 2).slice(0, 10),
              },
            })}>{t("CRM_RUN_START")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label required>{t("CRM_RUN_BRIEF")}</Label>}>
          <TextArea rows={3} value={brief} maxlength={1000} placeholder={t("CRM_RUN_BRIEF_PLACEHOLDER")} onInput={(e) => setBrief(e.target.value)} />
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_RUN_SOURCES")}</Label>}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <CheckBox text={t("CRM_SOURCE_THEIRSTACK")} checked={theirstack && !!tsKey} disabled={!tsKey} onChange={(e) => setTheirstack(e.target.checked)} />
            {!tsKey ? <Text className="confire-crm-muted">{t("CRM_SOURCE_THEIRSTACK_NO_KEY")}</Text> : null}
            <CheckBox text={t("CRM_SOURCE_WEB")} checked={web} onChange={(e) => setWeb(e.target.checked)} />
          </div>
        </FormItem>
        <FormItem labelContent={<Label required>{t("CRM_COUNTRY")}</Label>}>
          <Input value={country} maxlength={2} style={{ width: "5rem" }} onInput={(e) => setCountry(e.target.value)} />
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_RUN_PROVINCES")}</Label>}>
          <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
            <Input value={provinces} placeholder="Gipuzkoa, Navarra" onInput={(e) => setProvinces(e.target.value)} />
            <Text className="confire-crm-muted">{t("CRM_RUN_PROVINCES_HINT")}</Text>
          </div>
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_RUN_MAX")}</Label>}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <StepInput value={max} min={1} max={50} onChange={(e) => setMax(e.target.value || 1)} />
            <Text className="confire-crm-muted">{t("CRM_RUN_MAX_HINT")}</Text>
          </div>
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_RUN_RESEARCH")}</Label>}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <CheckBox text={t("CRM_RUN_RESEARCH_NOW")} checked={research} onChange={(e) => setResearch(e.target.checked)} />
            <Text className="confire-crm-muted">{t("CRM_RUN_RESEARCH_HINT")}</Text>
          </div>
        </FormItem>
      </Form>
      {start.error ? <MessageStrip design="Negative" hideCloseButton>{start.error.message}</MessageStrip> : null}
    </Dialog>
  );
}

// --- after a call ----------------------------------------------------------------------------------

type Ctx = { companyId: string; personId: string | null; dealId: string | null; person?: { title: string | null } | null; qualification?: Record<string, string | undefined> };

/** Fill from notes: what the note proposes, before → after, each line ticked to apply; Accept applies the
 *  ticked ones through the usual procedures (a task, the person's title, the deal's qualification, an
 *  email permission with this note as evidence). */
function FillFromNotesDialog({ activityId, ctx, onClose }: { activityId: string; ctx: Ctx; onClose: () => void }) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const q = useQuery({ ...orpc.crm.activities.fillFromNotes.queryOptions({ input: { id: activityId } }), staleTime: Infinity, retry: false });
  const [off, setOff] = useState<Set<string>>(new Set());
  const [due, setDue] = useState<Date | null>(null);
  const apply = useMutation({
    mutationFn: async () => {
      const p = q.data!;
      const on = (k: string) => !off.has(k);
      if (p.next && on("next")) {
        await client.crm.activities.create({
          companyId: ctx.companyId, personId: ctx.personId, dealId: ctx.dealId, kind: p.next.kind === "meeting" ? "meeting" : p.next.kind === "call" ? "call" : "task",
          note: p.next.note || null, dueAt: due ?? fromPicker(p.next.dueAt) ?? null,
        });
      }
      if (p.personTitle && ctx.personId && on("title")) await client.crm.people.update({ id: ctx.personId, title: p.personTitle });
      const qual = Object.fromEntries((["problem", "decider", "timeline"] as const).filter((k) => p[k] && on(k)).map((k) => [k, p[k]!]));
      if (ctx.dealId && Object.keys(qual).length) await client.crm.deals.update({ id: ctx.dealId, qualification: qual });
      if (p.emailRequested && ctx.personId && on("email")) {
        await client.crm.people.permission({ id: ctx.personId, channel: "email", state: "allowed", basis: "consent", evidence: `activity:${activityId}` });
      }
    },
    onSuccess: () => { invalidate(); toast(t("CRM_NOTES_APPLIED")); onClose(); },
  });
  const p = q.data;
  const rows: { key: string; label: string; before: string; after: string }[] = p ? [
    ...(p.next ? [{ key: "next", label: t(`CRM_KIND_${p.next.kind.toUpperCase()}`), before: "", after: `${p.next.note} · ${p.next.dueAt.replace("T", " ")}` }] : []),
    ...(p.personTitle && ctx.personId ? [{ key: "title", label: t("CRM_TITLE"), before: ctx.person?.title ?? "", after: p.personTitle }] : []),
    ...(ctx.dealId ? (["problem", "decider", "timeline"] as const).filter((k) => p[k]).map((k) => ({
      key: k, label: t(`CRM_QUAL_${k.toUpperCase()}`), before: ctx.qualification?.[k] ?? "", after: p[k]!,
    })) : []),
    ...(p.emailRequested && ctx.personId ? [{ key: "email", label: t("CRM_CHANNEL_EMAIL"), before: "", after: t("CRM_NOTES_EMAIL_CONSENT") }] : []),
  ] : [];
  const toggle = (k: string, on: boolean) => setOff((s) => { const n = new Set(s); if (on) n.delete(k); else n.add(k); return n; });
  return (
    <Dialog open headerText={t("CRM_FILL_FROM_NOTES")} onClose={onClose} style={{ width: "40rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" disabled={!rows.some((r) => !off.has(r.key)) || apply.isPending} onClick={() => apply.mutate()}>{t("CRM_ACCEPT")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      {q.isPending ? <Text className="confire-crm-muted">{t("CRM_AI_READING")}</Text> : null}
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      {p && !rows.length ? <Text>{t("CRM_NOTES_NOTHING")}</Text> : null}
      {rows.length ? (
        <table className="confire-crm-diff">
          <thead><tr><th aria-label={t("CRM_APPLY")} /><th>{t("CRM_FIELD")}</th><th>{t("CRM_BEFORE")}</th><th>{t("CRM_AFTER")}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td><CheckBox accessibleName={r.label} checked={!off.has(r.key)} onChange={(e) => toggle(r.key, e.target.checked)} /></td>
                <th scope="row">{r.label}</th>
                <td className="confire-crm-muted">{r.before || "—"}</td>
                <td className="confire-crm-ai-text">
                  {r.key === "next" && p?.next ? (
                    <span className="confire-crm-inline">
                      {p.next.note}
                      <DateTimePicker valueFormat={PICKER_FORMAT} displayFormat={`${datePattern()} ${timePattern()}`} accessibleName={t("CRM_DUE_AT")}
                        value={toPicker(due ?? fromPicker(p.next.dueAt))} onChange={(e) => setDue(fromPicker(e.detail.value))} />
                    </span>
                  ) : r.after}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {apply.error ? <MessageStrip design="Negative" hideCloseButton>{apply.error.message}</MessageStrip> : null}
    </Dialog>
  );
}

/** Draft follow-up: the model writes the email from the note in the person's language; the user's own
 *  mail client opens it (Confire sends nothing) and an `email` activity is logged. */
function DraftFollowUpDialog({ activityId, to, companyId, personId, onClose }: {
  activityId: string; to: string | null; companyId: string; personId: string | null; onClose: () => void;
}) {
  const t = useT();
  const invalidate = useCrmInvalidate();
  const q = useQuery({ ...orpc.crm.activities.draftFollowUp.queryOptions({ input: { id: activityId } }), staleTime: Infinity, retry: false });
  const [subject, setSubject] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const log = useMutation(orpc.crm.activities.create.mutationOptions({ onSuccess: invalidate }));
  const s = subject ?? q.data?.subject ?? "";
  const b = body ?? q.data?.body ?? "";
  return (
    <Dialog open headerText={t("CRM_DRAFT_FOLLOW_UP")} onClose={onClose} style={{ width: "40rem" }}
      footer={
        <div className="confire-crm-dialog-footer">
          <Button design="Emphasized" icon="email" disabled={!to || !q.data}
            onClick={() => {
              window.location.href = `mailto:${encodeURIComponent(to ?? "")}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(b)}`;
              log.mutate({ companyId, personId, kind: "email", note: s });
              onClose();
            }}>{t("CRM_OPEN_IN_MAIL")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("CRM_CANCEL")}</Button>
        </div>
      }>
      {q.isPending ? <Text className="confire-crm-muted">{t("CRM_AI_WRITING")}</Text> : null}
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      {!to ? <MessageStrip design="Critical" hideCloseButton>{t("CRM_DRAFT_NO_EMAIL")}</MessageStrip> : null}
      {q.data ? (
        <Form layout="S1 M1 L1 XL1">
          <FormItem labelContent={<Label>{t("CRM_MAIL_SUBJECT_LABEL")}</Label>}>
            <Input value={s} onInput={(e) => setSubject(e.target.value)} />
          </FormItem>
          <FormItem labelContent={<Label>{t("CRM_MAIL_BODY_LABEL")}</Label>}>
            <TextArea rows={10} value={b} onInput={(e) => setBody(e.target.value)} />
          </FormItem>
        </Form>
      ) : null}
    </Dialog>
  );
}

/** A logged call, meeting or note with a note: Fill from notes and Draft follow-up beside it. */
export function AfterCallActions({ row, companyId, people, deal }: {
  row: ActivityRow; companyId: string;
  people: { id: string; name: string; email: string | null; title: string | null }[];
  deal?: { id: string; qualification: Record<string, string | undefined> } | null;
}) {
  const t = useT();
  const [open, setOpen] = useState<"fill" | "draft" | null>(null);
  if (!row.note?.trim() || !["call", "meeting", "note"].includes(row.kind)) return null;
  const p = people.find((x) => x.id === row.personId) ?? null;
  const dealId = row.dealId ?? deal?.id ?? null;
  return (
    <span className="confire-crm-inline">
      <Button design="Transparent" icon="ai" onClick={() => setOpen("fill")}>{t("CRM_FILL_FROM_NOTES")}</Button>
      {p?.email ? <Button design="Transparent" icon="email" onClick={() => setOpen("draft")}>{t("CRM_DRAFT_FOLLOW_UP")}</Button> : null}
      {open === "fill" ? (
        <FillFromNotesDialog activityId={row.id} onClose={() => setOpen(null)}
          ctx={{ companyId, personId: p?.id ?? null, dealId, person: p, qualification: deal && deal.id === dealId ? deal.qualification : {} }} />
      ) : null}
      {open === "draft" ? <DraftFollowUpDialog activityId={row.id} to={p?.email ?? null} companyId={companyId} personId={p?.id ?? null} onClose={() => setOpen(null)} /> : null}
    </span>
  );
}
