import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, FlexibleColumnLayout, IllustratedMessage, Input, Link, List, ListItemStandard, MessageStrip, Text, Title,
} from "@ui5/webcomponents-react";
import NoTasks from "@ui5/webcomponents-fiori/dist/illustrations/NoTasks.js"; // used by name, so it goes with the lazy component
import { REJECT_REASONS, type Fact } from "@confire/db/crm";
import { usePhone } from "@confire/ui/format/phone.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { t as headT, title } from "../../../head.ts";
import { orpc } from "../../../orpc.ts";
import { useCrmInvalidate, useT } from "../../../features/crm/shared.tsx";
import { factLabel, FindCompaniesDialog, FitIntent, SourceMark, useCrmSettings } from "../../../features/crm/Prospecting.tsx";

// The review queue (CRM spec 2026-11-23 §5.4): the companies runs proposed, best fit first, beside the one
// under review — its fit reasons with their quotes, its intent, what research read. One press decides: A
// accepts (it comes to the desk), 1–6 reject with that reason (it stays, so no run proposes it again, and
// the reason teaches the next runs). The next proposal is then in hand, as on the desk.

export const Route = createFileRoute("/$slug/crm/review")({
  head: () => title(headT("CRM_REVIEW")),
  component: Review,
});

const QUERY = { select: [], filter: [{ field: "state", op: "eq" as const, value: "proposed" }], orderby: [{ field: "fit", dir: "desc" as const }, { field: "createdAt", dir: "asc" as const }] };

function Review() {
  const t = useT();
  const phone = usePhone();
  const q = useQuery(orpc.crm.companies.rows.queryOptions({ input: { query: QUERY, top: 200 } }));
  const rows = q.data?.rows ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const [decided, setDecided] = useState("");
  const [finding, setFinding] = useState(false);
  const current = rows.find((r) => r.id === picked) ?? rows[0] ?? null;

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (q.isPending) return <BusyIndicator active delay={300} style={{ width: "100%", marginTop: "3rem" }} />;
  if (!rows.length) {
    return (
      <>
        <IllustratedMessage name={NoTasks} titleText={t("CRM_REVIEW_EMPTY")} subtitleText={decided || t("CRM_REVIEW_EMPTY_SUB")} style={{ marginTop: "3rem" }}>
          <Button icon="search" onClick={() => setFinding(true)}>{t("CRM_FIND_COMPANIES")}</Button>
        </IllustratedMessage>
        {finding ? <FindCompaniesDialog open onClose={() => setFinding(false)} /> : null}
      </>
    );
  }

  return (
    <div className="confire-crm-desk">
      <FlexibleColumnLayout layout={phone ? (picked ? "MidColumnFullScreen" : "OneColumn") : "TwoColumnsMidExpanded"} style={{ height: "100%" }}
        accessibilityAttributes={{ startColumn: { role: "region", name: t("CRM_REVIEW_QUEUE") }, midColumn: { role: "main", name: t("CRM_REVIEW") } }}
        startColumn={
          <div className="confire-crm-queue">
            <Bar startContent={<Title level="H5">{t("CRM_REVIEW_COUNT", String(rows.length))}</Title>}
              endContent={<Text role="status" className="confire-crm-muted">{decided}</Text>} />
            <List accessibleName={t("CRM_REVIEW_QUEUE")} selectionMode="Single"
              onItemClick={(e) => setPicked((e.detail.item as HTMLElement).dataset.id ?? null)}>
              {rows.map((r) => (
                <ListItemStandard key={r.id} data-id={r.id} selected={r.id === current?.id}
                  text={r.name} description={[r.domain, r.region].filter(Boolean).join(" · ") || undefined}
                  additionalText={r.fit != null ? t("CRM_FIT_SHORT", String(r.fit)) : undefined} />
              ))}
            </List>
          </div>
        }
        midColumn={current ? (
          <div style={{ height: "100%" }}>
            <Verdict key={current.id} id={current.id} onBack={phone ? () => setPicked(null) : undefined}
              onDecided={(text) => {
                setDecided(text);
                const i = rows.findIndex((r) => r.id === current.id);
                setPicked(rows[i + 1]?.id ?? rows[i - 1]?.id ?? null);
              }} />
          </div>
        ) : null}
      />
    </div>
  );
}

function Verdict({ id, onDecided, onBack }: { id: string; onDecided: (text: string) => void; onBack?: () => void }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const settings = useCrmSettings();
  const q = useQuery(orpc.crm.companies.get.queryOptions({ input: { id } }));
  const [note, setNote] = useState("");
  const review = useMutation(orpc.crm.companies.review.mutationOptions({
    onSuccess: (_r, input) => {
      invalidate();
      onDecided(input.accept ? t("CRM_REVIEW_ACCEPTED", q.data?.company.name ?? "") : t("CRM_REVIEW_REJECTED", q.data?.company.name ?? "", t(`CRM_REJECT_${input.reason.toUpperCase()}`)));
    },
  }));
  // A run researches nothing unless asked: research the proposals worth it here, before deciding.
  const research = useMutation(orpc.crm.companies.research.mutationOptions({ onSuccess: () => { invalidate(); toast(t("CRM_RESEARCHED")); } }));
  const accept = () => review.mutate({ id, accept: true });
  const reject = (reason: (typeof REJECT_REASONS)[number]) => review.mutate({ id, accept: false, reason, note: note || null });
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName.startsWith("UI5-INPUT") || e.altKey || e.ctrlKey || e.metaKey || review.isPending) return;
    if (e.key === "a" || e.key === "A") { e.preventDefault(); accept(); return; }
    if ((e.key === "r" || e.key === "R") && !research.isPending) { e.preventDefault(); research.mutate({ id }); return; }
    const reason = REJECT_REASONS[Number(e.key) - 1];
    if (reason) { e.preventDefault(); reject(reason); }
  };
  const section = useRef<HTMLElement>(null);
  const loaded = !!q.data;
  useEffect(() => { if (loaded && !section.current?.contains(document.activeElement)) section.current?.focus({ preventScroll: true }); }, [loaded]);

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (!q.data) return <BusyIndicator active delay={300} style={{ width: "100%", marginTop: "3rem" }} />;
  const c = q.data.company;
  const facts = c.facts as Record<string, Fact>;
  // What research read beyond the fit's own reasons (a text answer such as what they make).
  const fitKeys = new Set((c.fit?.reasons ?? []).map((r) => r.fact).filter(Boolean));
  const other = Object.entries(facts).filter(([k]) => !fitKeys.has(k));

  return (
    <section ref={section} tabIndex={-1} className="confire-crm-brief" aria-label={c.name} aria-keyshortcuts="A R 1 2 3 4 5 6" onKeyDown={onKey}>
      <div className="confire-crm-brief-body">
        {onBack ? <div><Button design="Transparent" icon="nav-back" onClick={onBack}>{t("CRM_REVIEW_QUEUE")}</Button></div> : null}
        <div className="confire-crm-brief-head">
          <h2>{c.name}</h2>
          {c.website ? <Link href={c.website} target="_blank">{c.domain ?? c.website}</Link> : null}
          <Text className="confire-crm-muted">{[c.region, c.country, c.employees ? t("CRM_EMPLOYEES_N", c.employees) : null].filter(Boolean).join(" · ")}</Text>
          <Link onClick={() => void navigate({ to: "/$slug/crm/companies/$id", params: { id: c.id } })}>{t("CRM_OPEN_COMPANY")}</Link>
        </div>
        <FitIntent fit={c.fit} facts={facts} intent={q.data.intent} />
        {other.length ? (
          <div>
            <h3 className="confire-crm-section-title">{t("CRM_FACTS")}</h3>
            <dl className="confire-crm-facts">
              {other.map(([k, f]) => <div key={k} style={{ display: "contents" }}><dt>{factLabel(k, settings.data)}</dt><dd>{f.value} <SourceMark fact={f} /></dd></div>)}
            </dl>
          </div>
        ) : null}
        {q.data.people.length ? (
          <div>
            <h3 className="confire-crm-section-title">{t("CRM_REVIEW_PEOPLE")}</h3>
            <dl className="confire-crm-facts">
              {q.data.people.map((p) => (
                <div key={p.id} style={{ display: "contents" }}>
                  <dt>{p.name}</dt>
                  <dd>{p.title ?? ""} {p.source.url ? <Link href={p.source.url} target="_blank" className="confire-crm-ai-mark" title={p.source.quote}>{t("CRM_SOURCE_PAGE")}</Link> : null}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </div>

      <div className="confire-crm-outcome" role="group" aria-label={t("CRM_REVIEW_DECIDE")}>
        {review.error || research.error ? <MessageStrip design="Negative" hideCloseButton>{(review.error ?? research.error)!.message}</MessageStrip> : null}
        <div className="confire-crm-outcome-buttons">
          <Button design="Emphasized" icon="accept" disabled={review.isPending} tooltip={`${t("CRM_REVIEW_ACCEPT_HINT")} (A)`} onClick={accept}>{t("CRM_ACCEPT")}</Button>
          <Button icon="ai" disabled={research.isPending} tooltip={`${t("CRM_RESEARCH_HINT")} (R)`} onClick={() => research.mutate({ id })}>
            {t(research.isPending ? "CRM_RESEARCHING" : "CRM_RESEARCH")}
          </Button>
        </div>
        <Input className="confire-crm-reject-note" value={note} maxlength={300} placeholder={t("CRM_REJECT_NOTE")} accessibleName={t("CRM_REJECT_NOTE")} onInput={(e) => setNote(e.target.value)} />
        <div className="confire-crm-outcome-buttons" role="group" aria-label={t("CRM_REJECT_AS")}>
          {REJECT_REASONS.map((r, i) => (
            <Button key={r} icon={i === 0 ? "decline" : undefined} disabled={review.isPending} tooltip={`${t("CRM_REJECT_AS")} (${i + 1})`} onClick={() => reject(r)}>
              {t(`CRM_REJECT_${r.toUpperCase()}`)}
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}
