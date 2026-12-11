import type { SQL } from "drizzle-orm";
import {
  costBreakdown, domainOf, formState, syncTables,
  type ModelDef, type Notice, type Propagation, type Val,
} from "@confire/config-engine";
import type { ConfigCandidate } from "@confire/db";
import { pickOf } from "@confire/db/draft-lines";
import { batchesOf, blocksCalculation, linesOf, liveProject, type EditBuffer, type LiveProject } from "./config-project.ts";
import { pricedOf } from "./config-quote.ts";
import { priceListOf, type PriceState } from "./price-list.ts";
import type { RowCache } from "./lookups.ts";
import { t } from "../platform/i18n/index.ts";

// What the staff configurator page — and an MCP client — is shown of a configuration: everything
// the screen draws, worked out here, plain JSON, without the engine's raw output (no candidate's
// BOM or routing, no prices). The browser formats it and sorts it, and computes nothing from it.

/** The open parameters the candidates assign, in model order: the columns that tell them apart. */
function openKeys(model: ModelDef, entries: Record<string, Val>, candidates: ConfigCandidate[]): string[] {
  const assigned = new Set<string>();
  for (const c of candidates) for (const k of Object.keys(c.assignment)) if (!(k in entries)) assigned.add(k);
  return model.parameters.map((p) => p.key).filter((k) => assigned.has(k));
}

const labelOf = (model: ModelDef, key: string) => model.parameters.find((p) => p.key === key)?.label || key;

/** The parameter whose live options multiply out most — what to fix when the enumeration caps. */
function widestOf(prop: Propagation): { key: string; size: number } | undefined {
  let widest: { key: string; size: number } | undefined;
  for (const k of prop.open) {
    const size = (prop.domains[k] ?? []).filter((o) => !o.eliminatedBy).length;
    if (!widest || size > widest.size) widest = { key: k, size };
  }
  return widest;
}

/** What the message popover says that the server knows, beyond `missing` and the conflicts. */
/** The model's price list, as the masterdata's freshness is told: a failed read is worth knowing,
 *  a list never read is why every BOM line is unpriced. Merely stale says nothing (24 h refresh). */
export function priceListNotices(list: number | undefined, prices: PriceState | null): Notice[] {
  if (!list) return [];
  const name = t("PRICE_LIST_NAME", list);
  if (prices?.error)
    return [{ code: "sync_failed", params: [name, prices.error, String(prices.rows)], message: t("NOTICE_SYNC_FAILED", name, prices.error) }];
  if (!prices?.fetchedAt) return [{ code: "sync_never", params: [name], message: t("NOTICE_SYNC_NEVER", name) }];
  return [];
}

function issuesOf(live: Pick<LiveProject, "row" | "model" | "md" | "prices" | "lookups" | "prop">, capped: boolean): Notice[] {
  const { row, md, lookups, prop } = live;
  const model = live.model.definition;
  const out: Notice[] = [];
  // An entry the field does not offer: options move with other fields and the cache, and an API
  // client can send any value — the page never offers one, so nothing else would say it.
  for (const p of model.parameters) {
    const v = row.entries[p.key];
    if (p.domain?.kind !== "options" || v === undefined || v === null || !prop.visible[p.key]) continue;
    const dom = domainOf(model, lookups, p.key);
    if (!dom.length) continue; // an empty table says so itself (sync_never)
    const off = (Array.isArray(v) ? v : [v]).filter((x) => !dom.some((o) => o.value === x));
    for (const x of off)
      out.push({ key: p.key, code: "not_an_option", params: [labelOf(model, p.key), String(x)], message: t("NOTICE_NOT_AN_OPTION", String(x), labelOf(model, p.key)) });
  }
  // Freshness travels with the data: a never-synced table is why its lists are empty, a failed sync
  // is worth knowing; merely stale says nothing, that is what a sync frequency is for.
  const named = syncTables(model);
  for (const r of md) {
    if (r.kind !== "query" || !named.has(r.name)) continue;
    if (r.syncError)
      out.push({ code: "sync_failed", params: [r.name, r.syncError, String(r.rowCount ?? 0)], message: t("NOTICE_SYNC_FAILED", r.name, r.syncError) });
    else if (!r.syncedAt)
      out.push({ code: "sync_never", params: [r.name], message: t("NOTICE_SYNC_NEVER", r.name) });
  }
  out.push(...priceListNotices(priceListOf(model), live.prices));
  if (capped) {
    const w = widestOf(prop);
    out.push({
      code: "capped", params: [String(row.candidates.length), ...(w ? [labelOf(model, w.key), String(w.size)] : [])],
      message: w ? t("NOTICE_CAPPED_WIDEST", row.candidates.length, labelOf(model, w.key), w.size) : t("NOTICE_CAPPED", row.candidates.length),
    });
  }
  // Read off the stored candidates, so the warning is exactly as current as the prices it is about.
  const list = model.pricing.priceList;
  const unpriced = new Set(row.candidates.flatMap((c) => c.perBatch.flatMap((b) => b.outputs.bom.filter((l) => l.unpriced).map((l) => l.itemCode))));
  for (const code of unpriced)
    out.push({
      code: "unpriced", params: [code, ...(list ? [String(list)] : [])],
      message: list ? t("NOTICE_UNPRICED_LIST", code, list) : t("NOTICE_UNPRICED", code),
    });
  // The routing's twin: a linked operation the cache lacks costed its Beas figures at 0.
  for (const id of uncataloguedOperations(row.candidates))
    out.push({ code: "uncatalogued", params: [id], message: t("NOTICE_UNCATALOGUED", id) });
  return out;
}

/** The operations the stored candidates costed without their catalog figures, each once. A code a
 *  formula evaluated to nothing is named as `""`: its line still costed 0, and that is never silent. */
export function uncataloguedOperations(candidates: ConfigCandidate[]): string[] {
  return [...new Set(candidates.flatMap((c) => c.perBatch.flatMap((b) =>
    b.outputs.ops.flatMap((o) => (o.uncatalogued ? [o.operationId || '""'] : [])))))];
}

/** The view, from a live project. Pure: everything it reads is already loaded. */
function composeView(live: Pick<LiveProject, "row" | "model" | "md" | "prices" | "lookups" | "prop" | "missing" | "calculation">) {
  const { row, lookups, prop } = live;
  const model = live.model.definition;
  const stored = row.candidates;
  const batches = batchesOf(row);
  const lines = linesOf(row.tables);
  const priced = pricedOf(row, live.calculation.state === "current");
  const pick = pickOf(priced);

  const keys = openKeys(model, row.entries, stored);
  // Lowest unit price per batch quantity -> candidate index, first wins on ties.
  const best = new Map<number, { idx: number; price: number }>();
  stored.forEach((c, idx) => {
    for (const b of c.perBatch) {
      const cur = best.get(b.batchQty);
      if (!cur || b.outputs.unitPrice < cur.price) best.set(b.batchQty, { idx, price: b.outputs.unitPrice });
    }
  });
  const capped = stored.length >= 200;

  return {
    project: {
      // the SAP quotation it was posted on (a pointer), else none
      id: row.id, docEntry: row.b1DocEntry, requestId: row.requestId, name: row.name, modelId: row.modelId,
      entries: row.entries, batches: row.batches, tables: row.tables, sources: row.sources, selection: row.selection,
      calculatedAt: row.calculatedAt, updatedAt: row.updatedAt,
    },
    /** The quantities priced: the regular one the lines set, then the extras (`project.batches`). */
    batches,
    /** The configuration's lines, as it is calculated on them; one line: the extras are quantities, several:
     *  multipliers. */
    lineCount: lines.length,
    lines,
    /** What the create form hands to `priceLines` to price its configured lines. Empty candidates while the
     *  calculation is not current. */
    priced,
    form: formState(model, lookups, prop, row.tables),
    missing: live.missing,
    /** What `missing` still holds once a candidate is picked: the quote waits on these alone. */
    blocking: blocksCalculation(live.missing, prop),
    calculation: live.calculation,
    candidates: {
      keys,
      rows: stored.map((c, i) => ({
        assignment: Object.fromEntries(keys.map((k) => [k, c.assignment[k] ?? null])),
        // Per unit, what the price is made of: material + operations + other = unitCost, and the
        // rest of unitPrice is margin.
        perBatch: c.perBatch.map((b) => ({
          batchQty: b.batchQty, unitPrice: b.outputs.unitPrice, unitCost: b.outputs.unitCost, total: b.outputs.batchTotal,
          material: b.outputs.materialPerUnit, operations: b.outputs.laborPerUnit, other: b.outputs.otherPerUnit,
          lowest: best.get(b.batchQty)?.idx === i,
        })),
      })),
      capped,
      ...(capped ? { widest: widestOf(prop) } : {}),
    },
    costs: costBreakdown(stored, pick, batches, lines),
    // The margin the candidates are priced at: the configuration's own, else the model's.
    margin: model.pricing.margin,
    // The picked design (or the only one) and what it totals at the regular quantity, before a price typed on a
    // line moves it.
    selection: {
      pick,
      total: pick === null ? 0 : (stored[pick]?.perBatch.find((b) => b.batchQty === batches[0])?.outputs.batchTotal ?? 0),
    },
    issues: issuesOf(live, capped),
  };
}

/** A staff read: the live project (refreshed when stale and writable), composed. `preview`: an edit laid over it,
 *  calculated in memory, nothing written. */
export async function configView(tenantId: string, where: SQL, cache?: RowCache, preview?: EditBuffer) {
  const live = await liveProject(tenantId, where, "internal", cache, preview);
  return { live, view: composeView(live) };
}
