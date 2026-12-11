import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { activity, company, crmSettings, db, deal, dealQuotation, person, pipeline, request, requestStepView, user } from "@confire/db";
import { escapeLiteral, readPages } from "@confire/b1";
import { ADDON_NAME, type Addon } from "@confire/db/license";
import {
  DEFAULT_SETTINGS, fitOf, intentOf, isStalled, nextStepOf, outcomeOf,
  type CallOutcome, type CALL_OUTCOMES, type Channels, type CrmSettingsDoc, type Fact, type Permission, type PermissionChannel,
  type PersonSource, type PhoneLookup, type RejectReason, type Signal,
} from "@confire/db/crm";
import { assertStaff, createDeal } from "./deals.ts";
import { t } from "../platform/i18n/index.ts";
import { tenantCompany, tenantConnector, viaB1 } from "../sap/b1.ts";

// The CRM's companies, people, activities and channel permissions (spec 2026-11-23 §5.3) — their only
// writer, and the reads the desk and the company page draw from. Deals and pipelines are deals.ts' and
// pipelines.ts'. Every read and write is fenced on the tenant; an id from the browser is looked up under
// it before anything is written against it.

/** `https://www.Firma.es/contact` → `firma.es`: the dedupe key. Null for nothing usable. */
export function domainOf(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  const host = s.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0]!.replace(/^www\./, "").replace(/:\d+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

async function companyOf(tenantId: string, id: string) {
  const [row] = await db.select().from(company).where(and(eq(company.id, id), eq(company.tenantId, tenantId))).limit(1);
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

async function personOf(tenantId: string, id: string) {
  const [row] = await db.select().from(person).where(and(eq(person.id, id), eq(person.tenantId, tenantId))).limit(1);
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

// --- companies ------------------------------------------------------------------------------------

export type CompanyInput = {
  name?: string; cardCode?: string | null; domain?: string | null; website?: string | null; phone?: string | null;
  country?: string | null; region?: string | null; cnae?: string | null; employees?: string | null; ownerId?: string | null;
  recontactAt?: Date | null; exclusionChecked?: boolean;
  /** the page's facts grid: a changed value is stamped as the user's, an unchanged one keeps its source */
  facts?: { key: string; value: string }[];
};

/** A unique index refused it: the domain (or CardCode) is another company's. */
const isUnique = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === "23505"
  || (e as { cause?: { code?: string } })?.cause?.code === "23505";

async function companyByDomain(tenantId: string, domain: string) {
  const [row] = await db.select({ id: company.id, name: company.name }).from(company)
    .where(and(eq(company.tenantId, tenantId), eq(company.domain, domain))).limit(1);
  return row;
}

function columnsOf(input: CompanyInput, userId: string, prevFacts: Record<string, Fact> = {}) {
  const domain = input.domain !== undefined ? domainOf(input.domain) ?? domainOf(input.website) : undefined;
  return {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.cardCode !== undefined ? { cardCode: input.cardCode?.trim() || null } : {}),
    ...(domain !== undefined ? { domain } : {}),
    ...(input.website !== undefined ? { website: input.website?.trim() || null } : {}),
    ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
    ...(input.country !== undefined ? { country: input.country?.trim().toUpperCase() || null } : {}),
    ...(input.region !== undefined ? { region: input.region?.trim() || null } : {}),
    ...(input.cnae !== undefined ? { cnae: input.cnae?.trim() || null } : {}),
    ...(input.employees !== undefined ? { employees: input.employees || null } : {}),
    ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
    ...(input.recontactAt !== undefined ? { recontactAt: input.recontactAt } : {}),
    ...(input.exclusionChecked !== undefined ? { exclusionCheckedAt: input.exclusionChecked ? new Date() : null } : {}),
    ...(input.facts !== undefined ? {
      facts: Object.fromEntries(input.facts.filter((f) => f.key.trim()).map((f): [string, Fact] => {
        const key = f.key.trim();
        const prev = prevFacts[key];
        return [key, prev && prev.value === f.value ? prev : { value: f.value, source: { by: userId } }];
      })),
    } : {}),
  };
}

/** A new company. Deduped by domain against every company of the tenant: a second one is refused,
 *  naming the first (`data.id`, so the page can open it). */
export async function createCompany(tenantId: string, userId: string, input: CompanyInput & { name: string }): Promise<{ id: string }> {
  await assertStaff(tenantId, input.ownerId);
  const values = columnsOf({ domain: input.domain ?? input.website ?? null, ...input }, userId);
  try {
    const [ins] = await db.insert(company).values({ tenantId, ownerId: userId, ...values, name: input.name.trim() }).returning({ id: company.id });
    await refreshFit(tenantId, ins!.id);
    return { id: ins!.id };
  } catch (e) {
    throw await conflictOf(tenantId, e, values);
  }
}

/** What a failed company write throws: a unique violation is a CONFLICT naming the company that
 *  already has the domain (or saying the CardCode is taken); anything else as it came. */
async function conflictOf(tenantId: string, e: unknown, values: { domain?: string | null }): Promise<unknown> {
  if (!isUnique(e)) return e;
  const dup = values.domain ? await companyByDomain(tenantId, values.domain) : undefined;
  return new ORPCError("CONFLICT", { message: dup ? t("CRM_COMPANY_EXISTS", dup.name) : t("CRM_CARD_CODE_TAKEN"), data: { id: dup?.id ?? null } });
}

export async function updateCompany(tenantId: string, userId: string, id: string, input: CompanyInput): Promise<void> {
  const cur = await companyOf(tenantId, id);
  await assertStaff(tenantId, input.ownerId);
  const values = columnsOf(input, userId, cur.facts);
  // The switchboard's check stays dated as ticked: re-saving a ticked box keeps its day.
  if (input.exclusionChecked && cur.exclusionCheckedAt) delete (values as { exclusionCheckedAt?: Date }).exclusionCheckedAt;
  try {
    await db.update(company).set({ ...values, updatedAt: new Date() }).where(eq(company.id, id));
    await refreshFit(tenantId, id);
  } catch (e) {
    throw await conflictOf(tenantId, e, values);
  }
}

/** With its people, deals and activities (the foreign keys cascade); its quotations stay, unlinked. */
export async function removeCompany(tenantId: string, id: string): Promise<void> {
  const gone = await db.delete(company).where(and(eq(company.id, id), eq(company.tenantId, tenantId))).returning({ id: company.id });
  if (!gone.length) throw new ORPCError("NOT_FOUND");
}

// --- people ---------------------------------------------------------------------------------------

export type PersonInput = {
  name?: string; title?: string | null; email?: string | null; phone?: string | null; linkedinUrl?: string | null;
  howWeKnow?: string | null; exclusionChecked?: boolean;
};

const personColumns = (p: PersonInput) => ({
  ...(p.name !== undefined ? { name: p.name.trim() } : {}),
  ...(p.title !== undefined ? { title: p.title?.trim() || null } : {}),
  ...(p.email !== undefined ? { email: p.email?.trim().toLowerCase() || null } : {}),
  ...(p.phone !== undefined ? { phone: p.phone?.trim() || null } : {}),
  ...(p.linkedinUrl !== undefined ? { linkedinUrl: p.linkedinUrl?.trim() || null } : {}),
  ...(p.howWeKnow !== undefined ? { howWeKnow: p.howWeKnow?.trim() || null } : {}),
});

export async function createPerson(tenantId: string, companyId: string, input: PersonInput & { name: string },
  source: PersonSource = { kind: "manual", at: new Date().toISOString() }, channels: Channels = {}): Promise<{ id: string }> {
  await companyOf(tenantId, companyId);
  const [ins] = await db.insert(person).values({
    tenantId, companyId, source, channels, ...personColumns(input), name: input.name.trim(),
    exclusionCheckedAt: input.exclusionChecked ? new Date() : null,
  }).returning({ id: person.id });
  return { id: ins!.id };
}

export async function updatePerson(tenantId: string, id: string, input: PersonInput): Promise<void> {
  const cur = await personOf(tenantId, id);
  // A number changed is a number not checked yet; a ticked box keeps the day it was ticked.
  const phoneChanged = input.phone !== undefined && (input.phone?.trim() || null) !== cur.phone;
  const checked = input.exclusionChecked === undefined
    ? (phoneChanged ? null : undefined)
    : input.exclusionChecked ? (phoneChanged || !cur.exclusionCheckedAt ? new Date() : undefined) : null;
  await db.update(person).set({ ...personColumns(input), ...(checked !== undefined ? { exclusionCheckedAt: checked } : {}) })
    .where(eq(person.id, id));
}

export async function removePerson(tenantId: string, id: string): Promise<void> {
  const gone = await db.delete(person).where(and(eq(person.id, id), eq(person.tenantId, tenantId))).returning({ id: person.id });
  if (!gone.length) throw new ORPCError("NOT_FOUND");
}

/** What a channel may be used for, as a person recorded it (consent, an existing customer, legitimate
 *  interest) with its evidence; or an objection to that one channel. */
export async function setPermission(tenantId: string, userId: string, personId: string, channel: PermissionChannel,
  p: Pick<Permission, "state" | "basis" | "evidence">): Promise<void> {
  await personOf(tenantId, personId);
  const value: Permission = { ...p, at: new Date().toISOString(), by: userId };
  await db.update(person).set({ channels: sql`${person.channels} || ${JSON.stringify({ [channel]: value })}::jsonb` })
    .where(eq(person.id, personId));
}

/** The person objected: every channel closes at once and for good (no way back here — a new consent is
 *  a new conversation, recorded by hand). */
export async function recordObjection(tenantId: string, personId: string): Promise<void> {
  await personOf(tenantId, personId);
  await db.update(person).set({ objectedAt: sql`coalesce(${person.objectedAt}, now())` }).where(eq(person.id, personId));
}

/** GDPR art. 14's notice was given (the desk asks on a first contact). */
export async function recordNotice(tenantId: string, personId: string): Promise<void> {
  await personOf(tenantId, personId);
  await db.update(person).set({ noticeSentAt: sql`coalesce(${person.noticeSentAt}, now())` }).where(eq(person.id, personId));
}

// --- activities -----------------------------------------------------------------------------------

export type ActivityInput = {
  companyId: string; personId?: string | null; dealId?: string | null;
  kind: "call" | "meeting" | "email" | "note" | "task"; note?: string | null; dueAt?: Date | null;
};

/** A logged call, meeting, email or note (done now), or a task (due, open). The person and deal, when
 *  named, must be the company's. */
export async function logActivity(tenantId: string, userId: string, input: ActivityInput): Promise<{ id: string }> {
  await companyOf(tenantId, input.companyId);
  if (input.personId) {
    const p = await personOf(tenantId, input.personId);
    if (p.companyId !== input.companyId) throw new ORPCError("BAD_REQUEST", { message: t("CRM_PERSON_NOT_OF_COMPANY") });
  }
  if (input.dealId) {
    const [d] = await db.select({ id: deal.id }).from(deal)
      .where(and(eq(deal.id, input.dealId), eq(deal.tenantId, tenantId), eq(deal.companyId, input.companyId))).limit(1);
    if (!d) throw new ORPCError("NOT_FOUND");
  }
  const open = input.kind === "task" || (!!input.dueAt && input.dueAt > new Date());
  const [ins] = await db.insert(activity).values({
    tenantId, companyId: input.companyId, personId: input.personId ?? null, dealId: input.dealId ?? null,
    kind: input.kind, note: input.note?.trim() || null, dueAt: input.dueAt ?? null, doneAt: open ? null : new Date(), userId,
  }).returning({ id: activity.id });
  return { id: ins!.id };
}

/** A task done (or undone). Moves are history and never change. */
export async function completeTask(tenantId: string, id: string, done: boolean): Promise<void> {
  const r = await db.update(activity).set({ doneAt: done ? new Date() : null })
    .where(and(eq(activity.id, id), eq(activity.tenantId, tenantId), sql`${activity.dueAt} is not null`, sql`${activity.kind} <> 'move'`))
    .returning({ id: activity.id });
  if (!r.length) throw new ORPCError("NOT_FOUND");
}

// --- the calling desk -----------------------------------------------------------------------------

/** One call logged from the desk (§5.3): the company's open call tasks close, the call is recorded, and
 *  its outcome sets the next step — a call task, a parked company, or a deal on the default pipeline's
 *  first step with the person attached and the meeting as its task. "They asked for information by
 *  email" records an email permission (consent, this call as evidence); the art. 14 notice, its date.
 *  One transaction. */
export async function logCall(tenantId: string, userId: string, input: {
  companyId: string; personId?: string | null; outcome: (typeof CALL_OUTCOMES)[number]; note?: string | null;
  at?: Date | null; emailRequested?: boolean; noticeGiven?: boolean;
}, now = new Date()): Promise<{ activityId: string; dealId: string | null }> {
  const c = await companyOf(tenantId, input.companyId);
  const p = input.personId ? await personOf(tenantId, input.personId) : null;
  if (p && p.companyId !== c.id) throw new ORPCError("BAD_REQUEST", { message: t("CRM_PERSON_NOT_OF_COMPANY") });
  if (input.emailRequested && !p) throw new ORPCError("BAD_REQUEST", { message: t("CRM_PERMISSION_NEEDS_PERSON") });
  const next = nextStepOf(input.outcome, now, input.at);

  return db.transaction(async (tx) => {
    await tx.update(activity).set({ doneAt: now }).where(and(
      eq(activity.tenantId, tenantId), eq(activity.companyId, c.id), eq(activity.kind, "call"),
      sql`${activity.dueAt} is not null`, isNull(activity.doneAt)));
    const [call] = await tx.insert(activity).values({
      tenantId, companyId: c.id, personId: p?.id ?? null, kind: "call", outcome: input.outcome as CallOutcome,
      note: input.note?.trim() || null, userId, doneAt: now,
    }).returning({ id: activity.id });
    let dealId: string | null = null;
    if (next.kind === "task") {
      await tx.insert(activity).values({ tenantId, companyId: c.id, personId: p?.id ?? null, kind: "call", dueAt: next.dueAt, userId });
    } else if (next.kind === "park") {
      await tx.update(company).set({ recontactAt: next.until, updatedAt: now }).where(eq(company.id, c.id));
    } else {
      ({ id: dealId } = await createDeal(tenantId, userId, { name: c.name, companyId: c.id, personId: p?.id ?? null }, tx));
      if (next.meetingAt) {
        await tx.insert(activity).values({ tenantId, companyId: c.id, personId: p?.id ?? null, dealId, kind: "meeting", dueAt: next.meetingAt, userId });
      }
      // A meeting booked un-parks a company called again before its date.
      if (c.recontactAt) await tx.update(company).set({ recontactAt: null, updatedAt: now }).where(eq(company.id, c.id));
    }
    if (p && input.emailRequested) {
      const value: Permission = { state: "allowed", basis: "consent", evidence: `call:${call!.id}`, at: now.toISOString(), by: userId };
      await tx.update(person).set({ channels: sql`${person.channels} || ${JSON.stringify({ email: value })}::jsonb` }).where(eq(person.id, p.id));
    }
    if (p && input.noticeGiven) {
      await tx.update(person).set({ noticeSentAt: sql`coalesce(${person.noticeSentAt}, ${now})` }).where(eq(person.id, p.id));
    }
    return { activityId: call!.id, dealId };
  });
}

/** The end of the caller's today, in the server's zone. ponytail: one zone for the workspace; the user's
 *  own when callers sit in several. */
const endOfToday = (now: Date) => { const d = new Date(now); d.setHours(23, 59, 59, 999); return d; };

const DESK_CAP = 200;
/** A company's newest intent signal (its `signals` are dated jsonb). */
export const LATEST_SIGNAL = sql<string | null>`(select max(s->>'at') from jsonb_array_elements(${company.signals}) s)`;

/** Today's calls (§5.3): open call tasks due by today, earliest first, then companies never contacted,
 *  ranked by fit, then by their newest intent signal, then by date added (§5.4) — parked, proposed and
 *  rejected companies skipped. ponytail: everyone's queue; per owner once a team calls. */
export async function deskQueue(tenantId: string, now = new Date()) {
  const parked = sql`(${company.state} <> 'active' or (${company.recontactAt} is not null and ${company.recontactAt} > ${now}))`;
  const due = await db.select({
    companyId: company.id, name: company.name, country: company.country, region: company.region,
    taskId: activity.id, dueAt: activity.dueAt, personId: activity.personId,
  }).from(activity).innerJoin(company, eq(company.id, activity.companyId))
    .where(and(eq(activity.tenantId, tenantId), eq(activity.kind, "call"), isNull(activity.doneAt),
      lte(activity.dueAt, endOfToday(now)), sql`not ${parked}`))
    .orderBy(asc(activity.dueAt)).limit(DESK_CAP);
  const seen = new Set(due.map((d) => d.companyId));
  const fresh = await db.select({ companyId: company.id, name: company.name, country: company.country, region: company.region, createdAt: company.createdAt })
    .from(company)
    .where(and(eq(company.tenantId, tenantId), sql`not ${parked}`,
      sql`not exists (select 1 from ${activity} a where a.company_id = ${company.id} and (a.kind in ('call','meeting','email') or (a.due_at is not null and a.done_at is null)))`))
    .orderBy(sql`(${company.fit}->>'score')::int desc nulls last`, sql`${LATEST_SIGNAL} desc nulls last`, asc(company.createdAt)).limit(DESK_CAP);
  const rows = [
    ...due.filter((d, i) => due.findIndex((x) => x.companyId === d.companyId) === i)
      .map((d) => ({ companyId: d.companyId, name: d.name, country: d.country, region: d.region, reason: "due" as const, dueAt: d.dueAt, personId: d.personId })),
    ...fresh.filter((f) => !seen.has(f.companyId))
      .map((f) => ({ companyId: f.companyId, name: f.name, country: f.country, region: f.region, reason: "new" as const, dueAt: null, personId: null })),
  ];
  return rows.slice(0, DESK_CAP);
}

// --- one company, whole -----------------------------------------------------------------------------

/** The company page and the desk's brief: the company, its people, its last activities, its open tasks
 *  and its deals (each with its pipeline's step and stalled flag). */
export async function companyDetail(tenantId: string, id: string, now = new Date()) {
  const c = await companyOf(tenantId, id);
  const [people, activities, deals, owner] = await Promise.all([
    db.select().from(person).where(eq(person.companyId, id)).orderBy(asc(person.createdAt)),
    db.select({
      id: activity.id, kind: activity.kind, outcome: activity.outcome, note: activity.note, payload: activity.payload,
      dueAt: activity.dueAt, doneAt: activity.doneAt, createdAt: activity.createdAt, personId: activity.personId, dealId: activity.dealId,
      userName: user.name,
    }).from(activity).leftJoin(user, eq(user.id, activity.userId))
      .where(eq(activity.companyId, id)).orderBy(desc(activity.createdAt)).limit(100),
    db.select({ id: deal.id, name: deal.name, step: deal.step, stepAt: deal.stepAt, value: deal.value, pipelineId: deal.pipelineId, steps: pipeline.steps, pipelineName: pipeline.name })
      .from(deal).innerJoin(pipeline, eq(pipeline.id, deal.pipelineId)).where(eq(deal.companyId, id)).orderBy(desc(deal.createdAt)),
    c.ownerId ? db.select({ name: user.name }).from(user).where(eq(user.id, c.ownerId)).limit(1) : Promise.resolve([]),
  ]);
  return {
    company: { ...c, ownerName: owner[0]?.name ?? null },
    intent: intentOf(c, now),
    people,
    activities,
    deals: deals.map(({ steps, ...d }) => {
      const s = steps.find((x) => x.key === d.step);
      return { ...d, value: d.value == null ? null : Number(d.value), stepDef: s ?? null, outcome: s ? outcomeOf(s) : "open", stalled: isStalled(s, d.stepAt, now) };
    }),
  };
}

/** A SAP quotation as the deal page lists it: SAP's fields, read live (Confire stores none), and — posted from a
 *  portal customer's request — where that request stands. */
export type DealQuotation = {
  docEntry: number; docNum: number | null; cardCode: string | null; cardName: string | null; docTotal: number | null;
  currency: string | null; documentStatus: string | null;
  requestId: string | null; status: string | null; stepView: ReturnType<typeof requestStepView> | null;
};
/** ponytail: a deal's quotations and the picker's are SAP's newest 50 (one read): page on if a deal ever links more. */
const QUOTE_CAP = 50;
const QUOTE_SELECT = ["DocEntry", "DocNum", "CardCode", "CardName", "DocTotal", "DocCurrency", "DocumentStatus"];
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);

/** One read of SAP's quotations in the agent's company (`filter`), each joined to the request posted as it. */
async function sapQuotations(tenantId: string, filter: string | undefined): Promise<DealQuotation[]> {
  const { b1, companyDb } = await tenantConnector(tenantId);
  const { rows } = await viaB1(() => readPages(b1, "Quotations",
    { ...(filter ? { filter } : {}), select: QUOTE_SELECT, orderby: "DocEntry desc", maxPageSize: QUOTE_CAP }, { maxPages: 1 }));
  return withRequests(tenantId, companyDb, rows.map((r) => ({
    docEntry: Number(r.DocEntry), docNum: num(r.DocNum), cardCode: str(r.CardCode), cardName: str(r.CardName), docTotal: num(r.DocTotal),
    currency: str(r.DocCurrency), documentStatus: str(r.DocumentStatus),
  })));
}

/** The requests posted as these SAP quotations (in `company`): their id and status on each row. */
async function withRequests(tenantId: string, company: string | null, rows: Omit<DealQuotation, "requestId" | "status" | "stepView">[]):
  Promise<DealQuotation[]> {
  const posted = company && rows.length ? await db.select({ id: request.id, status: request.status, docEntry: request.b1DocEntry }).from(request)
    .where(and(eq(request.tenantId, tenantId), eq(request.b1Company, company), inArray(request.b1DocEntry, rows.map((r) => r.docEntry)))) : [];
  const by = new Map(posted.map((p) => [p.docEntry!, p]));
  return rows.map((r) => {
    const p = by.get(r.docEntry);
    return { ...r, requestId: p?.id ?? null, status: p?.status ?? null, stepView: p ? requestStepView(p.status) : null };
  });
}

/** The deal page: the deal, its pipeline, its company and people, its activities, and the SAP quotations made for
 *  it, read live. `quotations`: whether the caller may read SAP's Quotations; without, none are listed. SAP down lists
 *  them by DocEntry alone: the deal page never fails on it. */
export async function dealDetail(tenantId: string, id: string, quotations: boolean, now = new Date()) {
  const [d] = await db.select().from(deal).where(and(eq(deal.id, id), eq(deal.tenantId, tenantId))).limit(1);
  if (!d) throw new ORPCError("NOT_FOUND");
  const [p, c, people, activities, linked, assignee] = await Promise.all([
    db.select().from(pipeline).where(eq(pipeline.id, d.pipelineId)).limit(1).then((r) => r[0]!),
    companyOf(tenantId, d.companyId),
    db.select({ id: person.id, name: person.name, title: person.title, email: person.email }).from(person).where(eq(person.companyId, d.companyId)).orderBy(asc(person.name)),
    db.select({
      id: activity.id, kind: activity.kind, outcome: activity.outcome, note: activity.note, payload: activity.payload,
      dueAt: activity.dueAt, doneAt: activity.doneAt, createdAt: activity.createdAt, personId: activity.personId, dealId: activity.dealId,
      userName: user.name,
    }).from(activity).leftJoin(user, eq(user.id, activity.userId))
      .where(or(eq(activity.dealId, id), and(eq(activity.companyId, d.companyId), isNull(activity.dealId))))
      .orderBy(desc(activity.createdAt)).limit(100),
    quotations ? dealQuotations(tenantId, id) : Promise.resolve([]),
    d.assigneeId ? db.select({ name: user.name }).from(user).where(eq(user.id, d.assigneeId)).limit(1) : Promise.resolve([]),
  ]);
  const s = p.steps.find((x) => x.key === d.step);
  return {
    deal: { ...d, value: d.value == null ? null : Number(d.value), assigneeName: assignee[0]?.name ?? null, stalled: isStalled(s, d.stepAt, now) },
    pipeline: p,
    company: { id: c.id, name: c.name, cardCode: c.cardCode },
    people,
    activities,
    quotations: linked,
  };
}

/** A deal's SAP quotations in the agent's company (a DocEntry means nothing in another): one read, DocEntry by
 *  DocEntry. */
async function dealQuotations(tenantId: string, dealId: string): Promise<DealQuotation[]> {
  const company = await tenantCompany(tenantId);
  if (!company) return [];
  const links = await db.select({ docEntry: dealQuotation.b1DocEntry }).from(dealQuotation)
    .where(and(eq(dealQuotation.tenantId, tenantId), eq(dealQuotation.dealId, dealId), eq(dealQuotation.b1Company, company)))
    .orderBy(desc(dealQuotation.b1DocEntry)).limit(QUOTE_CAP);
  if (!links.length) return [];
  return sapQuotations(tenantId, links.map((l) => `DocEntry eq ${l.docEntry}`).join(" or ")).catch((e) => {
    console.warn(`[crm] ${tenantId}: a deal's quotations not read:`, e instanceof Error ? e.message : e);
    return withRequests(tenantId, company, links.map((l) => ({
      docEntry: l.docEntry, docNum: null, cardCode: null, cardName: null, docTotal: null, currency: null, documentStatus: null,
    })));
  });
}

/** SAP quotations a deal could link: newest first, on no deal yet, by customer or number — for the picker. */
export async function linkableQuotations(tenantId: string, search: string): Promise<DealQuotation[]> {
  const q = escapeLiteral(search.trim());
  const filter = q ? [`contains(CardName,'${q}')`, `contains(CardCode,'${q}')`, ...(/^\d+$/.test(q) ? [`DocNum eq ${q}`] : [])].join(" or ") : undefined;
  const [rows, company] = await Promise.all([sapQuotations(tenantId, filter), tenantCompany(tenantId)]);
  const linked = new Set(company ? (await db.select({ docEntry: dealQuotation.b1DocEntry }).from(dealQuotation)
    .where(and(eq(dealQuotation.tenantId, tenantId), eq(dealQuotation.b1Company, company), inArray(dealQuotation.b1DocEntry, rows.map((r) => r.docEntry)))))
    .map((l) => l.docEntry) : []);
  return rows.filter((r) => !linked.has(r.docEntry));
}

// --- inbound demo requests --------------------------------------------------------------------------

/** A demo request from the site's form, as CRM rows in the sales workspace (§5.3): the company (found by
 *  its email domain, unless that is free mail), the person (an email permission — consent, the form as
 *  evidence) and a call task due now, in one transaction. A person already known by that address gets
 *  the permission and the task, no second row. */
export async function recordDemoRequest(tenantId: string, input: {
  name: string; email: string; company: string; domain: string | null; note: string; ref?: string;
}, now = new Date(), origin?: { addon: Addon }): Promise<{ companyId: string; personId: string }> {
  const email = input.email.trim().toLowerCase();
  // A customer asking from inside the app (license.ts requestDemo) is a customer, not a form's consent.
  const permission: Permission = origin
    ? { state: "allowed", basis: "customer", evidence: `in-app demo request ${now.toISOString()}`, at: now.toISOString(), by: "demo_form" }
    : { state: "allowed", basis: "consent", evidence: `demo form ${now.toISOString()}`, at: now.toISOString(), by: "demo_form" };
  return db.transaction(async (tx) => {
    const [known] = await tx.select({ id: person.id, companyId: person.companyId }).from(person)
      .where(and(eq(person.tenantId, tenantId), eq(person.email, email))).limit(1);
    let companyId = known?.companyId;
    if (!companyId && input.domain) {
      const [c] = await tx.select({ id: company.id }).from(company).where(and(eq(company.tenantId, tenantId), eq(company.domain, input.domain))).limit(1);
      companyId = c?.id;
    }
    if (!companyId) {
      // ponytail: a free-mail request is never merged into an existing company; a person does it by hand.
      const [c] = await tx.insert(company).values({ tenantId, name: input.company, domain: input.domain, website: input.domain ? `https://${input.domain}` : null })
        .returning({ id: company.id });
      companyId = c!.id;
    }
    let personId = known?.id;
    if (personId) {
      await tx.update(person).set({ channels: sql`${person.channels} || ${JSON.stringify({ email: permission })}::jsonb` }).where(eq(person.id, personId));
    } else {
      const [p] = await tx.insert(person).values({
        tenantId, companyId, name: input.name, email, howWeKnow: origin ? "Demo request (in app)" : "Demo request (confire.ai)",
        source: { kind: "demo_form", ...(origin ? { ref: `in-app:${origin.addon}` } : input.ref ? { ref: input.ref } : {}), at: now.toISOString() }, channels: { email: permission },
      }).returning({ id: person.id });
      personId = p!.id;
    }
    await tx.insert(activity).values({ tenantId, companyId, personId, kind: "call", note: input.note, dueAt: now });
    // Asking for a demo un-parks a company someone parked, makes a proposed or rejected one active, and
    // is intent (§5.4).
    const inbound: Signal = { kind: "inbound", at: now.toISOString().slice(0, 10), text: origin ? `Demo request: ${ADDON_NAME[origin.addon]}` : "Demo request" };
    await tx.update(company).set({
      recontactAt: null, state: "active", rejectReason: null, updatedAt: now,
      signals: sql`${company.signals} || ${JSON.stringify([inbound])}::jsonb`,
    }).where(eq(company.id, companyId));
    return { companyId, personId };
  });
}

// --- phase 2: prospecting (§5.4) ------------------------------------------------------------------------

/** The workspace's CRM settings over the defaults (prospect.ts writes them). */
export async function settingsOf(tenantId: string): Promise<CrmSettingsDoc> {
  const [row] = await db.select({ doc: crmSettings.doc }).from(crmSettings).where(eq(crmSettings.tenantId, tenantId)).limit(1);
  return { ...DEFAULT_SETTINGS, ...row?.doc };
}

/** Fit again, from the company's columns, facts and signals, against the workspace's settings. */
async function refreshFit(tenantId: string, id: string, settings?: CrmSettingsDoc): Promise<void> {
  const s = settings ?? await settingsOf(tenantId);
  const [c] = await db.select().from(company).where(and(eq(company.id, id), eq(company.tenantId, tenantId))).limit(1);
  if (c) await db.update(company).set({ fit: fitOf(c, s) }).where(eq(company.id, id));
}

/** A company a source found, before research. */
export type Candidate = {
  name: string; domain: string | null; website?: string | null; country?: string | null; region?: string | null;
  employees?: string | null; signals?: Signal[];
};

/** A run's finds, as proposed companies: deduped by domain against every company of the tenant (any
 *  state) and among themselves; one without a domain is dropped (nothing to dedupe or research by).
 *  Returns the new ones' ids. */
export async function proposeCompanies(tenantId: string, runId: string, found: Candidate[], settings: CrmSettingsDoc): Promise<string[]> {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    const domain = domainOf(f.domain) ?? domainOf(f.website);
    if (!domain || seen.has(domain) || !f.name.trim()) continue;
    seen.add(domain);
    const row = {
      tenantId, runId, state: "proposed" as const, name: f.name.trim().slice(0, 200), domain,
      website: f.website?.trim() || `https://${domain}`, country: f.country?.trim().toUpperCase().slice(0, 2) || null,
      region: f.region?.trim().slice(0, 100) || null, employees: f.employees ?? null, signals: f.signals ?? [], facts: {},
    };
    const [ins] = await db.insert(company).values({ ...row, fit: fitOf({ ...row, cnae: null }, settings) })
      .onConflictDoNothing().returning({ id: company.id });
    if (ins) ids.push(ins.id);
  }
  return ids;
}

/** Dated signals added to companies of the tenant (a BORME act), each once. */
export async function addSignals(tenantId: string, byCompany: Map<string, Signal[]>, settings: CrmSettingsDoc): Promise<void> {
  for (const [id, signals] of byCompany) {
    const [c] = await db.select({ signals: company.signals }).from(company).where(and(eq(company.id, id), eq(company.tenantId, tenantId))).limit(1);
    if (!c) continue;
    const key = (s: Signal) => `${s.kind}|${s.at}|${s.text}`;
    const have = new Set(c.signals.map(key));
    const add = signals.filter((s) => !have.has(key(s)));
    if (!add.length) continue;
    await db.update(company).set({ signals: [...c.signals, ...add], updatedAt: new Date() }).where(eq(company.id, id));
    await refreshFit(tenantId, id, settings);
  }
}

/** One company's research, written (§5.4): its web facts replaced by this run's — a fact a person typed
 *  stays, whatever the research read — the people its pages publish added (by name, once), the
 *  switchboard filled when empty, the job posts as signals, fit again. */
export async function applyResearch(tenantId: string, id: string, r: {
  facts: Record<string, Fact>; people: { name: string; title: string; url: string; quote: string }[];
  switchboard: { number: string } | null; signals: Signal[];
}, settings: CrmSettingsDoc, runId: string | null): Promise<void> {
  const c = await companyOf(tenantId, id);
  const typed = Object.fromEntries(Object.entries(c.facts).filter(([, f]) => "by" in f.source));
  const known = new Set((await db.select({ name: person.name }).from(person).where(eq(person.companyId, id))).map((p) => p.name.toLowerCase()));
  const at = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.update(company).set({
      facts: { ...r.facts, ...typed },
      ...(!c.phone && r.switchboard ? { phone: r.switchboard.number.slice(0, 40) } : {}),
      updatedAt: new Date(),
    }).where(eq(company.id, id));
    for (const p of r.people) {
      if (known.has(p.name.toLowerCase())) continue;
      known.add(p.name.toLowerCase());
      await tx.insert(person).values({
        tenantId, companyId: id, name: p.name, title: p.title || null, howWeKnow: `Published on ${p.url}`,
        source: { kind: "run", ...(runId ? { ref: runId } : {}), at, url: p.url, quote: p.quote },
      });
    }
  });
  await addSignals(tenantId, new Map([[id, r.signals]]), settings);
  await refreshFit(tenantId, id, settings);
}

/** The review queue's verdict (§5.4): accepted, the company is active and comes to the desk; rejected,
 *  it stays with its reason so no run proposes it again, and the reason teaches the next runs. */
export async function reviewCompany(tenantId: string, id: string, verdict: { accept: true } | { accept: false; reason: RejectReason; note?: string | null }): Promise<void> {
  await companyOf(tenantId, id);
  await db.update(company).set(verdict.accept
    ? { state: "active", rejectReason: null, updatedAt: new Date() }
    : { state: "rejected", rejectReason: verdict.note?.trim() ? `${verdict.reason}: ${verdict.note.trim().slice(0, 300)}` : verdict.reason, updatedAt: new Date() })
    .where(eq(company.id, id));
}

/** The last rejections with their reasons: the next runs' examples. */
export async function lastRejections(tenantId: string, n = 15) {
  const rows = await db.select({ name: company.name, domain: company.domain, reason: company.rejectReason }).from(company)
    .where(and(eq(company.tenantId, tenantId), eq(company.state, "rejected"))).orderBy(desc(company.updatedAt)).limit(n);
  return rows.map((r) => ({ ...r, reason: r.reason ?? "other" }));
}

/** A direct-phone lookup's state on the person's source; a number found is the person's direct number,
 *  not checked against the exclusion list yet. */
export async function recordLookup(tenantId: string, personId: string, lookup: PhoneLookup, phone?: string): Promise<void> {
  await personOf(tenantId, personId);
  await db.update(person).set({
    source: sql`${person.source} || ${JSON.stringify({ lookup })}::jsonb`,
    ...(phone ? { phone: phone.slice(0, 40), exclusionCheckedAt: null } : {}),
  }).where(eq(person.id, personId));
}

/** What Fill from notes and Draft follow-up read of one activity: its note, the person, the deal, the
 *  company's country (the person's language and email rule). */
export async function notesContext(tenantId: string, activityId: string) {
  const [a] = await db.select({
    note: activity.note, personId: activity.personId, companyName: company.name, country: company.country, dealName: deal.name,
  }).from(activity).innerJoin(company, eq(company.id, activity.companyId)).leftJoin(deal, eq(deal.id, activity.dealId))
    .where(and(eq(activity.id, activityId), eq(activity.tenantId, tenantId))).limit(1);
  if (!a) throw new ORPCError("NOT_FOUND");
  if (!a.note?.trim()) throw new ORPCError("BAD_REQUEST", { message: t("CRM_NO_NOTE") });
  const p = a.personId ? await personOf(tenantId, a.personId) : null;
  return {
    note: a.note, companyName: a.companyName, country: a.country, dealName: a.dealName,
    personName: p ? [p.name, p.title].filter(Boolean).join(", ") : null, person: p,
    /** France's footer: where the address came from */
    sourceWords: p ? (p.source.kind === "run" && p.source.url ? `the company's website (${p.source.url})` : p.howWeKnow ?? p.source.kind) : "",
  };
}
