import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  db, configModel, configuration, configurationEvent, EXTERNAL_ROLES, member, pipeline, portalCompany, stepInfo, user,
  type MovedPayload, type PipelineStep, type NotificationParams, type RevisionDiff, type SapStepPayload,
} from "@confire/db";
import { tenantCurrency } from "./b1.ts";
import { modelLabels } from "./config-project.ts";
import { CONFIRE, MAIL_LOCALE, mailLang, type MailLang } from "./mail/layout.tsx";
import type { SendResult } from "./mail/mailer.ts";
import {
  clientOnboardedMail, clientProjectMail, staffRequestMail, type ClientEventKind, type StaffEventKind,
} from "./mail/portal-mail.tsx";
import { englishDocName, mailFailedMail } from "./mail/document-mail.tsx";
import { deliver, staffOf, type NotificationType, type Person } from "./notifications.ts";
import { tenantBrand } from "./portal/settings.ts";
import { appTenantUrl, portalTenantUrl } from "./tenant.ts";
import { en } from "./i18n/en.ts";
import { es } from "./i18n/es.ts";

// The producer of project notifications (spec 2026-10-22-notifications-design.md §4, §7): which
// catalog type an event is, who is eligible, and the mail they would get — notifications.ts then
// applies each person's own switches. Called once the event's transaction has committed, and never
// awaited by the request: a notification is never on the critical path, and a mail failure lands on
// the event row's `mailError` instead of failing anything. Eligibility is read at send time, so
// someone who has left the company or the supplier since gets nothing. Whoever caused the event is
// never told of it.
// ponytail: no retry queue — there is no job runner; add an outbox table when a lost mail matters.

/** A fixed step's document → what the client hears, once, as it happens. */
const DOC_TYPE: Partial<Record<string, NotificationType>> = {
  quoted: "project.quoted", ordered: "project.order", in_production: "project.production",
  delivered: "project.delivery", invoiced: "project.invoice", reclamation: "reclamation.opened",
};

/** Which catalog type an event is (pipelines spec §5.6). A client's move to staff's turn is `request.moved`
 *  (a submit, an answer to the quote); its undo tells nobody. A staff move is the client's `project.moved` —
 *  never into the private draft, which only a client's own move makes. A document's step is its own type; a
 *  drop back out of a reclamation tells nobody. `revised` is absent (its move's mail lists it), and so is
 *  `document_sent` (the document went from the tenant's mailbox, its step already told them). */
function typeOf(e: { kind: string; actorSide: string; visibility: string; payload: unknown }, steps: PipelineStep[]): NotificationType | undefined {
  if (e.kind === "assigned") return "request.assigned";
  if (e.visibility === "internal") return undefined;
  if (e.kind === "comment" || e.kind === "file") return `${e.actorSide === "external" ? "request" : "project"}.${e.kind}`;
  if (e.kind !== "moved") return undefined;
  const m = e.payload as MovedPayload;
  if (m.by === "client") return stepInfo(steps, m.to, true)?.turn === "staff" ? "request.moved" : undefined;
  if (m.from === "reclamation") return undefined;
  return DOC_TYPE[m.to] ?? (m.by === "staff" ? "project.moved" : undefined);
}

/** A step's name in a client mail's language: the supplier's own name for it, else its translation. */
const stepName = (steps: PipelineStep[], key: string, lang: MailLang): string => {
  const label = steps.find((s) => s.key === key)?.label;
  const k = `STEP_${key.toUpperCase()}` as keyof typeof en;
  return label ?? (lang === "es" ? es[k] : undefined) ?? en[k] ?? key;
};

const inFlight = new Set<Promise<unknown>>();
/** Every notification started so far, finished — and whatever they started in turn (a document
 *  mail's run ends in its event's notification) — what a test waits on before reading devOutbox. */
export async function notificationsSettled(): Promise<void> {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

/** Off the request path, never throwing, and awaited by notificationsSettled: notifications here, the
 *  document mail's print-and-send (document-mail.ts). */
export function background(work: () => Promise<unknown>): void {
  const p: Promise<unknown> = work().catch((e) => console.error("[notify]", e)).finally(() => inFlight.delete(p));
  inFlight.add(p);
}

/** After commit: tell whoever §4 makes eligible. `revisedId` is the `revised` event the same
 *  transition wrote, listed in its mail. */
export const notifyInBackground = (tenantId: string, eventId: string, revisedId: string | null = null) =>
  background(() => notifyEvent(tenantId, eventId, revisedId));

/** The client side (§4): the project's creator, while they still hold a seat at its company. */
const creator = (tenantId: string, cardCode: string, userId: string): Promise<Person[]> => db
  .select({ userId: user.id, email: user.email, name: user.name })
  .from(member).innerJoin(user, eq(user.id, member.userId))
  .where(and(
    eq(member.organizationId, tenantId), inArray(member.role, EXTERNAL_ROLES),
    eq(member.cardCode, cardCode), eq(member.userId, userId),
  ));

/** The staff side (§4): the assignee while still on staff. With none — a first submit, or an assignee
 *  who has left — every staff member, of whom notifications.ts keeps those who have the type on, so a
 *  request is never silent. */
async function assigneeOrStaff(tenantId: string, assigneeId: string | null): Promise<Person[]> {
  if (assigneeId) {
    const r = await staffOf(tenantId, eq(member.userId, assigneeId));
    if (r.length) return r;
  }
  return staffOf(tenantId);
}

/** The words a revision line is built from, in the client mail's language. */
const REVISION_WORDS: Record<MailLang, { yes: string; no: string; batches: string; changed: (n: number) => string; rows: string }> = {
  en: { yes: "Yes", no: "No", batches: "Batch quantities", changed: (n) => `${n} row${n === 1 ? "" : "s"} changed`, rows: "rows" },
  es: { yes: "Sí", no: "No", batches: "Cantidades por lote", changed: (n) => `${n} fila${n === 1 ? " modificada" : "s modificadas"}`, rows: "filas" },
};

/** A revision as the lines its mail lists — the timeline's Revision, as text. */
export function revisionLines(d: RevisionDiff, labels: Record<string, string>, lang: MailLang = "en"): string[] {
  const w = REVISION_WORDS[lang];
  const show = (v: unknown): string =>
    v === undefined || v === null || v === "" ? "—"
    : Array.isArray(v) ? v.join(", ")
    : typeof v === "boolean" ? (v ? w.yes : w.no)
    : String(v);
  return [
    ...Object.entries(d.entries).map(([k, [a, b]]) => `${labels[k] ?? k}: ${show(a)} → ${show(b)}`),
    ...(d.batches ? [`${w.batches}: ${show(d.batches[0])} → ${show(d.batches[1])}`] : []),
    ...Object.entries(d.tables).map(([k, [a, b]]) =>
      `${labels[k] ?? k}: ${a === b ? w.changed(b) : `${a} → ${b} ${w.rows}`}`),
  ];
}

async function revisionOf(revisedId: string, modelId: string, lang: MailLang): Promise<string[]> {
  const [[ev], [m]] = await Promise.all([
    db.select({ payload: configurationEvent.payload }).from(configurationEvent).where(eq(configurationEvent.id, revisedId)).limit(1),
    db.select({ definition: configModel.definition }).from(configModel).where(eq(configModel.id, modelId)).limit(1),
  ]);
  return ev?.payload ? revisionLines(ev.payload as RevisionDiff, modelLabels(m?.definition), lang) : [];
}

/** The bell shows a note's start; the mail and the timeline carry all of it. */
const excerpt = (note: string | null) => note && note.length > 140 ? `${note.slice(0, 139).trimEnd()}…` : note;

async function notifyEvent(tenantId: string, eventId: string, revisedId: string | null): Promise<void> {
  const [e] = await db
    .select({
      kind: configurationEvent.kind, actorSide: configurationEvent.actorSide, actorUserId: configurationEvent.actorUserId,
      visibility: configurationEvent.visibility, note: configurationEvent.note, payload: configurationEvent.payload,
      configId: configurationEvent.configurationId, actorName: user.name, at: configurationEvent.at,
    })
    .from(configurationEvent).leftJoin(user, eq(user.id, configurationEvent.actorUserId))
    .where(and(eq(configurationEvent.id, eventId), eq(configurationEvent.tenantId, tenantId)))
    .limit(1);
  if (!e) return;
  const [p] = await db
    .select({
      name: configuration.name, clientPrivate: configuration.clientPrivate, createdBy: configuration.createdBy,
      assigneeId: configuration.assigneeId, modelId: configuration.modelId, portalCardCode: configuration.portalCardCode,
      customer: configuration.customer, steps: pipeline.steps,
      cardCode: portalCompany.cardCode, cardName: portalCompany.cardName, languageCode: portalCompany.languageCode,
    })
    .from(configuration)
    .innerJoin(pipeline, eq(pipeline.id, configuration.pipelineId))
    .leftJoin(portalCompany, and(eq(portalCompany.tenantId, configuration.tenantId), eq(portalCompany.cardCode, configuration.portalCardCode)))
    .where(and(eq(configuration.id, e.configId), eq(configuration.tenantId, tenantId)))
    .limit(1);
  if (!p) return;
  const type = typeOf(e, p.steps);
  if (!type) return;
  // No company: an internal-only configuration tells nobody — but a reclamation, which staff hear of on
  // any configuration. A client's private draft is private (rule 5): its comments and files reach no one.
  if (type !== "reclamation.opened" && (!p.cardCode || (e.actorSide === "external" && p.clientPrivate))) return;
  const move = e.kind === "moved" ? e.payload as MovedPayload : null;

  const eligible = type.startsWith("project.") ? await creator(tenantId, p.cardCode!, p.createdBy)
    // The new assignee only: "assigned to you" means nothing to anyone else.
    : type === "request.assigned" ? await staffOf(tenantId, eq(member.userId, (e.payload as { assigneeId: string }).assigneeId))
    : await assigneeOrStaff(tenantId, p.assigneeId);
  const to = eligible.filter((x) => x.userId !== e.actorUserId);
  if (!to.length) return;

  const { slug, brand } = await tenantBrand(tenantId);
  const actorName = e.actorName ?? "Someone";
  const fileName = e.kind === "file" ? ((e.payload as { name?: string } | null)?.name ?? null) : null;
  const companyName = p.cardName ?? p.customer?.cardName ?? "";
  // The bell's step: its key, and the supplier's own name when it has one (the app translates the rest).
  const step: NotificationParams = move ? { step: move.to, stepLabel: p.steps.find((x) => x.key === move.to)?.label ?? null } : {};
  const params: NotificationParams = { projectName: p.name, actorName, note: excerpt(e.note), fileName, ...step };
  const mailKey = `batch-event/${eventId}`;
  let r: SendResult & { mailed: string[] };
  if (type.startsWith("project.")) {
    const q = move?.to === "quoted" ? (e.payload as { docNum: number | null; value: number }) : null;
    const doc = move && move.by === "sap" ? (e.payload as SapStepPayload) : null;
    const currency = q ? await tenantCurrency(tenantId) : null;
    const path = `/projects/${e.configId}`;
    // The client's mail is in its company's SAP language.
    const lang = mailLang(p.languageCode);
    const target = move ? stepInfo(p.steps, move.to, true) : null;
    const kind: ClientEventKind = type === "project.moved"
      ? target?.outcome === "lost" ? "declined" : target?.turn === "client" ? "returned" : "moved"
      : type.slice("project.".length) as ClientEventKind;
    const common = {
      brand, kind, projectName: p.name, note: e.note, fileName, lang,
      docNum: doc?.docNum ?? null, stepName: move ? stepName(p.steps, move.to, lang) : undefined,
      actorName: e.actorName ?? (lang === "es" ? "Alguien" : "Someone"),
      revision: revisedId ? await revisionOf(revisedId, p.modelId, lang) : [],
      quote: q ? {
        docNum: q.docNum,
        value: `${q.value.toLocaleString(MAIL_LOCALE[lang], { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`,
      } : null,
      url: portalTenantUrl(slug, path),
    };
    r = await deliver({
      tenantId, type, to, params: q || doc ? { ...params, docNum: (q ?? doc)!.docNum } : params, path, mailKey,
      mail: (x) => clientProjectMail({ ...common, to: x.email }),
    });
  } else {
    // Internal mail is Confire's, from notify@mail.<domain>.
    const path = `/configs/${e.configId}`;
    const kind: StaffEventKind = type === "reclamation.opened" ? "reclamation"
      : type === "request.assigned" ? "assigned"
      : move ? await staffMoveKind(e.configId, move, e.at, p.steps)
      : e.kind as StaffEventKind;
    const doc = type === "reclamation.opened" ? (e.payload as SapStepPayload) : null;
    const common = {
      brand: CONFIRE, kind, companyName, projectName: p.name, actorName, note: e.note, fileName,
      stepName: move ? stepName(p.steps, move.to, "en") : undefined, docNum: doc?.docNum ?? null,
      url: appTenantUrl(slug, path),
    };
    r = await deliver({
      tenantId, type, to, params: { ...params, companyName, ...(doc ? { docNum: doc.docNum } : {}) }, path, mailKey,
      mail: (x) => staffRequestMail({ ...common, to: x.email }),
    });
  }
  if (r.error || r.mailed.length) {
    await db.update(configurationEvent).set(r.error ? { mailError: r.error } : { mailedTo: r.mailed })
      .where(eq(configurationEvent.id, eventId));
  }
}

/** What a client's move to staff's turn says in staff's mail: an answer to the quote, a resubmit (staff
 *  had sent it back: the move before this one was theirs), a submit (a first one, or after the client's
 *  own withdraw), else a plain move. */
async function staffMoveKind(configId: string, m: MovedPayload, at: Date, steps: PipelineStep[]): Promise<StaffEventKind> {
  if (m.from === "quoted") {
    const fromIdx = steps.findIndex((s) => s.key === "quoted");
    return steps.findIndex((s) => s.key === m.to) > fromIdx ? "quote_accepted" : "quote_declined";
  }
  if (stepInfo(steps, m.from, true)?.turn !== "client") return "moved";
  const [before] = await db.select({ by: sql<string>`${configurationEvent.payload}->>'by'` }).from(configurationEvent).where(and(
    eq(configurationEvent.configurationId, configId), eq(configurationEvent.kind, "moved"), sql`${configurationEvent.at} < ${at}`,
  )).orderBy(desc(configurationEvent.at)).limit(1);
  return before?.by === "staff" ? "resubmitted" : "submitted";
}

/** §5.4 step 6: the inviter hears that their new client's lead now exists in B1 — if they still
 *  work for the supplier. */
export function notifyOnboarded(o: {
  tenantId: string; invitationId: string; inviterId: string | null;
  client: { name: string; email: string }; cardCode: string; cardName: string;
}): void {
  background(async () => {
    if (!o.inviterId) return;
    const to = await staffOf(o.tenantId, eq(member.userId, o.inviterId));
    if (!to.length) return;
    const { slug } = await tenantBrand(o.tenantId);
    const path = `/b1/BusinessPartners/${encodeURIComponent(o.cardCode)}`;
    const r = await deliver({
      tenantId: o.tenantId, type: "client.onboarded", to, path, mailKey: `onboarded/${o.invitationId}`,
      params: { actorName: o.client.name, companyName: o.cardName, cardCode: o.cardCode },
      mail: (x) => clientOnboardedMail({
        brand: CONFIRE, to: x.email, invitationId: o.invitationId,
        clientName: o.client.name, clientEmail: o.client.email, cardCode: o.cardCode, cardName: o.cardName,
        url: appTenantUrl(slug, path),
      }),
    });
    if (r.error) console.error(`[mail] onboarded ${o.cardCode} failed: ${r.error}`);
  });
}

/** The document mail did not go out (document-mail spec §5.5 step 5): the poster hears it — bell and
 *  Confire's mail, by their own switches — if they are still on staff. Nothing retries. */
export function notifyMailFailed(o: {
  tenantId: string; posterId: string; entity: string; docEntry: number; docNum: number | null; cardCode: string; error: string;
}): void {
  background(async () => {
    const to = await staffOf(o.tenantId, eq(member.userId, o.posterId));
    if (!to.length) return;
    const { slug } = await tenantBrand(o.tenantId);
    const path = `/b1/${o.entity}/${o.docEntry}`;
    const docNum = String(o.docNum ?? o.docEntry);
    const r = await deliver({
      tenantId: o.tenantId, type: "document.mail_failed", to, path, mailKey: `mail-failed/${o.tenantId}/${o.entity}/${o.docEntry}`,
      params: { entity: o.entity, docNum, cardCode: o.cardCode, note: o.error },
      mail: (x) => mailFailedMail({
        to: x.email, docName: englishDocName(o.entity), docNum, cardCode: o.cardCode, error: o.error, url: appTenantUrl(slug, path),
      }),
    });
    if (r.error) console.error(`[mail] mail-failed ${o.entity} ${o.docEntry} failed: ${r.error}`);
  });
}
