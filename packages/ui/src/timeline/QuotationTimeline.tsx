import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  Button, FileUploader, Icon, IllustratedMessage, Link, MessageStrip, ObjectStatus, Text, Timeline,
  TimelineGroupItem, TimelineItem, ToggleButton,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoActivities.js";
import { addCustomCSS } from "@ui5/webcomponents-base/dist/Theming.js";
import { useUiI18n } from "../i18n.ts";
import { money } from "../format/money.ts";
import { formatDate, formatDateTime, parseIsoDate } from "../format/format.ts";
import { PrintActions } from "../feedback/PrintActions.tsx";
import { FILE_MAX_MB, fileSize, fileUrl } from "../files.ts";
import { Composer, type ComposerLook } from "./Composer.tsx";
import type { PageMessage } from "../feedback/PageMessages.tsx";
import { stepInfo, stepState, type Lifecycle, type Step, type StepState } from "@confire/db/lifecycle";
import { chaptersOf, isDocMove, mergeEntries, oneToOne, type Chapter, type Entry } from "./chapters.ts";
import { stepIcon, stepLabel } from "./stepView.ts";

// A quotation's timeline (quotations spec §5.6, §5.7), for both apps: one merged, time-ordered feed of the
// quotation's events and the SAP documents it became, one entry per document (mergeEntries), and its
// comment box (TimelineComposer). Props-driven — each app passes its own data and its own comment and
// upload calls; the fence is the server's (the portal is sent external events only), nothing here hides a secret.

/** The SAP documents a timeline entry may open or print. */
const SAP_DOC = new Set(["Quotations", "Orders", "DeliveryNotes", "Invoices"]);

export type TimelineEvent = {
  id: string;
  at: Date;
  kind: string;
  actorSide: "internal" | "external";
  actorName: string | null;
  visibility: "external" | "internal";
  note: string | null;
  payload: unknown;
  /** who its notification mail went to; the portal gets it only for staff's events */
  mailedTo?: string[] | null;
};

export type TimelineDoc = {
  entity: string; docEntry: number; docNum: number; docDate: string; docTotal: number; docStatus: string;
};
export type TimelineDocuments = { quotations: { quotation: TimelineDoc; chain: TimelineDoc[]; current: boolean }[] };

const ENTITY: Record<string, { key: string; icon: string }> = {
  Quotations: { key: "UI_DOC_QUOTATION", icon: "sales-quote" },
  Orders: { key: "UI_DOC_ORDER", icon: "sales-order" },
  Workorder: { key: "UI_DOC_WORKORDER", icon: "factory" },
  DeliveryNotes: { key: "UI_DOC_DELIVERY", icon: "shipping-status" },
  Invoices: { key: "UI_DOC_INVOICE", icon: "receipt" },
  Reclamation: { key: "UI_DOC_RECLAMATION", icon: "alert" },
};

type State = StepState;
type Look = { title: string; icon: string; state?: State };
/** Title key, icon and value state per event kind but `moved` (moveLook). `title` is an i18n key. */
const KIND: Record<string, { title: string; icon: string }> = {
  created: { title: "UI_EVT_CREATED", icon: "add-document" },
  comment: { title: "UI_EVT_COMMENT", icon: "comment" },
  file: { title: "UI_EVT_FILE", icon: "attachment" },
  // A customer's draft sent to the supplier, or taken back (they flip `client_private`; not moves).
  submitted: { title: "UI_EVT_SUBMITTED", icon: "paper-plane" },
  withdrawn: { title: "UI_EVT_WITHDRAWN", icon: "undo" },
  // A sales document Confire sent (document-mail spec §5.8); its title is built below.
  document_sent: { title: "UI_EVT_DOC", icon: "email" },
};
/** A `moved` event's payload: the SAP quotation's when `to` is quoted, a SAP or Beas document's when `by` is
 *  sap. */
type Moved = { to: string; from: string; by: "staff" | "client" | "sap"; entity?: string; docEntry?: number; docNum?: number | null; docDate?: string; value?: number; mode?: string };

/** `document_sent`'s payload. `error` reaches staff only: the server drops it for the portal. */
type DocumentSent = { entity: string; docEntry: number; docNum: number | null; fileId: string; to: string[]; error?: string };
/** Why it was not emailed, in words: the two codes, else Microsoft's (or the print's) own message. */
const NOT_EMAILED: Record<string, string> = { NO_EMAIL: "UI_EVT_DOC_NO_EMAIL", NOT_CONNECTED: "UI_EVT_DOC_NOT_CONNECTED" };

const when = (d: Date) => formatDateTime(d, "medium");

// The reader's own items (`data-mine`) read like a chat's: text on the right and the bubble's point
// with it, the icons staying down one line. TimelineItem has no side and no ::part, so this goes into
// its shadow — the arrow rule is the item's own `:dir(rtl)` one. Every bubble keeps the point's room
// free on the right (the timeline scrolls, so an overhang would be clipped), so both sides are one width.
// The header is strings only, so the internal tag (`--cf-internal`) is drawn in it in the Tag's own
// theme colours, before the sender's name. The icon's tooltip (`--cf-tip`) is CSS too: iconTooltip is
// the browser's native one, whose delay nobody sets. Both are CSS strings (tipVars); unset, nothing draws.
// ponytail: UI5's private class and variable names, for every ui5-timeline-item (this is the apps' only
// Timeline); re-check on a UI5 upgrade, drop if it ships a side.
addCustomCSS("ui5-timeline-item", `
  :host .ui5-tli-bubble { margin-inline-end: var(--_ui5_TimelineItem_arrow_size); }
  :host([data-mine]) .ui5-tli-bubble { text-align: end; }
  :host([data-mine]) .ui5-tli-bubble-arrow--left { left: auto; right: calc(-1 * var(--_ui5_TimelineItem_arrow_size)); transform: scaleX(-1); }
  .ui5-tli-title::before {
    content: var(--cf-internal); display: inline-block; margin-inline-end: .375rem;
    font-size: var(--sapFontSmallSize); font-family: var(--sapFontBoldFamily); line-height: var(--_ui5-tag-height);
    padding: var(--_ui5-tag-text-padding); border: .0625rem solid var(--ui5-tag-set2-color-scheme-8-border);
    border-radius: var(--sapButton_BorderCornerRadius); background: var(--ui5-tag-set2-color-scheme-8-background);
    color: var(--ui5-tag-set2-color-scheme-8-color);
  }
  .ui5-tli-icon-outer::after {
    content: var(--cf-tip); position: absolute; top: 0; inset-inline-start: 100%; z-index: 1; white-space: nowrap;
    padding: .25rem .5rem; font-family: var(--sapFontFamily); font-size: var(--sapFontSmallSize); color: var(--sapTextColor);
    background: var(--sapGroup_ContentBackground); border: .0625rem solid var(--sapGroup_ContentBorderColor);
    border-radius: var(--sapElement_BorderCornerRadius); box-shadow: var(--sapContent_Shadow1);
    pointer-events: none; visibility: hidden; opacity: 0; transition: opacity .1s, visibility .1s;
  }
  .ui5-tli-icon-outer:hover::after { visibility: visible; opacity: 1; transition-delay: .25s; }
`);

/** The custom properties above: CSS strings, so a quote in a label cannot end one early. */
const tipVars = (tip: string, internal?: string) => ({
  "--cf-tip": JSON.stringify(tip), ...(internal ? { "--cf-internal": JSON.stringify(internal) } : {}),
}) as CSSProperties;

export function QuotationTimeline({
  events, loading, documents, documentsError, side, currency, onOpenDocument, canPreview, lifecycle, chapters, entryActions,
}: {
  /** a failed read is the page's message (timelineMessages), never a strip here */
  events: TimelineEvent[] | undefined;
  loading?: boolean;
  /** live SAP: absent while loading, and its error costs these rows only */
  documents?: TimelineDocuments;
  documentsError?: Error | null;
  /** who is reading — the internal side sees internal notes */
  side: "internal" | "external";
  currency?: string;
  /** opens a document's object page; omit and documents render without a link */
  onOpenDocument?: (entity: string, docEntry: number) => void;
  /** a Preview of each document's SAP print layout, through the app's source — only for a reader the
   *  server lets print (any seat on the portal, admins internally) */
  canPreview?: boolean;
  /** the quotation's lifecycle (lifecycleOf): each step's colour and icon on its moves */
  lifecycle?: Lifecycle;
  /** group entries into the progress bar's chapters (journeyOf's labels) */
  chapters?: Step[];
  /** extra controls under one event's content (the portal's decisions, Withdraw) */
  entryActions?: (e: TimelineEvent) => ReactNode;
}) {
  const i18n = useUiI18n();

  // Oldest first, like a chat: the newest sits right above the comment box.
  const entries = useMemo(() => mergeEntries(events, documents), [events, documents]);
  const groups = chapters ? chaptersOf(entries, chapters.map((c) => c.key)) : null;
  // Two people talking: the side an entry sits on says who wrote it.
  const named = !oneToOne(events);

  // "Quoted · 5 Nov – 7 Nov": the chapter's first and last day. A document counts by its posting date,
  // not the end-of-day sort key mergeEntries gave it (that would read as the next day east of UTC).
  const chapterTitle = (c: Chapter) => {
    const step = chapters?.[c.step];
    const name = step ? stepLabel(step, t) : "";
    const days = c.entries.map((x) => (x.kind === "doc" ? parseIsoDate(x.d.docDate)?.getTime() ?? 0 : x.at)).filter(Boolean);
    if (!days.length) return name;
    const day = (t: number) => formatDate(t, "dayMonth");
    const [from, to] = [day(Math.min(...days)), day(Math.max(...days))];
    return i18n.getText("UI_CHAPTER_TITLE", name, from === to ? from : `${from} – ${to}`);
  };

  const t = (k: string) => i18n.getText(k);
  const label = (key: string) => stepLabel({ key }, t);
  /** What a move says: the quotation posted, a document posted, the customer's answer, or who moved it where. */
  const moveLook = (m: Moved): Look => {
    const state = lifecycle && stepInfo(lifecycle, m.to) ? stepState(lifecycle, m.to) : "Information";
    const icon = stepIcon({ key: m.to });
    const own = (title: string, look: Partial<Look> = {}) => ({ title, icon, state, ...look });
    if (m.to === "quoted" && m.docEntry !== undefined)
      return own(i18n.getText(m.mode === "updated" ? "UI_QUOTE_UPDATED" : "UI_QUOTE_SENT", m.docNum == null ? "" : String(m.docNum)).replace(/\s+/g, " "));
    if (m.by === "sap") return m.from === "reclamation" ? own(t("UI_EVT_RECLAMATION_CLOSED"), { icon: "accept" }) : own(docName(m.entity ?? "", m.docNum ?? m.docEntry ?? 0));
    // The customer answers a posted quotation: accepted, or changes asked for (back to draft). Staff may record
    // the customer's yes too.
    const yours = m.by === "client" && side === "external";
    if (m.to === "accepted") return own(t(yours ? "UI_EVT_ACCEPTED_YOU" : "UI_EVT_ACCEPTED"), { icon: "approvals", state: "Positive" });
    if (m.by === "client") return own(t(yours ? "UI_EVT_CHANGES_YOU" : "UI_EVT_CHANGES"), { icon: "edit", state: "Critical" });
    // Staff took a quoted quotation back to change it; Update sends the change to SAP.
    if (m.from === "quoted" && m.to === "draft") return own(t("UI_EVT_REOPENED"), { icon: "edit", state: "Information" });
    return own(label(m.to));
  };

  const docName = (entity: string, num: number) => `${ENTITY[entity] ? i18n.getText(ENTITY[entity]!.key) : entity} ${num}`;

  const renderEntry = (x: Entry) => {
    // Who it is from: the event, or the mail that sent a SAP document; a document nobody sent from here has no author.
    const e = x.kind === "event" ? x.e : x.sent;
    const sentEvent = x.sent ?? (e?.kind === "document_sent" ? e : undefined);
    const sent = sentEvent?.payload as DocumentSent | null | undefined;
    const doc = x.kind === "doc" ? x.d : x.doc;
    const f = e?.kind === "file" ? e.payload as { fileId: string; name: string; size: number } | null : null;
    const m = e?.kind === "moved" ? e.payload as Moved : null;
    // A document's move: the SAP document that moved the step, titled and dated as that document.
    const step = e && isDocMove(e) ? m : null;
    const look: Look = m ? moveLook(m) : e && KIND[e.kind] ? { title: KIND[e.kind]!.title, icon: KIND[e.kind]!.icon }
      : { title: e?.kind ?? "", icon: "history" };
    const name = x.kind === "doc" ? docName(x.d.entity, x.d.docNum) : sent ? docName(sent.entity, sent.docNum ?? sent.docEntry)
      : step ? docName(step.entity!, step.docNum ?? step.docEntry!) : "";
    const entity = x.kind === "doc" ? x.d.entity : sent?.entity ?? step?.entity;
    const title = m ? look.title
      : x.kind === "doc" || sent ? name
      : e?.kind === "created" && (e.payload as { via?: string } | null)?.via === "assistant" ? i18n.getText("UI_EVT_CREATED_ASSISTANT")
      : e?.kind === "created" && (e.payload as { via?: string } | null)?.via === "mcp" ? i18n.getText("UI_EVT_CREATED_MCP")
      : e && KIND[e.kind] ? i18n.getText(look.title) : look.title;
    const mine = e?.actorSide === side;
    // Every address this entry reached: the document's own mail (from the tenant's mailbox) and the
    // event's notification (Confire's) — one envelope, the recipients in its tooltip.
    const mailed = [...new Set([...(sent?.to ?? []), ...(e?.mailedTo ?? [])])];
    const envelope = mailed.length
      ? <Icon name="email" design="Positive" showTooltip accessibleName={i18n.getText("UI_EVT_DOC_EMAILED", mailed.join(", "))} />
      : null;
    return (
      <TimelineItem key={x.kind === "doc" ? `${x.d.entity}:${x.d.docEntry}` : x.e.id} icon={(entity && ENTITY[entity]?.icon) || look.icon}
        state={sent?.to.length ? "Positive" : x.kind === "doc" ? "None" : look.state ?? "None"} titleText={title}
        name={named ? e?.actorName ?? undefined : undefined} data-mine={mine || undefined}
        subtitleText={e && !step ? when(new Date(e.at)) : formatDate(parseIsoDate(doc?.docDate ?? step!.docDate))}
        style={tipVars(title, e?.visibility === "internal" ? i18n.getText("UI_INTERNAL_TAG") : undefined)}>
        {/* The body sits on its side as a block; a note's lines still read from the left. */}
        <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", textAlign: "start", alignItems: mine ? "flex-end" : "flex-start" }}>
          {m?.to === "quoted" && m.value !== undefined ? <Text>{money(m.value, currency)}</Text> : null}
          {x.kind === "doc" || (step && doc) ? <Text>{money(doc!.docTotal, currency)}</Text> : null}
          {f ? <Link href={fileUrl(f.fileId)} icon="download">{`${f.name} (${fileSize(f.size)})`}</Link> : null}
          {/* The PDF as it was sent, not a fresh print, the envelope beside it, as "Not emailed" below
              says why one did not. */}
          {sent ? (
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <Link href={fileUrl(sent.fileId)} icon="pdf-attachment">{`${name}.pdf`}</Link>
              {envelope}
            </div>
          ) : null}
          {sent?.error ? (
            <ObjectStatus state="Critical" showDefaultIcon>
              {i18n.getText("UI_EVT_DOC_NOT_EMAILED", NOT_EMAILED[sent.error] ? i18n.getText(NOT_EMAILED[sent.error]!) : sent.error)}
            </ObjectStatus>
          ) : null}
          {e?.note ? <Text style={{ whiteSpace: "pre-wrap" }}>{e.note}</Text> : null}
          {sent ? null : envelope}
          {/* Beas documents have no page and no print layout in Confire: drawn, not linked (spec §5.3). */}
          {doc && SAP_DOC.has(doc.entity) && (onOpenDocument || canPreview) ? (
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              {onOpenDocument ? (
                <Button design="Transparent" icon="document-text" onClick={() => onOpenDocument(doc.entity, doc.docEntry)}>{i18n.getText("UI_OPEN")}</Button>
              ) : null}
              {canPreview ? <PrintActions entity={doc.entity} docEntry={doc.docEntry} /> : null}
            </div>
          ) : null}
          {x.kind === "event" ? entryActions?.(x.e) : null}
        </div>
      </TimelineItem>
    );
  };

  return (
    // Centered in the section: a reading column, not a strip down the left of a wide page.
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
      {documentsError ? (
        <MessageStrip design="Critical" hideCloseButton>
          {i18n.getText("UI_SAP_UNAVAILABLE", documentsError.message)}
        </MessageStrip>
      ) : null}
      {!loading && !entries.length ? (
        <IllustratedMessage name="NoActivities" design="Small" titleText={i18n.getText("UI_TIMELINE_EMPTY_TITLE")}
          subtitleText={i18n.getText("UI_TIMELINE_EMPTY_SUB")} />
      ) : (
        <Timeline loading={loading} accessibleName={i18n.getText("UI_TIMELINE")}>
          {groups
            ? groups.map((c) => (
              <TimelineGroupItem key={c.step} groupName={chapterTitle(c)} data-chapter={c.step}>
                {c.entries.map(renderEntry)}
              </TimelineGroupItem>
            ))
            : entries.map(renderEntry)}
        </Timeline>
      )}
    </div>
  );
}

export type QuotationTimelineProps = Parameters<typeof QuotationTimeline>[0];

/** A quotation's comment box: a note, staff's internal-only toggle, and a file. QuotationOverview keeps it in
 *  the page's floating footer, so it stays in view however far the timeline scrolls. */
export function TimelineComposer({ side, onComment, onUpload, onError, look }: {
  /** who is writing — the internal side gets the internal-only toggle */
  side: "internal" | "external";
  onComment: (note: string, internalOnly: boolean) => Promise<unknown>;
  /** attach a file (≤ 10 MB, any type); omit for a reader who may not upload (a portal viewer).
   *  Staff's internal-only toggle applies to it as to a comment. */
  onUpload?: (file: File, internalOnly: boolean) => Promise<unknown>;
  /** a refused comment or file (null when the next one starts): the page's message, never a strip here */
  onError: (message: string | null) => void;
  /** the box's colours; the theme's field look if absent */
  look?: ComposerLook;
}) {
  const i18n = useUiI18n();
  const [note, setNote] = useState("");
  const [internalOnly, setInternalOnly] = useState(false);
  const [posting, setPosting] = useState(false);
  const setPostError = onError;
  // Remounts the uploader after each pick, so choosing the same file again still fires a change.
  const [picks, setPicks] = useState(0);

  const busy = async (work: () => Promise<unknown>, after: () => void) => {
    setPosting(true);
    setPostError(null);
    try {
      await work();
      after();
      setInternalOnly(false);
    } catch (e) {
      setPostError(e instanceof Error ? e.message : String(e));
    } finally {
      setPosting(false);
    }
  };
  const post = () => note.trim()
    ? busy(() => onComment(note.trim(), side === "internal" && internalOnly), () => setNote(""))
    : Promise.resolve();
  const attach = (file: File | undefined) => {
    setPicks((n) => n + 1);
    if (!file || !onUpload) return;
    if (file.size > FILE_MAX_MB * 1024 * 1024) return setPostError(i18n.getText("UI_FILE_MAX", String(FILE_MAX_MB)));
    void busy(() => onUpload(file, side === "internal" && internalOnly), () => {});
  };

  // Leading: attach, then staff's internal-only switch; trailing: send.
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
      <Composer value={note} onInput={setNote} onSend={() => void post()} maxlength={4000} disabled={posting} look={look}
        placeholder={i18n.getText(side === "internal" ? "UI_COMMENT_STAFF" : "UI_COMMENT_CLIENT")} accessibleName={i18n.getText("UI_COMMENT")}
        leading={<>
          {onUpload ? (
            // No margin: the uploader wears an Input's .25rem, which made the row taller than the field.
            <FileUploader key={picks} hideInput maxFileSize={FILE_MAX_MB} disabled={posting} style={{ margin: 0 }}
              accessibleName={i18n.getText("UI_ATTACH_NAME")}
              onFileSizeExceed={() => { setPicks((n) => n + 1); setPostError(i18n.getText("UI_FILE_MAX", String(FILE_MAX_MB))); }}
              onChange={(e) => attach(e.detail.files?.[0])}>
              <Button design="Transparent" icon="attachment" tooltip={i18n.getText("UI_ATTACH")} disabled={posting} />
            </FileUploader>
          ) : null}
          {side === "internal" ? (
            // Off by default: a comment or file on a customer's quotation is for the customer unless said otherwise.
            <ToggleButton design="Transparent" icon="locked" pressed={internalOnly} disabled={posting}
              tooltip={i18n.getText("UI_INTERNAL_TOGGLE")} onClick={() => setInternalOnly((v) => !v)} />
          ) : null}
        </>}
        trailing={
          <Button design="Emphasized" icon="paper-plane" tooltip={i18n.getText("UI_POST")} accessibleName={i18n.getText("UI_POST")}
            disabled={posting || !note.trim()} onClick={() => void post()} />
        } />
    </div>
  );
}

export type TimelineComposerProps = Parameters<typeof TimelineComposer>[0];

/** A timeline's problems as page messages: its read failed, or a comment or file was refused. */
export function timelineMessages(o: { readError?: Error | null; postError?: string | null; group: string; section?: string },
  t: (key: string) => string): PageMessage[] {
  return [
    ...(o.readError ? [{ id: "timeline:read", type: "Negative" as const, text: t("UI_TIMELINE_UNREAD"), detail: o.readError.message, group: o.group, section: o.section }] : []),
    ...(o.postError ? [{ id: "timeline:post", type: "Negative" as const, text: t("UI_COMMENT_REFUSED"), detail: o.postError, group: o.group, section: o.section }] : []),
  ];
}
