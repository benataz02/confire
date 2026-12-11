import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { activity, canRead, company, db, deal, person, pipeline, user } from "@confire/db";
import { CALL_OUTCOMES, channelRule, EMPLOYEE_BANDS, REJECT_REASONS, RUN_SOURCES } from "@confire/db/crm";
import { crmAdminProcedure, crmProcedure, requireSap } from "../orpc/base.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { LATEST_SIGNAL } from "./crm.ts";
import {
  companyDetail, completeTask, createCompany, createPerson, dealDetail, deskQueue, linkableQuotations, logActivity, logCall,
  recordNotice, recordObjection, removeCompany, removePerson, setPermission, updateCompany, updatePerson,
} from "./crm.ts";
import { createDeal, linkQuotation, moveDeal, removeDeal, unlinkQuotation, updateDeal } from "./deals.ts";
import { listPipelines, pipelineOf, PipelineInputZ, removePipeline, savePipeline } from "./pipelines.ts";
import { findPhone, listRuns, researchOne, saveSettings, settingsView, startRun } from "./prospect.ts";
import { notesContext, reviewCompany } from "./crm.ts";
import { draftFollowUp, fillFromNotes } from "./research.ts";
import { assertAssistant, rateLimit, type Meter } from "../assistant/usage.ts";
import { staffOf } from "../notifications/notifications.ts";
import { tenantCompany } from "../sap/b1.ts";
import { t } from "../platform/i18n/index.ts";

// The CRM (spec 2026-11-23-sales-lifecycle-crm-design.md §5.3), staff of a workspace with the CRM add-on
// (crmProcedure, licensing spec 2026-12-03); pipelines its admins (crmAdminProcedure). The writers are crm.ts, deals.ts and
// pipelines.ts; the lists are here, compiled by list-sql like every other Postgres list. Not an assistant
// or MCP tool (tools.ts lists its procedures by name).

const Id = z.object({ id: z.uuid() });
const quotationsProcedure = crmProcedure.use(requireSap("read").adaptInput(() => "Quotations"));
/** The SAP company a DocEntry is in: the agent's. Unknown until it first answers. */
async function companyOf(tenantId: string): Promise<string> {
  const companyDb = await tenantCompany(tenantId);
  if (!companyDb) throw new ORPCError("SERVICE_UNAVAILABLE", { message: t("SAP_UNREACHABLE") });
  return companyDb;
}
const text = (max: number) => z.string().max(max).nullable().optional();
const Day = z.coerce.date();

const CompanyFields = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  cardCode: text(50),
  domain: text(253),
  website: text(500),
  phone: text(40),
  country: z.string().regex(/^[A-Za-z]{2}$/).nullable().optional().or(z.literal("")),
  region: text(100),
  cnae: text(10),
  employees: z.enum(EMPLOYEE_BANDS).nullable().optional().or(z.literal("")),
  ownerId: z.string().max(100).nullable().optional(),
  recontactAt: Day.nullable().optional(),
  exclusionChecked: z.boolean().optional(),
  facts: z.array(z.object({ key: z.string().max(80), value: z.string().max(2000) })).max(100).optional(),
});
const PersonFields = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  title: text(200),
  email: z.email().max(254).nullable().optional().or(z.literal("")),
  phone: text(40),
  linkedinUrl: z.url().max(500).nullable().optional().or(z.literal("")),
  howWeKnow: text(1000),
  exclusionChecked: z.boolean().optional(),
});

const yesNo = (cond: ReturnType<typeof sql>) => sql<string>`case when ${cond} then 'yes' else 'no' end`;

// --- companies -----------------------------------------------------------------------------------------

const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d; };
const nextTask = sql<Date | null>`(select min(a.due_at) from ${activity} a where a.company_id = ${company.id} and a.due_at is not null and a.done_at is null)`;
const lastActivity = sql<Date | null>`(select max(a.created_at) from ${activity} a where a.company_id = ${company.id} and a.kind in ('call','meeting','email','note'))`;
const FIT = sql<number | null>`(${company.fit}->>'score')::int`;
const companyFields = (userId: string): SqlFields => ({
  name: { col: company.name, kind: "string" },
  domain: { col: company.domain, kind: "string" },
  cardCode: { col: company.cardCode, kind: "string" },
  phone: { col: company.phone, kind: "string" },
  country: { col: company.country, kind: "enum" },
  region: { col: company.region, kind: "string" },
  employees: { col: company.employees, kind: "enum" },
  owner: { col: user.name, kind: "string" },
  mine: { col: yesNo(sql`${company.ownerId} = ${userId}`), kind: "enum" },
  parked: { col: yesNo(sql`${company.recontactAt} is not null and ${company.recontactAt} > now()`), kind: "enum" },
  due: { col: yesNo(sql`${nextTask} <= ${endOfToday()}`), kind: "enum" },
  nextTask: { col: nextTask, kind: "date" },
  lastActivity: { col: lastActivity, kind: "date" },
  recontactAt: { col: company.recontactAt, kind: "date" },
  createdAt: { col: company.createdAt, kind: "date" },
  state: { col: company.state, kind: "enum" },
  fit: { col: FIT, kind: "number" },
  intentAt: { col: LATEST_SIGNAL, kind: "string" },
  rejectReason: { col: company.rejectReason, kind: "string" },
});

// --- people --------------------------------------------------------------------------------------------

const peopleFields: SqlFields = {
  name: { col: person.name, kind: "string" },
  title: { col: person.title, kind: "string" },
  companyName: { col: company.name, kind: "string" },
  email: { col: person.email, kind: "string" },
  phone: { col: person.phone, kind: "string" },
  source: { col: sql<string>`${person.source}->>'kind'`, kind: "enum" },
  objected: { col: yesNo(sql`${person.objectedAt} is not null`), kind: "enum" },
  noticed: { col: yesNo(sql`${person.noticeSentAt} is not null`), kind: "enum" },
  createdAt: { col: person.createdAt, kind: "date" },
};

// --- deals ---------------------------------------------------------------------------------------------

/** The deal's step as its pipeline defines it — the SQL mirror of @confire/db/crm's outcomeOf/isStalled,
 *  so the Stalled view filters in SQL. */
const stepDef = (field: string) => sql`(select s->>${field} from jsonb_array_elements(${pipeline.steps}) s where s->>'key' = ${deal.step} limit 1)`;
const dealOutcome = sql<string>`coalesce(${stepDef("outcome")}, 'open')`;
const stalled = yesNo(sql`${dealOutcome} = 'open' and ${stepDef("stallDays")} is not null
  and ${deal.stepAt} + (${stepDef("stallDays")})::int * interval '1 day' < now()`);
const inStep = sql<number>`floor(extract(epoch from now() - ${deal.stepAt}) / 86400)::int`;
const DEAL_VALUE = sql<number | null>`${deal.value}::float8`;
const dealFields = (userId: string): SqlFields => ({
  name: { col: deal.name, kind: "string" },
  companyName: { col: company.name, kind: "string" },
  pipelineId: { col: sql<string>`${deal.pipelineId}::text`, kind: "enum" },
  pipelineName: { col: pipeline.name, kind: "string" },
  step: { col: deal.step, kind: "enum" },
  outcome: { col: dealOutcome, kind: "enum" },
  stalled: { col: stalled, kind: "enum" },
  inStep: { col: inStep, kind: "number" },
  value: { col: DEAL_VALUE, kind: "number" },
  assignee: { col: user.name, kind: "string" },
  mine: { col: yesNo(sql`${deal.assigneeId} = ${userId}`), kind: "enum" },
  updatedAt: { col: deal.updatedAt, kind: "date" },
  createdAt: { col: deal.createdAt, kind: "date" },
});

export const crmRouter = {
  /** The workspace's staff: whom a company or a deal may be assigned to. */
  staff: crmProcedure.handler(({ context }) => staffOf(context.tenantId)),

  /** Today's calls, ranked (§5.3). */
  desk: crmProcedure.handler(({ context }) => deskQueue(context.tenantId)),

  /** One call logged from the desk; its outcome sets the next step. */
  logCall: crmProcedure.input(z.object({
    companyId: z.uuid(),
    personId: z.uuid().nullable().optional(),
    outcome: z.enum(CALL_OUTCOMES),
    note: z.string().max(4000).nullable().optional(),
    at: Day.nullable().optional(),
    emailRequested: z.boolean().optional(),
    noticeGiven: z.boolean().optional(),
  })).handler(({ input, context }) => logCall(context.tenantId, context.userId, input)),

  companies: {
    rows: crmProcedure.input(ListPageZ).handler(async ({ input, context }) => {
      const { where, orderBy } = compileQuery(companyFields(context.userId), input.query);
      const raw = await db.select({
        id: company.id, name: company.name, domain: company.domain, cardCode: company.cardCode, phone: company.phone,
        country: company.country, region: company.region, employees: company.employees, owner: user.name,
        recontactAt: company.recontactAt, nextTask, lastActivity, createdAt: company.createdAt,
        state: company.state, fit: FIT, intentAt: LATEST_SIGNAL, rejectReason: company.rejectReason, _total: TOTAL,
      }).from(company).leftJoin(user, eq(user.id, company.ownerId))
        .where(and(eq(company.tenantId, context.tenantId), where))
        .orderBy(...orderBy, sql`${company.createdAt} desc`, company.id)
        .limit(input.top).offset(input.skip ?? 0);
      return listPage(raw, input.top, input.skip);
    }),
    get: crmProcedure.input(Id).handler(({ input, context }) => companyDetail(context.tenantId, input.id)),
    create: crmProcedure.input(CompanyFields.extend({ name: z.string().trim().min(1).max(200) }))
      .handler(({ input, context }) => createCompany(context.tenantId, context.userId, normalize(input))),
    update: crmProcedure.input(CompanyFields.extend(Id.shape))
      .handler(async ({ input: { id, ...patch }, context }) => { await updateCompany(context.tenantId, context.userId, id, normalize(patch)); return { ok: true }; }),
    remove: crmProcedure.input(Id).handler(async ({ input, context }) => { await removeCompany(context.tenantId, input.id); return { ok: true }; }),
    /** The review queue (§5.4): accept, or reject with a reason. */
    review: crmProcedure.input(z.discriminatedUnion("accept", [
      Id.extend({ accept: z.literal(true) }),
      Id.extend({ accept: z.literal(false), reason: z.enum(REJECT_REASONS), note: z.string().max(300).nullable().optional() }),
    ])).handler(async ({ input: { id, ...verdict }, context }) => { await reviewCompany(context.tenantId, id, verdict); return { ok: true }; }),
    /** Research again (one metered call, awaited: the page shows the new facts). */
    research: crmProcedure.input(Id).handler(async ({ input, context }) => {
      rateLimit(context.userId);
      await researchOne(context.tenantId, context.userId, input.id);
      return { ok: true };
    }),
  },

  /** Phase 2 (§5.4): list-building runs, started by hand. */
  runs: {
    list: crmProcedure.handler(({ context }) => listRuns(context.tenantId)),
    start: crmProcedure.input(z.object({
      brief: z.string().trim().min(3).max(1000),
      filters: z.object({
        sources: z.array(z.enum(RUN_SOURCES)).max(2),
        country: z.string().regex(/^[A-Z]{2}$/),
        provinces: z.array(z.string().trim().min(2).max(60)).max(10),
        minEmployees: z.number().int().positive().max(1e6).optional(),
        maxEmployees: z.number().int().positive().max(1e6).optional(),
        max: z.number().int().min(1).max(50),
        research: z.boolean().optional(),
      }),
    })).handler(({ input, context }) => startRun(context.tenantId, context.userId, input)),
  },

  /** The ICP rules, rubric, provider keys and budget: every member reads them (fit's reasons), admins save. */
  settings: {
    get: crmProcedure.handler(({ context }) => settingsView(context.tenantId)),
    save: crmAdminProcedure.input(z.object({
      icp: z.object({
        countries: z.array(z.string().max(2)).max(30), regions: z.array(z.string().max(100)).max(50),
        employees: z.array(z.enum(EMPLOYEE_BANDS)).max(5), cnae: z.array(z.string().max(10)).max(50),
      }),
      rubric: z.array(z.object({ key: z.string().max(40), question: z.string().max(400), kind: z.enum(["yes_no", "text"]).optional() })).max(15),
      budgetUsd: z.number().min(0).max(10_000),
      keys: z.object({ theirstack: z.string().max(500).nullable().optional(), fullenrich: z.string().max(500).nullable().optional() }).optional(),
    })).handler(async ({ input, context }) => { await saveSettings(context.tenantId, input); return { ok: true }; }),
  },

  people: {
    rows: crmProcedure.input(ListPageZ).handler(async ({ input, context }) => {
      const { where, orderBy } = compileQuery(peopleFields, input.query);
      const raw = await db.select({
        id: person.id, companyId: person.companyId, name: person.name, title: person.title, companyName: company.name,
        email: person.email, phone: person.phone, source: sql<string>`${person.source}->>'kind'`,
        objected: peopleFields.objected!.col as ReturnType<typeof yesNo>, noticed: peopleFields.noticed!.col as ReturnType<typeof yesNo>,
        createdAt: person.createdAt, _total: TOTAL,
      }).from(person).innerJoin(company, eq(company.id, person.companyId))
        .where(and(eq(person.tenantId, context.tenantId), where))
        .orderBy(...orderBy, sql`${person.createdAt} desc`, person.id)
        .limit(input.top).offset(input.skip ?? 0);
      return listPage(raw, input.top, input.skip);
    }),
    create: crmProcedure.input(PersonFields.extend({ companyId: z.uuid(), name: z.string().trim().min(1).max(200) }))
      .handler(({ input: { companyId, ...p }, context }) => createPerson(context.tenantId, companyId, normalize(p))),
    update: crmProcedure.input(PersonFields.extend(Id.shape))
      .handler(async ({ input: { id, ...p }, context }) => { await updatePerson(context.tenantId, id, normalize(p)); return { ok: true }; }),
    remove: crmProcedure.input(Id).handler(async ({ input, context }) => { await removePerson(context.tenantId, input.id); return { ok: true }; }),
    permission: crmProcedure.input(z.object({
      id: z.uuid(), channel: z.enum(["email", "phone", "whatsapp"]),
      state: z.enum(["allowed", "objected"]), basis: z.enum(["consent", "customer", "legitimate_interest"]),
      evidence: z.string().trim().min(1).max(1000),
    })).handler(async ({ input: { id, channel, ...p }, context }) => {
      await setPermission(context.tenantId, context.userId, id, channel, p);
      return { ok: true };
    }),
    object: crmProcedure.input(Id).handler(async ({ input, context }) => { await recordObjection(context.tenantId, input.id); return { ok: true }; }),
    notice: crmProcedure.input(Id).handler(async ({ input, context }) => { await recordNotice(context.tenantId, input.id); return { ok: true }; }),
    /** Find direct phone (§5.4): only on request, from the workspace's own provider key. */
    findPhone: crmProcedure.input(Id).handler(async ({ input, context }) => { await findPhone(context.tenantId, input.id); return { ok: true }; }),
  },

  activities: {
    create: crmProcedure.input(z.object({
      companyId: z.uuid(), personId: z.uuid().nullable().optional(), dealId: z.uuid().nullable().optional(),
      kind: z.enum(["call", "meeting", "email", "note", "task"]), note: z.string().max(4000).nullable().optional(), dueAt: Day.nullable().optional(),
    })).handler(({ input, context }) => logActivity(context.tenantId, context.userId, input)),
    complete: crmProcedure.input(Id.extend({ done: z.boolean().default(true) }))
      .handler(async ({ input, context }) => { await completeTask(context.tenantId, input.id, input.done); return { ok: true }; }),
    /** Fill from notes (§5.4): proposals only — the page shows before → after and applies what the user
     *  accepts through the procedures above. */
    fillFromNotes: crmProcedure.input(Id).handler(async ({ input, context }) => {
      const n = await notesReady(context, input.id);
      return fillFromNotes({ note: n.note, today: new Date(), person: n.personName, deal: n.dealName }, notesMeter(context));
    }),
    /** Draft follow-up (§5.4): the email in the person's language, for the user's own mail client. */
    draftFollowUp: crmProcedure.input(Id).handler(async ({ input, context }) => {
      const n = await notesReady(context, input.id);
      const rule = channelRule(n.country, "email", n.person);
      return draftFollowUp({
        note: n.note, language: languageOf(n.country), person: n.personName ?? "", company: n.companyName,
        footer: rule.footer ? n.sourceWords : null,
      }, notesMeter(context));
    }),
  },

  deals: {
    rows: crmProcedure.input(ListPageZ).handler(async ({ input, context }) => {
      const { where, orderBy } = compileQuery(dealFields(context.userId), input.query);
      const raw = await db.select({
        id: deal.id, name: deal.name, companyId: deal.companyId, companyName: company.name, pipelineId: deal.pipelineId,
        pipelineName: pipeline.name, step: deal.step, outcome: dealOutcome, stalled, inStep, value: DEAL_VALUE,
        assignee: user.name, updatedAt: deal.updatedAt, createdAt: deal.createdAt, _total: TOTAL,
      }).from(deal)
        .innerJoin(company, eq(company.id, deal.companyId))
        .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
        .leftJoin(user, eq(user.id, deal.assigneeId))
        .where(and(eq(deal.tenantId, context.tenantId), where))
        .orderBy(...orderBy, sql`${deal.updatedAt} desc`, deal.id)
        .limit(input.top).offset(input.skip ?? 0);
      return listPage(raw, input.top, input.skip);
    }),
    get: crmProcedure.input(Id).handler(async ({ input, context }) =>
      dealDetail(context.tenantId, input.id, canRead(await context.sapAccess(), "Quotations"))),
    create: crmProcedure.input(z.object({
      name: z.string().trim().min(1).max(200), companyId: z.uuid(), personId: z.uuid().nullable().optional(),
      pipelineId: z.uuid().nullable().optional(), value: z.number().nonnegative().max(1e12).nullable().optional(),
    })).handler(({ input, context }) => createDeal(context.tenantId, context.userId, input)),
    update: crmProcedure.input(Id.extend({
      name: z.string().trim().min(1).max(200).optional(), personId: z.uuid().nullable().optional(),
      assigneeId: z.string().max(100).nullable().optional(), value: z.number().nonnegative().max(1e12).nullable().optional(),
      qualification: z.object({ problem: z.string().max(1000), decider: z.string().max(1000), timeline: z.string().max(1000) }).partial().optional(),
    })).handler(async ({ input: { id, ...patch }, context }) => { await updateDeal(context.tenantId, id, patch); return { ok: true }; }),
    move: crmProcedure.input(Id.extend({ to: z.string().min(1).max(40) }))
      .handler(({ input, context }) => moveDeal(context.tenantId, context.userId, input.id, input.to)),
    remove: crmProcedure.input(Id).handler(async ({ input, context }) => { await removeDeal(context.tenantId, input.id); return { ok: true }; }),
    // A deal's quotations are SAP's, by DocEntry in the agent's company: the caller's Read on Quotations is the fence
    // (sap-access.ts).
    link: quotationsProcedure.input(Id.extend({ docEntry: z.number().int().positive() }))
      .handler(async ({ input, context }) => {
        await linkQuotation(context.tenantId, input.id, await companyOf(context.tenantId), input.docEntry);
        return { ok: true };
      }),
    unlink: quotationsProcedure.input(Id.extend({ docEntry: z.number().int().positive() }))
      .handler(async ({ input, context }) => {
        await unlinkQuotation(context.tenantId, input.id, await companyOf(context.tenantId), input.docEntry);
        return { ok: true };
      }),
    linkable: quotationsProcedure.input(z.object({ search: z.string().max(200).default("") }))
      .handler(({ input, context }) => linkableQuotations(context.tenantId, input.search)),
  },

  pipelines: {
    /** Every member reads them: the deals' board and lists draw their steps. */
    list: crmProcedure.handler(({ context }) => listPipelines(context.tenantId)),
    get: crmProcedure.input(Id).handler(({ input, context }) => pipelineOf(db, context.tenantId, input.id)),
    save: crmAdminProcedure.input(PipelineInputZ).handler(({ input, context }) => savePipeline(context.tenantId, input)),
    remove: crmAdminProcedure.input(Id).handler(async ({ input, context }) => { await removePipeline(context.tenantId, input.id); return { ok: true }; }),
  },
};

/** "" from a cleared field is "no value". */
function normalize<T extends Record<string, unknown>>(input: T): { [K in keyof T]: Exclude<T[K], ""> } {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v === "" ? null : v])) as never;
}

/** ponytail: the person's language by the company's country; a language on the person when a caller
 *  writes to someone abroad in their own. */
const languageOf = (country: string | null) =>
  ({ ES: "Spanish", DE: "German", FR: "French", IT: "Italian", PT: "Portuguese" } as Record<string, string>)[country?.toUpperCase() ?? ""] ?? "English";

const notesMeter = (c: { tenantId: string; userId: string }): Meter =>
  ({ tenantId: c.tenantId, userId: c.userId, threadId: null, configId: null, kind: "notes", tools: ["crm_notes"] });

async function notesReady(c: { tenantId: string; userId: string }, id: string) {
  rateLimit(c.userId);
  const n = await notesContext(c.tenantId, id);
  await assertAssistant(c.tenantId);
  return n;
}
