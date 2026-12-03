import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  db, configModel, configuration, configurationEvent, user, journeyOf, lifecycleOf, movesFor, stepInfo,
  type ConfigState, type Configuration, type Lifecycle, type PortalPrice,
} from "@confire/db";
import { formState, referencedTables } from "@confire/config-engine";
import { portalBuyerProcedure as buyerProcedure, portalMemberProcedure as memberProcedure, requirePortalConfigurator } from "./base.ts";

// Every project and model door needs the supplier's Configurator license (licensing spec §5.2).
const portalMemberProcedure = memberProcedure.use(requirePortalConfigurator);
const portalBuyerProcedure = buyerProcedure.use(requirePortalConfigurator);
import { quotationIn, tenantConnector, viaB1 } from "../../sap/b1.ts";
import { compileQuery, listPage, ListPageZ, TOTAL, type SqlFields } from "../../platform/list-sql.ts";
import { keepsCandidates, liveProject, loadModel, QueryPageZ, queryTablePage } from "../../configurator/config-project.ts";
import { PatchZ, defaultQuantities, patchColumns, patchProblems, touchesEngine } from "../../configurator/config-patch.ts";
import { assertWritable, beasOf, createConfiguration, move, stateOf, stepIs, type Actor } from "../../lifecycle/lifecycle.ts";
import { stepViewOf } from "../../lifecycle/lifecycle-sql.ts";
import {
  declaresWhere, toPortalForm, toPortalLookups, toPortalModelDef, toPortalPage, toPortalPrices, toPortalRows,
} from "../projection.ts";
import { t } from "../../platform/i18n/index.ts";
import { nextSql } from "../journey.ts";
import { projectProgress } from "../../configurator/config-timeline.ts";

// The client's projects (spec §7, §9, §11) — the portal's word for its requests: one project = one
// configuration on the request lifecycle, fenced on the seat's company in every read and write. The engine runs here: the page gets the §7.1 projection and the
// §7.2 figures, and nothing else — no model, no lookups, no candidates.

type Seat = { tenantId: string; cardCode: string; cardName: string; user: { id: string } };
const actorOf = (c: Seat): Actor => ({ userId: c.user.id, side: "external", cardCode: c.cardCode });
/** The seat's company's projects: a company is (tenant, CardCode), never the CardCode alone. */
const seatFence = (c: Seat) => and(eq(configuration.tenantId, c.tenantId), eq(configuration.portalCardCode, c.cardCode));

/** The list's columns. `mine` is per caller (the "Created by me" view), so the fields are too. */
const projectFields = (userId: string): SqlFields => ({
  name: { col: configuration.name, kind: "string" },
  modelName: { col: configModel.name, kind: "string" },
  step: { col: configuration.step, kind: "enum" },
  createdBy: { col: user.name, kind: "string" },
  mine: { col: sql<string>`case when ${configuration.createdBy} = ${userId} then 'yes' else 'no' end`, kind: "enum" },
  // The home's journey (portal/journey.ts): its tiles open this list on their `next` values.
  next: { col: nextSql(), kind: "enum" },
  updatedAt: { col: configuration.updatedAt, kind: "date" },
});

async function ownProject(c: Seat, id: string): Promise<Configuration> {
  const [p] = await db.select().from(configuration)
    .where(and(eq(configuration.id, id), seatFence(c)))
    .limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  return p;
}

/** What the Prices section shows (§7.2) — the first matching row wins. `declined`: the client's own last
 *  move was its decline of the quotation, and it is back with the supplier. */
async function pricesOf(p: Configuration, indicative: boolean, editable: boolean, state: ConfigState, lc: Lifecycle): Promise<
  | { kind: "quotation"; declined: boolean }
  | { kind: "request" }
  | { kind: "live"; rows: PortalPrice[] }
  | { kind: "submitted"; rows: PortalPrice[]; at: Date }
> {
  if (p.b1DocEntry !== null) {
    // The client's own move out of `quoted` back before it — an accept goes forward and is no decline.
    const q = lc.steps.findIndex((s) => s.key === "quoted");
    const back = (stepInfo(lc, p.step)?.index ?? Infinity) < q;
    return { kind: "quotation", declined: state.entered?.by === "client" && state.entered.from === "quoted" && back };
  }
  if (!indicative) return { kind: "request" };
  if (editable) return { kind: "live", rows: toPortalPrices(p.candidates, p.batches) };
  // Frozen at the client's hand-over, on the append-only event row: the configuration itself stays live.
  const [e] = await db.select({ at: configurationEvent.at, payload: configurationEvent.payload }).from(configurationEvent)
    .where(and(eq(configurationEvent.configurationId, p.id), eq(configurationEvent.kind, "moved"),
      sql`${configurationEvent.payload}->>'by' = 'client'`, sql`${configurationEvent.payload} ? 'inputs'`))
    .orderBy(desc(configurationEvent.at)).limit(1);
  return { kind: "submitted", rows: (e?.payload as { prices?: PortalPrice[] } | null)?.prices ?? [], at: e?.at ?? p.updatedAt };
}

/** The one payload `get`, `calculate` and the lifecycle actions return (§7.1). The read brings a
 *  stale calculation up to date first while the client may write the project (liveProject), so a
 *  complete draft is calculated without the page having to ask. */
async function payload(c: Seat, id: string) {
  const live = await liveProject(c.tenantId, and(eq(configuration.id, id), seatFence(c))!, "external");
  const { row: p, model, lookups, prop, lifecycle, writable: editable } = live;
  const def = model.definition;
  const indicative = model.portalPricing === "indicative";
  const form = toPortalForm(formState(def, lookups, prop, p.tables), indicative);
  const [assignee] = p.assigneeId ? await db.select({ name: user.name }).from(user).where(eq(user.id, p.assigneeId)).limit(1) : [];
  const state = await stateOf(db, p);
  const journey = journeyOf(lifecycle, state);
  return {
    project: {
      id: p.id, name: p.name, step: p.step, stepAt: p.stepAt, modelId: p.modelId,
      entries: p.entries, batches: p.batches, tables: toPortalRows(def, p.tables),
      calculatedAt: p.calculatedAt, createdAt: p.createdAt, updatedAt: p.updatedAt, assigneeName: assignee?.name ?? null,
    },
    model: { id: model.id, name: model.name, portalPricing: model.portalPricing, definition: toPortalModelDef(def) },
    // The lifecycle's active steps, the client's moves and rights: the pure rules, so the page offers only
    // what the server takes.
    lifecycle,
    stepView: stepViewOf({ step: p.step, portal: true }),
    journey,
    moves: movesFor(lifecycle, state, "client"),
    canEdit: editable,
    form,
    lookups: toPortalLookups(def, form, lookups),
    // The submit gate, in form order — the same rule the internal Create quote follows.
    missing: live.missing,
    prices: await pricesOf(p, indicative, editable, state, lifecycle),
    calcError: live.calculation.state === "failed" ? live.calculation.message ?? null : null,
  };
}

/** A client's move (rule 3): submit — forward out of its own step —, withdraw (the undo), accept or decline
 *  the quotation. Handing the request over is gated (§7): a name, a batch, a calculation, nothing missing;
 *  the move freezes the inputs (lifecycle.ts), and on an indicative model the figures the client saw. */
async function moveAs(c: Seat, id: string, to: string, note?: string) {
  const pl = await payload(c, id);
  const m = pl.moves.find((x) => x.to === to);
  const handOver = m?.kind === "forward" && pl.canEdit;
  if (!handOver) {
    await move(c.tenantId, id, to, actorOf(c), { note });
    return payload(c, id);
  }
  const gaps = [
    ...pl.missing.map((x) => x.message),
    ...(pl.form.conflicts.length ? [t("SUBMIT_NO_CONFLICTS")] : []),
  ];
  if (gaps.length) throw new ORPCError("BAD_REQUEST", { message: t("SUBMIT_GAPS", gaps.join("; ")) });
  const calculatedAt = pl.project.calculatedAt;
  if (!calculatedAt) throw new ORPCError("BAD_REQUEST", { message: t("SUBMIT_CALCULATING") });
  const indicative = pl.model.portalPricing === "indicative";
  await move(c.tenantId, id, to, actorOf(c), {
    note, expectCalculatedAt: calculatedAt,
    payload: (row) => (indicative ? { prices: toPortalPrices(row.candidates, row.batches) } : {}),
  });
  return payload(c, id);
}

const IdZ = z.object({ id: z.uuid() });

export const projectsRouter = {
  rows: portalMemberProcedure.input(ListPageZ).handler(async ({ input, context }) => {
    const { where, orderBy } = compileQuery(projectFields(context.user.id), input.query);
    const raw = await db
      .select({
        id: configuration.id, name: configuration.name, modelName: configModel.name,
        step: configuration.step, stepAt: configuration.stepAt, createdBy: user.name, updatedAt: configuration.updatedAt, _total: TOTAL,
      })
      .from(configuration)
      .innerJoin(configModel, eq(configModel.id, configuration.modelId))
      .leftJoin(user, eq(user.id, configuration.createdBy))
      .where(and(seatFence(context), where))
      .orderBy(...orderBy, sql`${configuration.updatedAt} desc`, configuration.id)
      .limit(input.top)
      .offset(input.skip ?? 0);
    const page = listPage(raw, input.top, input.skip);
    return { ...page, rows: page.rows.map((r) => ({ ...r, stepView: stepViewOf({ step: r.step, portal: true }) })) };
  }),

  get: portalMemberProcedure.input(IdZ).handler(({ input, context }) => payload(context, input.id)),

  /** How far SAP has taken this project (the home's walk, for one): the page refetches `get` when it moved. */
  progress: portalMemberProcedure.input(IdZ).handler(({ input, context }) =>
    projectProgress(context.tenantId, input.id, actorOf(context))),

  /** From the catalog: a published model, named. The customer is the company (spec §7). */
  create: portalBuyerProcedure
    .input(z.object({ modelId: z.uuid(), name: z.string().trim().min(1).max(200) }))
    .handler(async ({ input, context }) => {
      const model = await loadModel(context.tenantId, input.modelId);
      if (!model.portal) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
      // The request lifecycle's first step — the client's private draft.
      return createConfiguration(context.tenantId, actorOf(context), {
        modelId: model.id, name: input.name, batches: model.definition.batchDefaults,
        customer: { cardCode: context.cardCode, cardName: context.cardName },
      });
    }),

  /** The name only: the model was picked at create, and the customer is the company. */
  update: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(200) }))
    .handler(async ({ input, context }) => {
      const w = await assertWritable(context.tenantId, input.id, actorOf(context));
      const written = await db.update(configuration).set({ name: input.name, updatedAt: new Date() })
        .where(and(eq(configuration.id, input.id), seatFence(context), stepIs(w.step)))
        .returning({ id: configuration.id });
      if (!written.length) throw new ORPCError("CONFLICT", { message: t("PROJECT_MOVED_RELOAD") });
      return payload(context, input.id);
    }),

  /** The private draft only — once handed over, the project is the supplier's record too. */
  remove: portalBuyerProcedure.input(IdZ).handler(async ({ input, context }) => {
    const gone = await db.delete(configuration)
      .where(and(
        eq(configuration.id, input.id), seatFence(context), eq(configuration.clientPrivate, true),
        // never from under a SAP quotation (lifecycle.ts keeps such a request off the private draft too)
        isNull(configuration.b1DocEntry),
      ))
      .returning({ id: configuration.id });
    if (!gone.length) throw new ORPCError("CONFLICT", { message: t("PROJECT_DELETE_DRAFT_ONLY") });
    return { ok: true };
  }),

  /** One edit is one call (§7.1): write what changed, emptying the candidates in the same
   *  statement, and answer the payload — which calculates once the inputs are complete. A
   *  calculation that fails keeps the edit and comes back as `calcError`. A broken rule keeps the
   *  last calculation: the prices stay, and the rule is the message. */
  calculate: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), ...PatchZ }))
    .handler(async ({ input, context }) => {
      const w = await assertWritable(context.tenantId, input.id, actorOf(context));
      const { id, ...patch } = input;
      if (touchesEngine(patch)) {
        const stored = await ownProject(context, id);
        const def = (await loadModel(context.tenantId, stored.modelId)).definition;
        const problems = patchProblems(def, patch, "external");
        if (problems.length) throw new ORPCError("BAD_REQUEST", { message: t("PATCH_NOT_EDITABLE", problems.join("; ")) });
        defaultQuantities(def, patch);
        const keep = await keepsCandidates(context.tenantId, stored, patch);
        const written = await db.update(configuration)
          .set({
            ...patchColumns(patch),
            ...(keep ? {} : { candidates: [], selection: null, calculatedAt: null }),
            updatedAt: new Date(),
          })
          .where(and(eq(configuration.id, id), seatFence(context), stepIs(w.step)))
          .returning({ id: configuration.id });
        if (!written.length) throw new ORPCError("CONFLICT", { message: t("PROJECT_MOVED_RELOAD") });
      }
      return payload(context, id);
    }),

  /** Value help (§7.1): a table the model names, of a model the client may use — published, or the
   *  model of one of its own projects (unpublishing never breaks a project). Hidden columns out. */
  queryPage: portalMemberProcedure.input(QueryPageZ).handler(async ({ input, context }) => {
    const model = await loadModel(context.tenantId, input.modelId);
    const own = model.portal || (await db.select({ id: configuration.id }).from(configuration)
      .where(and(eq(configuration.modelId, model.id), seatFence(context))).limit(1)).length > 0;
    if (!own || !referencedTables(model.definition).has(input.table)) throw new ORPCError("NOT_FOUND");
    // Only a filter the model declares: a free one on a column the portal hides would answer, row
    // count by row count, what that column holds.
    if (input.where && !declaresWhere(model.definition, input.table, input.where)) throw new ORPCError("NOT_FOUND");
    return toPortalPage(model.definition, input.table, await queryTablePage(context.tenantId, input));
  }),

  /** The client's moves (rule 3; `get` answers which): submit or resubmit, withdraw, accept or decline the
   *  quotation (D20 — nothing is written to SAP: an accept is final and staff create the order; a decline
   *  hands the project back to the supplier, §7.3). */
  move: portalBuyerProcedure
    .input(z.object({ id: z.uuid(), to: z.string().min(1), note: z.string().trim().max(2000).optional() }))
    .handler(({ input, context }) => moveAs(context, input.id, input.to, input.note)),

  /** The steps a request can be on, for the list's Step filter (stepOptions): the request lifecycle's
   *  active ones (the Beas steps only with Beas). */
  steps: portalMemberProcedure.handler(async ({ context }) =>
    lifecycleOf(true, { beas: await beasOf(db, context.tenantId) }).steps.map(({ key }) => ({ key }))),

  /** The current quotation's lines and total, live (§7.2) — only after its CardCode is the company's.
   *  Separate from `get` so the page never waits on SAP to draw the configuration. */
  quotation: portalMemberProcedure.input(IdZ).handler(async ({ input, context }) => {
    const p = await ownProject(context, input.id);
    if (p.b1DocEntry === null) return null;
    const { b1, companyDb } = await tenantConnector(context.tenantId);
    if (!quotationIn(p, companyDb)) return null;
    const doc = (await viaB1(() => b1.readEntity("Quotations", p.b1DocEntry!))).data as Record<string, unknown>;
    if (doc.CardCode !== context.cardCode) throw new ORPCError("NOT_FOUND");
    const lines = (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? [];
    return {
      docNum: Number(doc.DocNum ?? 0), docDate: String(doc.DocDate ?? ""), validUntil: String(doc.DocDueDate ?? ""),
      currency: String(doc.DocCurrency ?? ""), docTotal: Number(doc.DocTotal ?? 0), vatSum: Number(doc.VatSum ?? 0),
      lines: lines.map((l) => ({
        description: String(l.ItemDescription ?? ""), quantity: Number(l.Quantity ?? 0),
        unitPrice: Number(l.UnitPrice ?? l.Price ?? 0), lineTotal: Number(l.LineTotal ?? 0),
      })),
    };
  }),
};

/** The catalog (D21): every published model, for every company on the tenant. */
export const modelsRouter = {
  list: portalMemberProcedure.handler(({ context }) =>
    db.select({
      id: configModel.id, name: configModel.name, portalPricing: configModel.portalPricing,
      description: sql<string | null>`${configModel.definition}->>'description'`,
    })
      .from(configModel)
      .where(and(eq(configModel.tenantId, context.tenantId), eq(configModel.portal, true)))
      .orderBy(configModel.name)),
};
