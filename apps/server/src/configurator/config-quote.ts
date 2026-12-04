import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { db, configuration, kindOf, LIFECYCLES, type ConfigCandidate, type ConfigSelection } from "@confire/db";
import {
  computeOutputs,
  ITEM_COL,
  DslError,
  itemsTableOf,
  missingInputs,
  pairMoney,
  propagate,
  type ModelDef,
  type Outputs,
  type ResolvedLookups,
  type TableRows,
  type Val,
} from "@confire/config-engine";
import { B1Error, escapeLiteral, rowsOf, type B1Transport } from "@confire/b1";
import { ENTITY_PROFILES } from "../entities/entity-profiles.ts";
import { canonicalJson } from "../platform/canon.ts";
import { quotationIn, tenantConnector, tenantCurrency, viaB1 } from "../sap/b1.ts";
import { lineOwners } from "../lifecycle/doc-chain.ts";
import { blocksCalculation, liveEngine } from "./config-project.ts";
import { assertWritable, enterFixed, inputsOf, staffVisible } from "../lifecycle/lifecycle.ts";
import { staffEditable } from "../lifecycle/lifecycle-sql.ts";
import { afterPost, type MailAnswer } from "../documents/document-mail.ts";
import { t } from "../platform/i18n/index.ts";

export type ConfigurationRow = typeof configuration.$inferSelect;

/** UDF on OQUT carrying configDocumentCommandId, so a retried createQuote finds the quotation it
 *  already posted instead of posting a second one. Must exist in the customer's B1: Confire makes
 *  it once the agent answers (agent-pairing.ts ensureUdfs). */
export const DEDUP_UDF = "U_CF_Key";

/** UDF on QUT1 naming the configuration a quotation line came from (its id), so one quotation can carry
 *  several configurations and SAP progress is followed per line (doc-chain.ts' lineChain). Made with
 *  DEDUP_UDF by ensureUdfs. */
export const CONFIG_UDF = "U_CF_Config";

/** The picks a quote posts: the stored ones, else — a lone candidate leaves nothing to choose — that
 *  candidate at every batch quantity. */
export function effectiveSelection(p: { selection: ConfigSelection[] | null; candidates: ConfigCandidate[] }): ConfigSelection[] {
  if (p.selection?.length) return p.selection;
  if (p.candidates.length !== 1) return [];
  return p.candidates[0]!.perBatch.map((b) => ({ candidateIdx: 0, batchQty: b.batchQty }));
}

/** Deterministic create command id / SAP dedup UDF value for the configurations' current selections.
 *  Keyed on what is being quoted, not a version counter: the same picks retried yield the same id
 *  (a retry must never create a second SAP document), a changed selection yields a new one.
 *
 *  It hashes each pick's *assignment*, not its `candidateIdx`. Indices are only meaningful against
 *  the candidate list that produced them, and a recalculate replaces that list — so hashing the
 *  index would let "candidate 0" of a fresh calculation collide with a quotation posted for a
 *  different configuration whose response never arrived. */
export function configDocumentCommandId(input: {
  tenantId: string;
  /** every configuration the quotation carries; their order does not matter */
  projects: {
    configId: string;
    candidates: ConfigCandidate[];
    selection: ConfigSelection[];
    /** row data: it decides how many lines the quotation has and what is on them, so editing the
     *  item matrix has to yield a new id — otherwise the SAP pre-check finds the old quotation and
     *  createQuote reports `reused: true` for a document that no longer matches. */
    tables: TableRows;
  }[];
  /** The quotation this one modifies or replaces (a reopened project, §7.3). Absent for a first
   *  quote, which keeps every key written before re-quotes existed. It is what stops the create
   *  path's pre-check from finding the closed quotation and reporting it as the new one. */
  replaces?: number;
}): string {
  // Sorted so a pure reorder of the same picks, or of the configurations, keeps the same id.
  const projects = [...input.projects].sort((a, b) => a.configId.localeCompare(b.configId)).map((p) => ({
    configId: p.configId,
    sel: [...p.selection]
      .sort((a, b) => a.candidateIdx - b.candidateIdx || a.batchQty - b.batchQty)
      .map((s) => ({ assignment: p.candidates[s.candidateIdx]?.assignment ?? null, batchQty: s.batchQty })),
    tables: p.tables,
  }));
  const raw = `${input.tenantId}|${canonicalJson({ projects, replaces: input.replaces })}`;
  return createHash("sha256").update(raw).digest("hex");
}

/** Header fields the quote page may set on a configurator quotation. Read off the Quotations
 *  profile so the page's write allowlist and the entity page's cannot drift; deliberately NOT the
 *  profile's `editableCollections` or its `U_` escape hatch — DocumentLines come from the item
 *  matrix and U_CF_Key is the dedup key, both the server's alone. */
export const QUOTE_HEADER = new Set(ENTITY_PROFILES.Quotations!.editable);

/**
 * The quotation's DocumentLines and the engineered totals behind them, from the persisted project
 * and the model's live lookups. The server recomputes every price; the browser's figures are never
 * trusted.
 *
 * One selected (candidate, batch) pair is one line per items row that ships — merge production
 * yields several different items from one run, so the cost is joint and can only be *split*, never
 * computed per item. A pair with no such row is refused, not posted as one generic line. Each pair is priced by the engine's pairMoney, the same unit
 * the process page's Cost elements pane is drawn from, so the two cannot disagree.
 *
 * Several pairs are one offer at several quantities (or designs), not a sum: the first pair's lines
 * are regular and every later pair's are B1 alternative lines (`LineType: dlt_Alternative`), which
 * B1 leaves out of DocTotal. Pairs go in (candidate, batch) order — the commandId's — so the
 * smallest batch of the first pick is the regular one whatever order the picks were made in.
 * `value`/`cost` are the regular pair's alone, which keeps the stored `quotedValue` and the posted
 * DocTotal agreeing by construction.
 */
export function buildQuoteLines(
  project: ConfigurationRow, model: ModelDef, lookups: ResolvedLookups, sapItems: SapItems = new Map(),
): { lines: Record<string, unknown>[]; value: number; cost: number } {
  const items = itemsTableOf(model);
  const lines: Record<string, unknown>[] = [];
  let value = 0;
  let cost = 0;
  let first = true;

  const pairs = [...effectiveSelection(project)].sort((a, b) => a.candidateIdx - b.candidateIdx || a.batchQty - b.batchQty);
  for (const s of pairs) {
    const cand = project.candidates[s.candidateIdx];
    if (!cand) continue;
    let pm;
    try {
      pm = pairMoney(model, lookups, cand.assignment, s.batchQty, project.tables);
    } catch (e) {
      if (e instanceof DslError || e instanceof RangeError) {
        throw new ORPCError("BAD_REQUEST", { message: e.message });
      }
      throw e;
    }
    // dlt_Regular is B1's default, so the regular pair sends no LineType and a one-pair quote is unchanged.
    const alt = first ? {} : { LineType: "dlt_Alternative" };
    if (first) { cost = pm.cost; value = pm.value; first = false; }

    const desc =
      Object.entries(cand.assignment)
        .slice(0, 3)
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ") || "Configuration";

    // No generic one-line fallback: the items rows are the quotation's lines (check.ts makes the table
    // mandatory), so a pair where no row ships anything has nothing to post.
    if (!pm.lines.length)
      throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NO_ITEMS", items?.title || items?.key || "", s.batchQty) });
    for (const l of pm.lines) {
      // A row's code that is a SAP item is the line's item. Any other code is a part with no item
      // yet: the configurator's generic item is the B1 item and the code rides along in its mapped
      // UDF, so no article master has to be created per configuration.
      const item = sapItems.get(itemKey(l.row[ITEM_COL]));
      const line: Record<string, unknown> = {
        ItemCode: item ?? model.pricing.quoteItemCode,
        ItemDescription: desc,
        Quantity: l.quantity,
        // the salesperson's price wins over the split: the grid showed it, so the document carries it
        UnitPrice: l.unitPrice,
        [CONFIG_UDF]: project.id,
        ...alt,
      };
      for (const [col, field] of Object.entries(items?.map ?? {})) {
        if (item && col === ITEM_COL) continue;
        const v: Val | undefined = l.row[col];
        if (v !== undefined && v !== null) line[field] = v;
      }
      lines.push(line);
    }
  }
  return { lines, value, cost };
}

/** The items grid's codes that are SAP items, by `itemKey`, each as SAP spells it. */
export type SapItems = ReadonlyMap<string, string>;
const itemKey = (v: Val | undefined) => (typeof v === "string" ? v.trim().toUpperCase() : "");

/** Which of the grid's codes are SAP items: one `Items` read per distinct code, at quote time, since
 *  a code may be typed (or read off a drawing) for a part that has no item yet, and the masterdata
 *  cache is one filtered page of SAP, not its item master. Keyed case-blind, as SQL Server's
 *  collation matches, and answered in SAP's own spelling.
 *  ponytail: one call per code — a grid is a handful of parts; one `or` filter if they grow. */
async function sapItemsOf(b1: B1Transport, project: ConfigurationRow, model: ModelDef): Promise<SapItems> {
  const items = itemsTableOf(model);
  const codes = new Set((items ? project.tables[items.key] ?? [] : []).map((r) => r[ITEM_COL]).filter((v): v is string => !!itemKey(v)).map((v) => v.trim()));
  const found = await Promise.all([...codes].map(async (code) => {
    const res = await b1.readEntitySet("Items", { filter: `ItemCode eq '${escapeLiteral(code)}'`, select: ["ItemCode"], top: 1 });
    const hit = rowsOf(res.data)[0] as { ItemCode?: unknown } | undefined;
    return typeof hit?.ItemCode === "string" ? [[itemKey(code), hit.ItemCode] as const] : [];
  }));
  return new Map(found.flat());
}

/** Canonical Quotations draft: the lines above, plus the customer header.
 *
 *  `currency` is the tenant's B1 local currency (b1.ts' tenantCurrency), passed in rather than read
 *  here so this module stays free of db access. It is only a *default*: DocCurrency is in
 *  ENTITY_PROFILES.Quotations.editable and therefore in QUOTE_HEADER, and createQuote spreads the
 *  page's header patch over this seed — so a salesperson quoting a foreign-currency customer can
 *  still pick their currency in the quote page's value help. */
export function buildQuoteSeed(
  project: ConfigurationRow, model: ModelDef, lookups: ResolvedLookups, currency?: string | null, sapItems?: SapItems,
): Record<string, unknown> {
  if (!project.customer) {
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NEEDS_CUSTOMER") });
  }
  // The same check that hides the page's Create quote — the browser is not trusted to have done it.
  // A broken rule keeps the last prices on screen; it does not make them quotable.
  const prop = propagate(model, lookups, project.entries, project.tables);
  if (prop.conflicts.length)
    throw new ORPCError("BAD_REQUEST", { message: prop.conflicts.map((c) => c.message).join("; ") });
  // A required option parameter left open is the picked candidate's to fill (its assignment).
  const gaps = blocksCalculation(missingInputs(model, lookups, prop, project.tables), prop);
  if (gaps.length)
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_INCOMPLETE", gaps.map((g) => g.message).join("; ")) });
  const selection = effectiveSelection(project);
  if (!selection.length) {
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NEEDS_SELECTION") });
  }
  for (const s of selection) {
    if (!project.candidates[s.candidateIdx])
      throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NO_CANDIDATE", s.candidateIdx) });
  }

  const seed: Record<string, unknown> = {
    CardCode: project.customer.cardCode,
    CardName: project.customer.cardName,
    DocumentLines: buildQuoteLines(project, model, lookups, sapItems).lines,
  };
  if (currency) seed.DocCurrency = currency;
  return seed;
}

/** Engineered value and cost of the selected candidates. Same builder as the lines, so the stored
 *  margin matches the quotation that was sent to the cent. */
function quotedTotals(
  project: ConfigurationRow, model: ModelDef, lookups: ResolvedLookups,
): { value: number; cost: number } {
  const { value, cost } = buildQuoteLines(project, model, lookups);
  return { value, cost };
}

/** Selection pairs must exist in the calculation and must not duplicate. */
export function validateSelectionPairs(
  candidates: ConfigCandidate[],
  selection: ConfigSelection[],
): void {
  const seen = new Set<string>();
  for (const s of selection) {
    const cand = candidates[s.candidateIdx];
    if (!cand || !cand.perBatch.some((b) => b.batchQty === s.batchQty)) {
      throw new ORPCError("BAD_REQUEST", {
        message: t("SELECTION_MISMATCH"),
      });
    }
    const key = `${s.candidateIdx}:${s.batchQty}`;
    if (seen.has(key)) {
      throw new ORPCError("BAD_REQUEST", { message: t("SELECTION_DUPLICATE") });
    }
    seen.add(key);
  }
}

export function applySelection(
  model: ModelDef, lookups: ResolvedLookups,
  candidates: ConfigCandidate[], selection: ConfigSelection[], tableRows?: TableRows,
): { candidateIdx: number; batchQty: number; outputs: Outputs }[] {
  return selection.map((s) => {
    const cand = candidates[s.candidateIdx];
    if (!cand) throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NO_CANDIDATE", s.candidateIdx) });
    try {
      const outputs = computeOutputs(model, lookups, cand.assignment, s.batchQty, tableRows);
      return { candidateIdx: s.candidateIdx, batchQty: s.batchQty, outputs };
    } catch (e) {
      if (e instanceof DslError || e instanceof RangeError) throw new ORPCError("BAD_REQUEST", { message: e.message });
      throw e;
    }
  });
}

// ---- Quotation write-back -------------------------------------------------------------------
// Numbers are recomputed from the persisted selection on both the draft and the post, so the
// browser can influence *which* selection is quoted (via commandId) and nothing else.

/** The configurations as staff may quote them, in the order asked: a client's draft does not exist for them. */
async function loadQuotable(tenantId: string, configIds: string[]): Promise<ConfigurationRow[]> {
  const ids = [...new Set(configIds)];
  const rows = await db.select().from(configuration)
    .where(and(inArray(configuration.id, ids), eq(configuration.tenantId, tenantId), staffVisible));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const p = byId.get(id);
    if (!p) throw new ORPCError("NOT_FOUND");
    if (!p.candidates.length)
      throw new ORPCError("BAD_REQUEST", { message: named(p, ids.length, t("QUOTE_NEEDS_CALCULATION")) });
    return p;
  });
}

/** A refusal about one of several configurations names it; about the only one, it needs not. */
const named = (p: ConfigurationRow, n: number, message: string) => (n > 1 ? `${p.name}: ${message}` : message);

/** Where a configuration's step sits against `quoted` in its lifecycle: at it or past it, the quotation
 *  is posted and posting it again is a no-op. */
function quotedOrLater(p: ConfigurationRow): boolean {
  const steps = LIFECYCLES[kindOf(p.portalCardCode !== null)];
  return steps.findIndex((s) => s.key === p.step) >= steps.findIndex((s) => s.key === "quoted");
}

/** What the configurations' quotation already is. `done`: every one is quoted with it here (a retry
 *  that got its answer, nothing to post). `partial`: some are — a merged post whose moves did not all
 *  land; the rest join it once its key proves it is this very post (`assertPartial`).
 *  Several configurations are only ever one customer's own configurations without a quotation: a
 *  reopened configuration re-quotes from its own page, rewriting only its own lines. */
function groupOf(projects: ConfigurationRow[], companyDb: string | null) {
  const quotedHere = (p: ConfigurationRow) => quotedOrLater(p) && quotationIn(p, companyDb);
  const quoted = projects.filter(quotedHere);
  if (projects.length > 1) {
    const first = projects[0]!;
    for (const p of projects) {
      if (p.portalCardCode !== null) throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_MERGE_NO_REQUESTS", p.name) });
      if (p.customer?.cardCode !== first.customer?.cardCode)
        throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_MERGE_ONE_CUSTOMER", p.name) });
      const fresh = staffEditable(p) && !quotationIn(p, companyDb);
      if (!fresh && !quotedHere(p)) throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_MERGE_DRAFT_ONLY", p.name) });
    }
    const entries = new Set(quoted.map((p) => p.b1DocEntry));
    if (entries.size > 1) throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_MERGE_DRAFT_ONLY", quoted[1]!.name) });
  }
  const partial = quoted[0]?.b1DocEntry ?? null;
  return { partial, quoted, done: partial !== null && quoted.length === projects.length };
}

/** A merged post's quotation, found again: its key must be this group's, else the configurations
 *  quoted with it were quoted on their own (or with others) and are not this quotation's to join. */
async function assertPartial(b1: B1Transport, group: ReturnType<typeof groupOf>, commandId: string) {
  if (group.partial === null || group.done) return;
  const q = (await b1.readEntity("Quotations", group.partial, { select: [DEDUP_UDF] })).data as Record<string, unknown>;
  if (q[DEDUP_UDF] !== commandId)
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_MERGE_DRAFT_ONLY", group.quoted.map((p) => p.name).join(", ")) });
}

/** The configurations' commandId. `replaces`: the quotation a lone configuration modifies or
 *  replaces — its own, in the company this quote goes to (quotationIn); elsewhere a quote is a first
 *  one. */
const commandIdOf = (tenantId: string, projects: ConfigurationRow[], replaces?: number) => configDocumentCommandId({
  tenantId, replaces,
  projects: projects.map((p) => ({ configId: p.id, candidates: p.candidates, selection: effectiveSelection(p), tables: p.tables })),
});

/** Each configuration's seed (its checks named when there are several), merged: the first one's
 *  header, every configuration's lines in the order asked; and each one's engineered totals. */
async function seedOf(tenantId: string, b1: B1Transport, projects: ConfigurationRow[]) {
  const currency = await tenantCurrency(tenantId);
  const parts = await Promise.all(projects.map(async (p) => {
    const { model, lookups } = await liveEngine(tenantId, p);
    try {
      const seed = buildQuoteSeed(p, model.definition, lookups, currency, await viaB1(() => sapItemsOf(b1, p, model.definition)));
      return { seed, totals: quotedTotals(p, model.definition, lookups) };
    } catch (e) {
      if (e instanceof ORPCError && projects.length > 1) throw new ORPCError(e.code, { message: named(p, projects.length, e.message) });
      throw e;
    }
  }));
  const seed: Record<string, unknown> = { ...parts[0]!.seed, DocumentLines: parts.flatMap((x) => x.seed.DocumentLines as Record<string, unknown>[]) };
  return {
    seed,
    totals: parts.map((x) => x.totals),
  };
}

export async function quoteDraft(tenantId: string, configIds: string[]) {
  const projects = await loadQuotable(tenantId, configIds);
  const { b1, companyDb } = await tenantConnector(tenantId);
  const group = groupOf(projects, companyDb);
  const one = projects.length === 1 ? projects[0]! : null;
  const here = !!one && quotationIn(one, companyDb);
  const replaces = !group.done && here ? one!.b1DocEntry! : null;
  const commandId = commandIdOf(tenantId, projects, here ? one!.b1DocEntry! : undefined);
  const docNum = await viaB1(async () => {
    await assertPartial(b1, group, commandId);
    // The title names the quotation being updated by the number users know it by. Cosmetic:
    // a failed read falls back to the DocEntry rather than blocking the page.
    return replaces === null ? null : b1.readEntity("Quotations", replaces, { select: ["DocNum"] })
      .then((r) => Number((r.data as Record<string, unknown>).DocNum) || null, () => null);
  });
  const { seed, totals } = await seedOf(tenantId, b1, projects);
  return {
    commandId,
    data: seed,
    totals: { value: totals.reduce((a, x) => a + x.value, 0), cost: totals.reduce((a, x) => a + x.cost, 0) },
    quoted: group.done ? { docEntry: group.partial!, quotedAt: group.quoted[0]!.quotedAt } : null,
    // A reopened project re-quotes its quotation (§7.3): the page says so before the user posts.
    replaces: replaces === null ? null : { docEntry: replaces, docNum },
    portal: projects.some((p) => p.portalCardCode !== null),
    projects: projects.map((p) => ({ id: p.id, name: p.name })), // the page's breadcrumb, its title
  };
}

/** The current quotation as the re-quote needs it. Read whole: one document, and $select on the
 *  DocumentLines collection is not something to bet a write on. `owner`: the configuration
 *  re-quoting — its lines are the ones replaced, the others (siblings quoted with it) kept. */
async function readQuotation(b1: B1Transport, docEntry: number, owner: string) {
  const res = await b1.readEntity("Quotations", docEntry);
  const row = res.data as Record<string, unknown>;
  if (!(DEDUP_UDF in row))
    throw new ORPCError("BAD_REQUEST", {
      message: t("QUOTE_REQUOTE_NO_UDF", DEDUP_UDF),
    });
  const lines = (row.DocumentLines as Record<string, unknown>[] | undefined) ?? [];
  const own = (l: Record<string, unknown>) => lineOwners(l[CONFIG_UDF], [owner]).length > 0;
  return {
    row, etag: res.etag,
    key: row[DEDUP_UDF] as string | null,
    others: lines.filter((l) => !own(l)),
    // ponytail: unverified (spec §16) — a quotation whose lines were partly copied to an order may
    // still say bost_Open, so a closed line of this configuration counts as closed too. Check both
    // against a live B1.
    open: row.DocumentStatus === "bost_Open" && lines.filter(own).every((l) => l.LineStatus !== "bost_Close"),
  };
}

export async function createQuote(
  tenantId: string,
  userId: string,
  input: { configIds: string[]; commandId: string; header?: Record<string, unknown>; notify?: boolean },
) {
  // Refuse rather than silently write less than the page asked for — the same contract
  // entities.create honours. Checked before anything reaches SAP.
  const rejected = Object.keys(input.header ?? {}).filter((k) => !QUOTE_HEADER.has(k));
  if (rejected.length)
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_NOT_SETTABLE", rejected.join(", ")) });

  const projects = await loadQuotable(tenantId, input.configIds);
  // One connector for the whole write: `here` is decided against the company its calls carry, so a
  // switch landing mid-way turns into the agent's 409, never a PATCH of another company's DocEntry.
  const conn = await tenantConnector(tenantId);
  const { b1 } = conn;
  const group = groupOf(projects, conn.companyDb);
  // Already posted: the rows ARE the idempotency record for a retry that got its response.
  // It sends nothing either: whichever call quoted it sent it then (document-mail spec §5.3).
  if (group.done)
    return { docEntry: group.partial!, docNum: null, reused: true, row: null, etag: null, mode: "created" as const, mail: null as MailAnswer };
  const one = projects.length === 1 ? projects[0]! : null;
  const here = !!one && quotationIn(one, conn.companyDb);
  const todo = projects.filter((p) => !group.quoted.includes(p));
  const actor = { userId, side: "internal" as const };
  for (const p of todo) await assertWritable(tenantId, p.id, actor);
  // The customer of a portal project is the company (spec §10) — the page cannot quote someone else.
  if (one && one.portalCardCode !== null && input.header?.CardCode !== undefined && input.header.CardCode !== one.customer?.cardCode)
    throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_REQUEST_OWN_BP") });

  const commandId = commandIdOf(tenantId, projects, here ? one!.b1DocEntry! : undefined);
  await viaB1(() => assertPartial(b1, group, commandId));
  if (commandId !== input.commandId)
    throw new ORPCError("CONFLICT", { message: t("QUOTE_STATE_CHANGED"), data: { reason: "STATE_CHANGED" } });

  const { seed, totals } = await seedOf(tenantId, b1, projects);

  const posted = await viaB1(async () => {
    const current = here ? await readQuotation(b1, one!.b1DocEntry!, one!.id) : null;

    if (current?.open) {
      // Re-quote an open quotation in place. The same check-then-create, applied to an update: a
      // retry after a lost response finds its own key already written.
      const done = { docEntry: one!.b1DocEntry!, docNum: Number(current.row.DocNum ?? 0) || null, reused: true, row: null, etag: null, mode: "updated" as const };
      if (current.key === commandId) return done;
      // CardCode/CardName stay out: the business partner of a quotation does not change on a
      // re-quote, and asking B1 to "change" it to itself is not a request worth risking.
      const { CardCode: _c, CardName: _n, ...body } = { ...seed, ...(input.header ?? {}) };
      // Only this configuration's lines are replaced: the lines of others quoted with it are sent
      // back by their LineNum alone, which keeps them as they are.
      const lines = [...current.others.map((l) => ({ LineNum: l.LineNum })), ...(seed.DocumentLines as Record<string, unknown>[])];
      try {
        // ponytail: unverified (spec §16) — that B1S-ReplaceCollectionsOnPatch deletes the lines
        // it was not sent and keeps a `{ LineNum }`-only line unchanged, and that U_CF_Key can be
        // rewritten in the same PATCH.
        await b1.updateEntity("Quotations", one!.b1DocEntry!, { ...body, DocumentLines: lines, [DEDUP_UDF]: commandId },
          { etag: current.etag, replaceCollections: true });
      } catch (e) {
        // 412: the ETag moved. If it moved because our own PATCH landed and the answer was lost,
        // the key says so; anyone else's edit is a real conflict.
        if (!(e instanceof B1Error && e.status === 412)) throw e;
        if ((await readQuotation(b1, one!.b1DocEntry!, one!.id)).key !== commandId) throw e;
      }
      return { ...done, reused: false };
    }

    // Create: a first quote, or a new quotation replacing one B1 has closed. Check-then-create
    // against the dedup UDF covers the window the DB cannot: we POSTed, B1 created the quotation,
    // and our response never arrived. The closed predecessor is excluded by DocEntry as well as by
    // the key (`replaces` is in it): a modify may have written this very key onto it.
    const filter = `${DEDUP_UDF} eq '${commandId}'${here ? ` and DocEntry ne ${one!.b1DocEntry}` : ""}`;
    const existing = await b1.readEntitySet("Quotations", { filter, select: ["DocEntry", "DocNum"], top: 1 }).catch((e) => {
      // Only a 400 means "no such property"; an unreachable agent or a rejected session is a
      // different problem and must keep its own status rather than becoming setup advice.
      if (e instanceof B1Error && e.status === 400)
        throw new ORPCError("BAD_REQUEST", {
          message: t("QUOTE_CHECK_NO_UDF", DEDUP_UDF, e.message),
        });
      throw e;
    });
    const prior = rowsOf(existing.data)[0];

    // createEntity answers with the document itself (Prefer: return-representation), not a
    // collection — so this is `.data`, not `rowsOf(.data)[0]`.
    // ponytail: unverified (spec §16) — that B1 accepts a Sales Quotation for a lead (cLid).
    const created = prior ? null : await b1.createEntity("Quotations", {
      ...seed,
      // The page's patch lands over the seed — CardCode, currency and the dates are correctable
      // there — but QUOTE_HEADER keeps DocumentLines and the dedup key out of it, so the lines
      // still come from the item matrix and the key is still ours.
      ...(input.header ?? {}),
      [DEDUP_UDF]: commandId,
    }, { prefer: "representation" });
    const doc = (prior ?? created?.data ?? {}) as Record<string, unknown>;
    const docEntry = Number(doc.DocEntry);
    if (!Number.isFinite(docEntry))
      throw new ORPCError("BAD_GATEWAY", { message: t("QUOTE_NO_DOCENTRY") });
    return {
      docEntry,
      docNum: doc.DocNum === undefined ? null : Number(doc.DocNum),
      reused: !!prior,
      // The representation is the same document entities.one would read back, ETag and all, so
      // the browser seeds that query from here and opens the quotation without a second Service
      // Layer round trip. Null on the dedup path — that read selected two fields, not a document.
      row: created ? doc : null,
      etag: created?.etag ?? null,
      mode: "created" as const,
    };
  });

  // Each configuration enters `quoted` with its own figures; one already quoted with this quotation (a
  // half-finished merged post) keeps the move it had. enterFixed freezes the inputs under its lock.
  const now = new Date();
  for (const p of todo) {
    const total = totals[projects.indexOf(p)]!;
    await enterFixed(tenantId, p.id, "quoted", {
      docEntry: posted.docEntry, docNum: posted.docNum, value: total.value, mode: posted.mode, inputs: inputsOf(p),
      company: conn.companyDb,
    }, userId, {
      b1DocEntry: posted.docEntry, b1Company: conn.companyDb, quotedAt: now, selection: effectiveSelection(p),
      quotedValue: total.value.toFixed(4), quotedCost: total.cost.toFixed(4),
    });
  }
  // This call made the move, so it sends — its two `reused` paths included: they are reached only
  // when an earlier call failed before its move, so nothing was sent then. A
  // re-quote in place sends the revised quotation. Only created has the document in hand.
  // A client's request never goes from the tenant's mailbox: the client hears by Confire's own mail
  // (the `quoted` event's notification) and answers in the portal. The workspace's Outlook is for an
  // internal configuration, whose conversation with the customer happens outside Confire.
  const mail = input.notify && projects.every((p) => p.portalCardCode === null) ? await afterPost({
    tenantId, userId, b1, companyDb: conn.companyDb, entity: "Quotations",
    doc: posted.row ?? { DocEntry: posted.docEntry }, // the update and dedup paths: afterPost reads it
    projects: async () => projects.map((p) => p.id),
  }) : null;
  return { ...posted, mail };
}
