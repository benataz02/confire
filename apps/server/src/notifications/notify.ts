import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  canRead, db, configModel, configuration, quotation, quotationEvent, request, EXTERNAL_ROLES, member, portalCompany, uiUserState, user,
  type MovedPayload, type NotificationParams, type QuotationEventKind, type QuotedPayload, type RevisionDiff, type SapStepPayload,
} from "@confire/db";
import { licenseOf } from "@confire/db/license";
import { tenantCurrency } from "../sap/b1.ts";
import { modelLabels } from "@confire/config-engine";
import { CONFIRE, MAIL_LOCALE, mailLang, staffLang, type MailLang } from "../platform/mail/layout.tsx";
import {
  clientOnboardedMail, clientQuotationMail, quotationLabel, staffQuotationMail, type ClientEventKind, type StaffEventKind,
} from "../portal/portal-mail.tsx";
import type { Mail } from "../platform/mail/mailer.ts";
import { docName, mailFailedMail } from "../documents/letter.tsx";
import { deliver, staffOf, type NotificationType, type Person } from "./notifications.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { tenantBrand } from "../portal/settings.ts";
import { SALES_PERSON_KEY } from "../views/ui-views.ts";
import { appTenantUrl, portalTenantUrl } from "../platform/tenant.ts";
import { stepText } from "../platform/i18n/index.ts";

// The producer of quotation notifications (spec 2026-12-06-quotations-design.md §5.5, §5.10; notifications spec
// 2026-10-22 §4, §7): which catalog type an event is, who is eligible, and the mail they would get —
// notifications.ts then applies each person's own switches. Called once the event's transaction has committed,
// and never awaited by the request: a notification is never on the critical path, and a mail failure lands on
// the event row's `mailError` instead of failing anything. Eligibility is read at send time, so someone who has
// left the company or the supplier since gets nothing. Whoever caused the event is never told of it.
// ponytail: no retry queue — there is no job runner; add an outbox table when a lost mail matters.

/** A fixed step's document → what the customer hears, once, as it happens; a reclamation is staff's. */
const DOC_TYPE: Partial<Record<string, NotificationType>> = {
  quoted: "quotation.client.quoted", ordered: "quotation.client.order", in_production: "quotation.client.production",
  delivered: "quotation.client.delivery", invoiced: "quotation.client.invoice", reclamation: "reclamation.opened",
};

/** Which catalog type an event is. The customer's acts are staff's `quotation.*`: a submit, an answer to the
 *  quote (every customer move is one), a comment, a file. Staff's are the customer's `quotation.client.*`. A
 *  withdraw tells nobody (the undo of a submit); a drop back out of a reclamation neither. `revised` is absent
 *  (its quote's mail lists it), and so is `document_sent` (the document went from the tenant's mailbox, its
 *  step already told them). */
function typeOf(e: { kind: QuotationEventKind; actorSide: string; visibility: string; payload: unknown }): NotificationType | undefined {
  if (e.visibility === "internal") return undefined;
  const byClient = e.actorSide === "external";
  switch (e.kind) {
    case "submitted": return "quotation.moved";
    case "comment": return byClient ? "quotation.comment" : "quotation.client.comment";
    case "file": return byClient ? "quotation.file" : "quotation.client.file";
    case "moved": {
      const m = e.payload as MovedPayload;
      if (m.by === "client") return "quotation.moved";
      if (m.from === "reclamation") return undefined;
      return DOC_TYPE[m.to] ?? (m.by === "staff" ? "quotation.client.moved" : undefined);
    }
    default: return undefined;
  }
}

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

/** After commit: tell whoever is eligible for event `eventId`. */
export const notifyInBackground = (tenantId: string, eventId: string) => background(() => notifyEvent(tenantId, eventId));

/** The customer side: every seat at the quotation's company. */
const seatsOf = (tenantId: string, cardCode: string): Promise<Person[]> => db
  .select({ userId: user.id, email: user.email, name: user.name })
  .from(member).innerJoin(user, eq(user.id, member.userId))
  .where(and(eq(member.organizationId, tenantId), inArray(member.role, EXTERNAL_ROLES), eq(member.cardCode, cardCode)))
  .orderBy(user.name);

/** The staff side (§5.5): the members whose own sales employee (the user menu's pick) is the quotation's. With
 *  none — no sales employee on it, or nobody on staff who picked it — every staff member, of whom
 *  notifications.ts keeps those who have the type on, so a quotation is never silent. Only those with Read on SAP's
 *  Quotations (Settings → Users): a quotation's bell and mail name its customer, number and note. */
export async function salesStaff(tenantId: string, salesPersonCode: number | null): Promise<Person[]> {
  if (salesPersonCode !== null) {
    const r = await readers(tenantId, await staffOf(tenantId, inArray(member.userId, db.select({ userId: uiUserState.userId }).from(uiUserState).where(and(
      eq(uiUserState.tenantId, tenantId), eq(uiUserState.key, SALES_PERSON_KEY),
      sql`${uiUserState.value}->'code' = to_jsonb(${salesPersonCode}::int)`,
    )))));
    if (r.length) return r;
  }
  return readers(tenantId, await staffOf(tenantId));
}

/** `people` who may read SAP's Quotations. ponytail: two queries a person per notification; read the presets once
 *  for the tenant if a large staff makes it show. A member gone since counts as none (fails closed). */
async function readers(tenantId: string, people: Person[]): Promise<Person[]> {
  const ok = await Promise.all(people.map((p) => staffAccessOf(tenantId, p.userId).then((a) => canRead(a, "Quotations"), () => false)));
  return people.filter((_, i) => ok[i]);
}

/** The words a revision line is built from, in the client mail's language. */
const REVISION_WORDS: Record<MailLang, { yes: string; no: string; batches: string; changed: (n: number) => string; rows: string }> = {
  en: { yes: "Yes", no: "No", batches: "Batch quantities", changed: (n) => `${n} row${n === 1 ? "" : "s"} changed`, rows: "rows" },
  es: { yes: "Sí", no: "No", batches: "Cantidades por lote", changed: (n) => `${n} fila${n === 1 ? " modificada" : "s modificadas"}`, rows: "filas" },
};

/** A revision as the lines its mail lists — the timeline's Revision, as text. */
function revisionLines(d: RevisionDiff, labels: Record<string, string>, lang: MailLang = "en"): string[] {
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

/** The `revised` events of the (re-)quote `quotedId`: lifecycle.ts writes them in its transaction just before
 *  it, so they are the run of `revised` right before it — an earlier round's ended at its own quote. Compared in
 *  SQL (a timestamptz read into JS loses its microseconds). Each block's lines are named by it when several
 *  changed. */
async function revisionOf(quotedId: string, lang: MailLang): Promise<string[]> {
  const q = alias(quotationEvent, "q");
  const rows = await db.select({ payload: quotationEvent.payload, name: configuration.name, definition: configModel.definition })
    .from(quotationEvent).innerJoin(q, eq(q.id, quotedId))
    .leftJoin(configuration, eq(configuration.id, quotationEvent.configurationId))
    .leftJoin(configModel, eq(configModel.id, configuration.modelId))
    .where(and(
      eq(quotationEvent.quotationId, q.quotationId), eq(quotationEvent.kind, "revised"), lt(quotationEvent.at, q.at),
      sql`not exists (select 1 from ${quotationEvent} x where x.quotation_id = ${q.quotationId} and x.kind <> 'revised'
        and x.at > ${quotationEvent.at} and x.at < ${q.at})`,
    ))
    .orderBy(quotationEvent.at);
  return rows.flatMap((r) => revisionLines(r.payload as RevisionDiff, modelLabels(r.definition ?? undefined), lang)
    .map((l) => (rows.length > 1 && r.name ? `${r.name} · ${l}` : l)));
}

/** The bell shows a note's start; the mail and the timeline carry all of it. */
const excerpt = (note: string | null) => note && note.length > 140 ? `${note.slice(0, 139).trimEnd()}…` : note;

async function notifyEvent(tenantId: string, eventId: string): Promise<void> {
  const [e] = await db
    .select({
      kind: quotationEvent.kind, actorSide: quotationEvent.actorSide, actorUserId: quotationEvent.actorUserId,
      visibility: quotationEvent.visibility, note: quotationEvent.note, payload: quotationEvent.payload,
      quotationId: quotationEvent.quotationId, requestId: quotationEvent.requestId, actorName: user.name,
    })
    .from(quotationEvent).leftJoin(user, eq(user.id, quotationEvent.actorUserId))
    .where(and(eq(quotationEvent.id, eventId), eq(quotationEvent.tenantId, tenantId)))
    .limit(1);
  if (!e) return;
  const type = typeOf(e);
  if (!type) return;
  const company = (cardCode: typeof quotation.cardCode | typeof request.cardCode) =>
    and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, cardCode));
  const lang = { companyName: portalCompany.cardName, languageCode: portalCompany.languageCode };
  const [q] = e.requestId
    ? await db.select({
      private: sql<boolean>`${request.status} = 'private'`, docEntry: sql<number | null>`null`, cardCode: request.cardCode,
      cardName: request.cardName, salesPersonCode: request.salesPersonCode, docNum: sql<number | null>`null`,
      currency: sql<string | null>`null`, createdAt: request.createdAt, reference: sql<string | null>`${request.header}->>'NumAtCard'`, ...lang,
    }).from(request).leftJoin(portalCompany, company(request.cardCode))
      .where(and(eq(request.id, e.requestId), eq(request.tenantId, tenantId))).limit(1)
    : await db.select({
      private: sql<boolean>`false`, docEntry: quotation.b1DocEntry, cardCode: quotation.cardCode, cardName: quotation.cardName,
      salesPersonCode: quotation.salesPersonCode, docNum: quotation.docNum, currency: quotation.currency, createdAt: quotation.createdAt,
      reference: sql<string | null>`null`, ...lang,
    }).from(quotation).leftJoin(portalCompany, company(quotation.cardCode))
      .where(and(eq(quotation.id, e.quotationId!), eq(quotation.tenantId, tenantId))).limit(1);
  // A customer's private request is theirs alone (its comments and files reach no one): staff never see it.
  if (!q || q.private) return;
  const client = type.startsWith("quotation.client.");
  // The customer hears of its company's requests and of every quotation to it, whoever made it. The company is the
  // request's CardCode, or the quotation's mirrored one (§5.1). A supplier without the Portal license tells no
  // customer anything (staff still hear of it).
  const eligible = !client ? await salesStaff(tenantId, q.salesPersonCode)
    : q.cardCode && (await licenseOf(tenantId)).effective.portal ? await seatsOf(tenantId, q.cardCode) : [];
  const to = eligible.filter((x) => x.userId !== e.actorUserId);
  if (!to.length) return;

  const { slug, brand } = await tenantBrand(tenantId);
  const move = e.kind === "moved" ? e.payload as MovedPayload : null;
  const quoted = move?.to === "quoted" ? e.payload as QuotedPayload : null;
  const doc = move?.by === "sap" ? e.payload as SapStepPayload : null;
  const quotationNum = quoted?.docNum ?? q.docNum;
  const actorName = e.actorName ?? "Someone";
  const fileName = e.kind === "file" ? ((e.payload as { name?: string } | null)?.name ?? null) : null;
  const companyName = q.companyName ?? q.cardName ?? "";
  // One path in both apps: a request's page, or the quotation's SAP record.
  const path = e.requestId ? `/Requests/${e.requestId}` : `/Quotations/${q.docEntry}`;
  // The bell's inputs: the step as its key and the document's entity (each app translates them); a request is
  // named by the customer's own reference (NumAtCard), having no number.
  const params: NotificationParams = {
    actorName, companyName, quotationNum, reference: q.reference || null, note: excerpt(e.note), fileName,
    ...(move ? { step: move.to } : {}), ...(doc ? { entity: doc.entity, docNum: doc.docNum } : {}),
  };
  const mailKey = `quotation-event/${eventId}`;
  let mail: (x: Person) => Mail;
  if (client) {
    // The customer's mail is in its company's SAP language.
    const lang = mailLang(q.languageCode);
    const currency = quoted ? q.currency ?? await tenantCurrency(tenantId) : null;
    const kind: ClientEventKind = type === "quotation.client.moved" ? (move!.to === "declined" ? "declined" : "moved")
      : type.slice("quotation.client.".length) as ClientEventKind;
    const common = {
      brand, kind, quotation: quotationLabel(quotationNum, q.createdAt, lang), note: e.note, fileName, lang,
      docNum: doc?.docNum ?? null, stepName: move ? stepText(move.to, lang) : undefined,
      actorName: e.actorName ?? (lang === "es" ? "Alguien" : "Someone"),
      revision: quoted ? await revisionOf(eventId, lang) : [],
      value: quoted ? `${quoted.value.toLocaleString(MAIL_LOCALE[lang], { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}` : null,
      url: portalTenantUrl(slug, path),
    };
    mail = (x) => clientQuotationMail({ ...common, to: x.email });
  } else {
    // Internal mail is Confire's, from notify@mail.<domain>, in each recipient's own language.
    const kind: StaffEventKind = type === "reclamation.opened" ? "reclamation"
      : move ? (move.to === "accepted" ? "quote_accepted" : "quote_declined")
      : e.kind as "submitted" | "comment" | "file";
    const common = {
      brand: CONFIRE, kind, companyName, actorName,
      note: e.note, fileName, docNum: doc?.docNum ?? null, url: appTenantUrl(slug, path),
    };
    mail = (x) => {
      const lang = staffLang(x.preferences);
      return staffQuotationMail({ ...common, lang, quotation: quotationLabel(quotationNum, q.createdAt, lang), to: x.email });
    };
  }
  const r = await deliver({ tenantId, type, to, params, path, mailKey, mail });
  if (r.error || r.mailed.length) {
    await db.update(quotationEvent).set(r.error ? { mailError: r.error } : { mailedTo: r.mailed })
      .where(eq(quotationEvent.id, eventId));
  }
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
    const path = `/BusinessPartners/${encodeURIComponent(o.cardCode)}`;
    const r = await deliver({
      tenantId: o.tenantId, type: "client.onboarded", to, path, mailKey: `onboarded/${o.invitationId}`,
      params: { actorName: o.client.name, companyName: o.cardName, cardCode: o.cardCode },
      mail: (x) => clientOnboardedMail({
        brand: CONFIRE, lang: staffLang(x.preferences), to: x.email, invitationId: o.invitationId,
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
    const path = `/${o.entity}/${o.docEntry}`;
    const docNum = String(o.docNum ?? o.docEntry);
    const r = await deliver({
      tenantId: o.tenantId, type: "document.mail_failed", to, path, mailKey: `mail-failed/${o.tenantId}/${o.entity}/${o.docEntry}`,
      params: { entity: o.entity, docNum, cardCode: o.cardCode, note: o.error },
      mail: (x) => {
        const lang = staffLang(x.preferences);
        return mailFailedMail({ to: x.email, lang, docName: docName(o.entity, lang), docNum, cardCode: o.cardCode, error: o.error, url: appTenantUrl(slug, path) });
      },
    });
    if (r.error) console.error(`[mail] mail-failed ${o.entity} ${o.docEntry} failed: ${r.error}`);
  });
}
