import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, CheckBox, DateTimePicker, FlexibleColumnLayout, Icon, IllustratedMessage, Link, List, ListItemStandard,
  MessageStrip, Option, Select, Tag, Text, TextArea, Title,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoTasks.js";
import { CALL_OUTCOMES, channelRule, type Fact } from "@confire/db/crm";
import { t as headT, title } from "../../../head.ts";
import { orpc } from "../../../orpc.ts";
import { DatedCheck, dateOnly, dateTime, fromPicker, PICKER_FORMAT, stepWords, toPicker, tomorrowNine, useCrmInvalidate, useT } from "../../../components/crm/shared.tsx";
import "../../../components/crm/crm.css";

// The calling desk (CRM spec 2026-11-23 §5.3): today's calls on the left — open call tasks due by today,
// then companies never contacted — and the call in hand on the right: its brief, then the outcome row.
// One press logs the call and sets the next step (the server's logCall); the queue moves on to the next.

export const Route = createFileRoute("/$slug/crm/desk")({
  head: () => title(headT("CRM_DESK")),
  component: Desk,
});

const OUTCOME_ICON: Record<(typeof CALL_OUTCOMES)[number], string> = {
  no_answer: "call", call_back: "history", not_interested: "decline", wrong_person: "employee-rejections", meeting_booked: "appointment-2",
};

/** FlexibleColumnLayout's own phone width: one column only, so the desk shows the queue or the call. */
const PHONE = "(max-width: 599px)";
function usePhone() {
  return useSyncExternalStore((cb) => {
    const m = window.matchMedia(PHONE);
    m.addEventListener("change", cb);
    return () => m.removeEventListener("change", cb);
  }, () => window.matchMedia(PHONE).matches);
}

function Desk() {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const queue = useQuery(orpc.crm.desk.queryOptions());
  const rows = queue.data ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const phone = usePhone();
  // What the last press did, said in the queue's bar: a toast would sit on the next call's controls.
  const [logged, setLogged] = useState("");
  // The call in hand: the one picked while it is still queued, else the first.
  const current = rows.find((r) => r.companyId === picked) ?? rows[0] ?? null;

  if (queue.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{queue.error.message}</MessageStrip>;
  if (queue.isPending) return <BusyIndicator active delay={300} style={{ width: "100%", marginTop: "3rem" }} />;
  if (!rows.length) {
    return (
      <IllustratedMessage name="NoTasks" titleText={t("CRM_DESK_EMPTY")} subtitleText={t("CRM_DESK_EMPTY_SUB")} style={{ marginTop: "3rem" }}>
        <Button icon="add" onClick={() => void navigate({ to: "/$slug/crm/companies/$id", params: { id: "new" } })}>{t("CRM_NEW_COMPANY")}</Button>
      </IllustratedMessage>
    );
  }

  return (
    <div className="confire-crm-desk">
      {/* A phone has room for one column: the queue until a call is picked, then that call full screen. */}
      <FlexibleColumnLayout layout={phone ? (picked ? "MidColumnFullScreen" : "OneColumn") : "TwoColumnsMidExpanded"} style={{ height: "100%" }}
        accessibilityAttributes={{ startColumn: { role: "region", name: t("CRM_DESK_QUEUE") }, midColumn: { role: "main", name: t("CRM_DESK_BRIEF") } }}
        startColumn={
          <div className="confire-crm-queue">
            <Bar startContent={<Title level="H5">{t("CRM_DESK_TODAY", String(rows.length))}</Title>}
              endContent={<Text role="status" className="confire-crm-muted">{logged}</Text>} />
            <List accessibleName={t("CRM_DESK_QUEUE")} selectionMode="Single"
              // Every press, the highlighted row's too: on a phone that is how its call opens.
              onItemClick={(e) => setPicked((e.detail.item as HTMLElement).dataset.id ?? null)}>
              {rows.map((r) => (
                <ListItemStandard key={r.companyId} data-id={r.companyId} selected={r.companyId === current?.companyId}
                  text={r.name} description={[r.region, r.country].filter(Boolean).join(" · ") || undefined}
                  additionalText={r.reason === "due" ? dateTime(r.dueAt) : t("CRM_DESK_NEW")}
                  additionalTextState={r.reason === "due" && r.dueAt && new Date(r.dueAt) < new Date() ? "Critical" : "None"} />
              ))}
            </List>
          </div>
        }
        // A slot takes a DOM element: the div carries `slot`, which Brief would drop.
        midColumn={current ? (
          <div style={{ height: "100%" }}>
          <Brief key={current.companyId} companyId={current.companyId} suggestedPerson={current.personId}
            onBack={phone ? () => setPicked(null) : undefined}
            onLogged={(text) => {
              setLogged(text);
              // The next call: the row after this one, so the caller's place in the queue holds.
              const i = rows.findIndex((r) => r.companyId === current.companyId);
              setPicked(rows[i + 1]?.companyId ?? rows[i - 1]?.companyId ?? null);
            }} />
          </div>
        ) : null}
      />
    </div>
  );
}

function Brief({ companyId, suggestedPerson, onLogged, onBack }: {
  companyId: string; suggestedPerson: string | null; onLogged: (text: string) => void;
  /** a phone's way back to the queue */
  onBack?: () => void;
}) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const q = useQuery(orpc.crm.companies.get.queryOptions({ input: { id: companyId } }));
  const update = useMutation(orpc.crm.companies.update.mutationOptions({ onSuccess: invalidate }));
  const d = q.data;
  const people = d?.people ?? [];
  const [personId, setPersonId] = useState<string>("");
  useEffect(() => {
    if (d && !personId) setPersonId(suggestedPerson ?? people.find((p) => !p.objectedAt)?.id ?? "");
  }, [d]);
  const person = people.find((p) => p.id === personId) ?? null;
  const [note, setNote] = useState("");
  const [at, setAt] = useState<Date>(tomorrowNine);
  const [notice, setNotice] = useState(false);
  const [emailRequested, setEmailRequested] = useState(false);
  const log = useMutation(orpc.crm.logCall.mutationOptions({
    onSuccess: (r, input) => {
      invalidate();
      onLogged(input.outcome === "meeting_booked" && r.dealId ? t("CRM_DESK_DEAL_CREATED")
        : t("CRM_DESK_LOGGED", `${t(`CRM_OUTCOME_${input.outcome.toUpperCase()}`)} · ${d?.company.name ?? ""}`));
    },
  }));
  const firstContact = !!person && !person.noticeSentAt;
  const send = (outcome: (typeof CALL_OUTCOMES)[number]) => log.mutate({
    companyId, personId: personId || null, outcome, note: note || null,
    at: outcome === "call_back" || outcome === "meeting_booked" ? at : null,
    emailRequested: emailRequested && !!person, noticeGiven: notice && firstContact,
  });
  // 1–5 log the outcomes without the mouse, unless the caller is typing.
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag.startsWith("UI5-TEXTAREA") || tag.startsWith("UI5-INPUT") || tag.startsWith("UI5-DATETIME") || e.altKey || e.ctrlKey || e.metaKey) return;
    const outcome = CALL_OUTCOMES[Number(e.key) - 1];
    if (outcome && !log.isPending) { e.preventDefault(); send(outcome); }
  };
  // The call in hand takes the keyboard, so 1–5 work at once (the queue keeps its own focus while browsing).
  const section = useRef<HTMLElement>(null);
  const loaded = !!d;
  useEffect(() => { if (loaded && !section.current?.contains(document.activeElement)) section.current?.focus({ preventScroll: true }); }, [loaded]);
  const switchboard = useMemo(() => (d ? channelRule(d.company.country, "switchboard", null, d.company) : null), [d]);

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (!d) return <BusyIndicator active delay={300} style={{ width: "100%", marginTop: "3rem" }} />;
  const c = d.company;
  const facts = Object.entries(c.facts as Record<string, Fact>);
  // Contacts only: a deal's move is no conversation.
  const last = d.activities.filter((a) => a.doneAt !== null && a.kind !== "move" && a.kind !== "task").slice(0, 5);

  return (
    <section ref={section} tabIndex={-1} className="confire-crm-brief" aria-label={c.name} aria-keyshortcuts="1 2 3 4 5" onKeyDown={onKey}>
      <div className="confire-crm-brief-body">
        {onBack ? <div><Button design="Transparent" icon="nav-back" onClick={onBack}>{t("CRM_DESK_QUEUE")}</Button></div> : null}
        <div className="confire-crm-brief-head">
          <h2>{c.name}</h2>
          {c.phone ? (
            switchboard?.allowed
              ? <Link className="confire-crm-dial" href={`tel:${c.phone.replace(/\s+/g, "")}`} accessibleName={t("CRM_CALL_SWITCHBOARD", c.phone)}>
                  <Icon name="call" mode="Decorative" /> {c.phone}
                </Link>
              : <Text className="confire-crm-dial confire-crm-refused" title={t(switchboard!.why)}>{c.phone}</Text>
          ) : <Text className="confire-crm-muted">{t("CRM_NO_SWITCHBOARD")}</Text>}
          <Text className="confire-crm-muted">{[c.region, c.country, c.employees ? t("CRM_EMPLOYEES_N", c.employees) : null].filter(Boolean).join(" · ")}</Text>
          <Link onClick={() => void navigate({ to: "/$slug/crm/companies/$id", params: { id: c.id } })}>{t("CRM_OPEN_COMPANY")}</Link>
        </div>
        {c.phone ? (
          <DatedCheck text={t("CRM_EXCLUSION_SWITCHBOARD")} at={c.exclusionCheckedAt} disabled={update.isPending}
            onChange={(on) => update.mutate({ id: c.id, exclusionChecked: on })} />
        ) : null}
        {c.recontactAt && new Date(c.recontactAt) > new Date() ? <MessageStrip design="Information" hideCloseButton>{t("CRM_PARKED_UNTIL", dateOnly(c.recontactAt))}</MessageStrip> : null}

        <div>
          <h3 className="confire-crm-section-title">{t("CRM_FACTS")}</h3>
          {facts.length ? (
            <dl className="confire-crm-facts">
              {facts.map(([k, f]) => <FactRow key={k} name={k} fact={f} />)}
              {c.website ? <><dt>{t("CRM_WEBSITE")}</dt><dd><Link href={c.website} target="_blank">{c.domain ?? c.website}</Link></dd></> : null}
            </dl>
          ) : <Text className="confire-crm-muted">{c.website ? <Link href={c.website} target="_blank">{c.domain ?? c.website}</Link> : t("CRM_NO_FACTS")}</Text>}
        </div>

        <div>
          <h3 className="confire-crm-section-title">{t("CRM_PEOPLE")}</h3>
          {people.length ? (
            <dl className="confire-crm-facts">
              {people.map((p) => {
                const phone = channelRule(c.country, "phone", p, c);
                return (
                  <FragmentRow key={p.id} label={p.name} value={
                    <span className="confire-crm-inline">
                      {p.title ? <Text className="confire-crm-muted">{p.title}</Text> : null}
                      {p.phone ? (phone.allowed
                        ? <Link href={`tel:${p.phone.replace(/\s+/g, "")}`}>{p.phone}</Link>
                        : <Text className="confire-crm-refused" title={t(phone.why)}>{p.phone}</Text>) : null}
                      {p.objectedAt ? <Tag design="Negative">{t("CRM_OBJECTED")}</Tag> : null}
                    </span>
                  } />
                );
              })}
            </dl>
          ) : <Text className="confire-crm-muted">{t("CRM_NO_PEOPLE")}</Text>}
        </div>

        {d.deals.length ? (
          <div>
            <h3 className="confire-crm-section-title">{t("CRM_DEALS")}</h3>
            <dl className="confire-crm-facts">
              {d.deals.map((x) => (
                <FragmentRow key={x.id} label={x.name} value={
                  <Link onClick={() => void navigate({ to: "/$slug/crm/deals/$id", params: { id: x.id } })}>
                    {x.stepDef ? stepWords([x.stepDef], x.step, t) : x.step}{x.stalled ? ` · ${t("CRM_STALLED")}` : ""}
                  </Link>
                } />
              ))}
            </dl>
          </div>
        ) : null}

        <div>
          <h3 className="confire-crm-section-title">{t("CRM_LAST_TOUCHES")}</h3>
          {last.length ? (
            <dl className="confire-crm-facts">
              {last.map((a) => (
                <FragmentRow key={a.id} label={dateOnly(a.doneAt ?? a.createdAt)} value={
                  <Text>{[t(`CRM_KIND_${a.kind.toUpperCase()}`), a.outcome ? t(`CRM_OUTCOME_${a.outcome.toUpperCase()}`) : null, a.note].filter(Boolean).join(" · ")}</Text>
                } />
              ))}
            </dl>
          ) : <Text className="confire-crm-muted">{t("CRM_NEVER_CONTACTED")}</Text>}
        </div>
      </div>

      <div className="confire-crm-outcome" role="group" aria-label={t("CRM_DESK_OUTCOME")}>
        {log.error ? <MessageStrip design="Negative" hideCloseButton>{log.error.message}</MessageStrip> : null}
        <div className="confire-crm-outcome-extra">
          {people.length ? (
            <Select accessibleName={t("CRM_DESK_WHO")} onChange={(e) => setPersonId(e.detail.selectedOption.dataset.id ?? "")}>
              <Option data-id="" selected={!personId}>{t("CRM_DESK_NOBODY")}</Option>
              {people.filter((p) => !p.objectedAt).map((p) => <Option key={p.id} data-id={p.id} selected={personId === p.id}>{p.name}</Option>)}
            </Select>
          ) : null}
          <DateTimePicker valueFormat={PICKER_FORMAT} displayFormat="medium" value={toPicker(at)} accessibleName={t("CRM_DESK_WHEN")}
            onChange={(e) => setAt(fromPicker(e.detail.value) ?? tomorrowNine())} />
          <Text className="confire-crm-muted">{t("CRM_DESK_WHEN_HINT")}</Text>
        </div>
        {firstContact ? (
          <>
            <div className="confire-crm-notice">{t("CRM_NOTICE_TEMPLATE", t(`CRM_SOURCE_${person!.source.kind.toUpperCase()}`))}</div>
            <CheckBox text={t("CRM_NOTICE_GIVEN")} checked={notice} onChange={(e) => setNotice(e.target.checked)} />
          </>
        ) : null}
        {person ? <CheckBox text={t("CRM_DESK_EMAIL_ASKED")} checked={emailRequested} onChange={(e) => setEmailRequested(e.target.checked)} /> : null}
        <TextArea rows={2} growing growingMaxRows={5} value={note} maxlength={4000} placeholder={t("CRM_DESK_NOTE")}
          accessibleName={t("CRM_NOTE")} onInput={(e) => setNote(e.target.value)} />
        <div className="confire-crm-outcome-buttons">
          {CALL_OUTCOMES.map((o, i) => (
            <Button key={o} icon={OUTCOME_ICON[o]} design={o === "meeting_booked" ? "Emphasized" : "Default"} disabled={log.isPending}
              tooltip={`${t(`CRM_OUTCOME_${o.toUpperCase()}_HINT`)} (${i + 1})`} onClick={() => send(o)}>
              {t(`CRM_OUTCOME_${o.toUpperCase()}`)}
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}

function FragmentRow({ label, value }: { label: string; value: ReactNode }) {
  return <><dt>{label}</dt><dd>{value}</dd></>;
}

/** A fact and where it came from: a person's own word, or (phase 2) a page and its quote. */
function FactRow({ name, fact }: { name: string; fact: Fact }) {
  const web = "url" in fact.source ? fact.source : null;
  return (
    <>
      <dt>{name}</dt>
      <dd>
        {fact.value}
        {web ? <> <Link href={web.url} target="_blank" title={web.quote} className="confire-crm-ai-mark"><Icon name="ai" accessibleName={web.url} /></Link></> : null}
      </dd>
    </>
  );
}
