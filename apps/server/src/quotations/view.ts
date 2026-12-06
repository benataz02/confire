import { ORPCError } from "@orpc/server";
import { and, asc, eq } from "drizzle-orm";
import {
  db, configuration, movesFor, quotation,
  type BlockLine, type DraftLine, type MoveKind, type Quotation, type QuotationHeader, type StepKey, type ViewLine,
} from "@confire/db";
import { liveEngine } from "../configurator/config-project.ts";
import { buildQuoteLines, CONFIG_UDF, type ConfigurationRow } from "../configurator/config-quote.ts";
import { ITEM_UDF } from "../entities/doc-copy.ts";
import { fenced, lifecycleFor, listFieldsOf, stateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { refreshListFields } from "../lifecycle/walk.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { sapHeader } from "./drafts.ts";
import { currentCommandId } from "./post.ts";
import { t } from "../platform/i18n/index.ts";

// The one shape the quotation form reads (spec 2026-12-06-quotations-design.md §5.1, §5.2), for a draft and a
// posted quotation alike: before posting the Confire draft — Postgres only, so a down agent never breaks drafting —
// and SAP's document after, its lines grouped back into blocks by their U_CF_Config tag.

export type QuotationView = {
  /** Confire's side; null for a SAP-made quotation nothing in Confire has needed one for yet */
  id: string | null;
  docEntry: number | null;
  docNum: number | null;
  posted: boolean;
  /** SAP has not closed it (a draft is open) */
  open: boolean;
  header: QuotationHeader & { DocTotal?: number; DocumentStatus?: string };
  lines: ViewLine[];
  step: string | null;
  clientPrivate: boolean;
  fromPortal: boolean;
  /** what post / update take (post.ts quotationCommandId): staff's, on a quotation with a side */
  commandId: string | null;
  etag: string | null;
  updatedAt: string | null;
  moves: { to: StepKey; kind: MoveKind }[];
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A built or SAP line as a block's line. */
const blockLine = (l: Record<string, unknown>, prices: boolean): BlockLine => {
  const price = prices ? num(l.UnitPrice) : null;
  return {
    ItemCode: String(l.ItemCode ?? ""), ItemDescription: String(l.ItemDescription ?? ""), Quantity: Number(l.Quantity ?? 0),
    UnitPrice: price, LineTotal: prices ? num(l.LineTotal) ?? (price === null ? null : price * Number(l.Quantity ?? 0)) : null,
    alternative: l.LineType === "dlt_Alternative",
  };
};

/**
 * A block's lines as they would post now, priced through liveEngine (sap_cache). A block not calculated, or one
 * that does not quote yet, shows none: posting names why. `prices`: "indicative" prices a block only on a model
 * that shows indicative prices (the portal's rule). shortcut: a part whose code is a SAP item shows on the
 * model's generic item here — which codes are SAP items is a SAP read, made at posting; read the items cache if
 * the form ever needs the real code before then.
 */
async function liveLines(tenantId: string, b: ConfigurationRow, prices: "all" | "indicative"): Promise<BlockLine[]> {
  if (!b.candidates.length || b.calculatedAt === null) return [];
  try {
    const { model, lookups } = await liveEngine(tenantId, b);
    const priced = prices === "all" || model.portalPricing === "indicative";
    return buildQuoteLines(b, model.definition, lookups).lines.map((l) => blockLine(l, priced));
  } catch {
    return [];
  }
}

const blockView = (b: ConfigurationRow, lines: BlockLine[]): ViewLine => ({
  kind: "block", configId: b.id, name: b.name, modelId: b.modelId, calculated: b.calculatedAt !== null && b.candidates.length > 0, lines,
});

/** A draft's plain line. A customer reads no price on a draft (§2 non-goals). */
const draftLine = (l: Exclude<DraftLine, { kind: "block" }>, prices: boolean): ViewLine => {
  const price = prices ? l.UnitPrice ?? null : null;
  return {
    kind: l.kind, lineNum: null, ItemCode: l.kind === "item" ? l.ItemCode : null, ItemDescription: l.ItemDescription,
    Quantity: l.Quantity, UnitPrice: price, LineTotal: price === null ? null : price * l.Quantity, code: l.kind === "new" ? l.code ?? null : null,
  };
};

/** A SAP line not in a block: a new item is one carrying its own code in U_CF_ItemCode (post.ts plainLine). */
const sapLine = (l: Record<string, unknown>): ViewLine => {
  const code = typeof l[ITEM_UDF] === "string" && l[ITEM_UDF] !== "" ? (l[ITEM_UDF] as string) : null;
  return {
    kind: code ? "new" : "item", lineNum: num(l.LineNum), ItemCode: typeof l.ItemCode === "string" ? l.ItemCode : null,
    ItemDescription: String(l.ItemDescription ?? ""), Quantity: Number(l.Quantity ?? 0), UnitPrice: num(l.UnitPrice),
    LineTotal: num(l.LineTotal), code,
  };
};

/** SAP's lines in their order, each block's where its first line stands; a tag naming no block of this quotation
 *  (copied in the SAP client) shows as plain lines. A block SAP has no lines of (added after a reopen) goes
 *  last, with its live lines. shortcut: a block changed since the last quote shows SAP's lines until Update. */
async function postedLines(tenantId: string, docLines: Record<string, unknown>[], blocks: ConfigurationRow[]): Promise<ViewLine[]> {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const grouped = new Map<string, BlockLine[]>();
  const out: (ViewLine | string)[] = [];
  for (const l of docLines) {
    const tag = String(l[CONFIG_UDF] ?? "");
    if (!byId.has(tag)) {
      out.push(sapLine(l));
      continue;
    }
    if (!grouped.has(tag)) {
      grouped.set(tag, []);
      out.push(tag);
    }
    grouped.get(tag)!.push(blockLine(l, true));
  }
  const missing = await Promise.all(blocks.filter((b) => !grouped.has(b.id)).map(async (b) => blockView(b, await liveLines(tenantId, b, "all"))));
  return [...out.map((x) => (typeof x === "string" ? blockView(byId.get(x)!, grouped.get(x)!) : x)), ...missing];
}

const blocksOf = (quotationId: string) => db.select().from(configuration).where(eq(configuration.quotationId, quotationId))
  .orderBy(asc(configuration.createdAt), asc(configuration.id));

/** What the actor may do from here. A SAP-made quotation with no side yet is judged as one at `quoted`, where its
 *  side starts unless its documents took it further (then the move is refused, naming the step). */
async function movesOf(tenantId: string, side: Quotation | undefined, actor: Actor) {
  const turn = actor.side === "external" ? "client" : "staff";
  if (side) return movesFor(await lifecycleFor(db, tenantId, side), await stateOf(db, side), turn);
  return movesFor(await lifecycleFor(db, tenantId, { step: "quoted" }), {
    step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null,
  }, turn);
}

/**
 * The quotation as the form reads it. A draft: no SAP call. A posted one (by its side's id, or by DocEntry in the
 * agent's company): one SAP read, the list fields refreshed off it. The fence is lifecycle.ts' `fenced`; a customer
 * proves a posted quotation is theirs by the CardCode this very read returned, and NOT_FOUND precedes any answer.
 */
export async function quotationView(
  tenantId: string, actor: Actor, ref: { id: string } | { docEntry: number }, o: { prices?: "all" | "indicative" } = {},
): Promise<QuotationView> {
  const prices = o.prices ?? "all";
  let side: Quotation | undefined;
  if ("id" in ref) {
    [side] = await db.select().from(quotation).where(and(eq(quotation.id, ref.id), eq(quotation.tenantId, tenantId))).limit(1);
    if (!side) throw new ORPCError("NOT_FOUND");
  }
  const common = async (s: Quotation) => ({
    id: s.id, step: s.step, clientPrivate: s.clientPrivate, fromPortal: s.fromPortal, updatedAt: s.updatedAt.toISOString(),
    commandId: actor.side === "internal" ? await currentCommandId(tenantId, s.id) : null,
    moves: await movesOf(tenantId, s, actor),
  });

  if (side?.draft) {
    fenced(side, actor);
    const blocks = new Map((await blocksOf(side.id)).map((b) => [b.id, b]));
    const lines = await Promise.all(side.draft.lines.map(async (l) => {
      if (l.kind !== "block") return draftLine(l, prices === "all");
      const b = blocks.get(l.configId)!;
      return blockView(b, await liveLines(tenantId, b, prices));
    }));
    return {
      ...(await common(side)), docEntry: null, docNum: null, posted: false, open: true,
      header: side.draft.header, lines, etag: null,
    };
  }

  const conn = await tenantConnector(tenantId);
  if (side && side.b1Company !== conn.companyDb)
    throw new ORPCError("CONFLICT", { message: t("QUOTATION_OTHER_COMPANY", side.b1Company ?? "?") });
  const docEntry = side ? side.b1DocEntry! : (ref as { docEntry: number }).docEntry;
  if (!side && conn.companyDb) {
    [side] = await db.select().from(quotation).where(and(
      eq(quotation.tenantId, tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry),
    )).limit(1);
  }
  const res = await viaB1(() => conn.b1.readEntity("Quotations", docEntry));
  const doc = res.data as Record<string, unknown>;
  const cardCode = typeof doc.CardCode === "string" ? doc.CardCode : undefined;
  if (side) fenced(side, actor, cardCode);
  else if (actor.side === "external" && (!actor.cardCode || cardCode !== actor.cardCode)) throw new ORPCError("NOT_FOUND");
  if (side) await refreshListFields(side, listFieldsOf(doc));

  const blocks = side ? await blocksOf(side.id) : [];
  const status = typeof doc.DocumentStatus === "string" ? doc.DocumentStatus : undefined;
  return {
    ...(side ? await common(side) : {
      id: null, step: null, clientPrivate: false, fromPortal: false, updatedAt: null, commandId: null,
      moves: await movesOf(tenantId, undefined, actor),
    }),
    docEntry, docNum: num(doc.DocNum), posted: true, open: status === "bost_Open",
    header: { ...sapHeader(doc), ...(num(doc.DocTotal) === null ? {} : { DocTotal: num(doc.DocTotal)! }), ...(status ? { DocumentStatus: status } : {}) },
    lines: await postedLines(tenantId, (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? [], blocks),
    etag: res.etag ?? null,
  };
}
