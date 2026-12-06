import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { configuration, ConfigCandidate, ConfigSelection } from "@confire/db";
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
import { escapeLiteral, rowsOf, type B1Transport } from "@confire/b1";
import { ENTITY_PROFILES } from "../entities/entity-profiles.ts";
import { canonicalJson } from "../platform/canon.ts";
import { blocksCalculation } from "./config-project.ts";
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

/** A block's part of a Quotations payload: its lines, after the checks that make it quotable. The header —
 *  customer included — is the quotation's draft (quotations/drafts.ts); `currency` only a default. */
export function buildQuoteSeed(
  project: ConfigurationRow, model: ModelDef, lookups: ResolvedLookups, currency?: string | null, sapItems?: SapItems,
): Record<string, unknown> {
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
    DocumentLines: buildQuoteLines(project, model, lookups, sapItems).lines,
  };
  if (currency) seed.DocCurrency = currency;
  return seed;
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
