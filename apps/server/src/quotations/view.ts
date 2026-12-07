import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import {
  db, configuration, journeyOf, movesFor, quotation,
  type BlockLine, type DraftLine, type MoveKind, type Next, type Quotation, type QuotationHeader, type QuotationState, type Step,
  type StepKey, type ViewLine,
} from "@confire/db";
import { liveEngine } from "../configurator/config-project.ts";
import { buildQuoteLines, CONFIG_UDF, type ConfigurationRow } from "../configurator/config-quote.ts";
import { ITEM_UDF } from "../entities/doc-copy.ts";
import { fenced, lifecycleFor, listFieldsOf, stateOf, type Actor } from "../lifecycle/lifecycle.ts";
import { refreshListFields } from "../lifecycle/walk.ts";
import { stepViewOf, type StepView } from "../lifecycle/lifecycle-sql.ts";
import { tenantConnector, viaB1 } from "../sap/b1.ts";
import { sapHeader } from "./drafts.ts";
import { currentCommandId } from "./post.ts";
import { t } from "../platform/i18n/index.ts";

// The one shape the quotation form reads (spec 2026-12-06-quotations-design.md §5.1, §5.2), for a draft and a
// posted quotation alike: before posting the Confire draft — Postgres only, so a down agent never breaks drafting —
// and SAP's document after, its lines grouped back into blocks by their U_CF_Config tag.

/** A quotation by its Confire id, or a SAP quotation by its DocEntry in the agent's company: what every procedure
 *  on one quotation takes, staff's and the portal's. */
export const refZ = <S extends z.ZodRawShape>(shape: S) =>
  z.object({ id: z.uuid().optional(), docEntry: z.number().int().positive().optional(), ...shape })
    .refine((r) => { const x = r as { id?: string; docEntry?: number }; return (x.id === undefined) !== (x.docEntry === undefined); }, "id or docEntry, one of them");
export type QuotationRef = { id: string } | { docEntry: number };
export const refOf = (r: { id?: string; docEntry?: number }): QuotationRef => (r.id !== undefined ? { id: r.id } : { docEntry: r.docEntry! });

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
  /** the step as a tag draws it, and the progress bar (journeyOf): a SAP-made quotation with no side stands at quoted */
  stepView: StepView;
  journey: { step: number; next: Next; labels: Step[] };
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A built or SAP line as a block's line. */
const blockLine = (l: Record<string, unknown>): BlockLine => {
  const price = num(l.UnitPrice);
  return {
    ItemCode: String(l.ItemCode ?? ""), ItemDescription: String(l.ItemDescription ?? ""), Quantity: Number(l.Quantity ?? 0),
    UnitPrice: price, LineTotal: num(l.LineTotal) ?? (price === null ? null : price * Number(l.Quantity ?? 0)),
    alternative: l.LineType === "dlt_Alternative",
  };
};

const calculated = (b: ConfigurationRow) => b.calculatedAt !== null && b.candidates.length > 0;

const blockView = (b: ConfigurationRow, lines: BlockLine[], issue: string | null = null): ViewLine => ({
  kind: "block", configId: b.id, name: b.name, modelId: b.modelId, calculated: calculated(b), lines, issue,
});

/**
 * A block as it would post now, its lines priced through liveEngine from sap_cache alone (never SAP: a draft reads
 * with the agent down, §2). One not calculated shows no lines; one whose lines cannot be built — it does not quote
 * yet, its price list was never read — shows none and says why in `issue`; an unexpected failure is logged too.
 * `parts`: whether to build them at all — one line per part, described by the candidate's choices, priced. Staff's
 * only: a customer reads a block's per-batch figures (portal/projection.ts), never its parts.
 * ponytail: a part whose code is a SAP item shows on the model's generic item here — which codes are SAP items is
 * a SAP read, made at posting; read the items cache if the form ever needs the real code before then.
 */
async function liveBlock(tenantId: string, b: ConfigurationRow, parts: boolean): Promise<ViewLine> {
  if (!calculated(b) || !parts) return blockView(b, []);
  try {
    const { model, lookups } = await liveEngine(tenantId, b, { cacheOnly: true });
    return blockView(b, buildQuoteLines(b, model.definition, lookups).lines.map((l) => blockLine(l)));
  } catch (e) {
    if (!(e instanceof ORPCError)) console.error(`[quotations] block ${b.id} not priced:`, e);
    return blockView(b, [], e instanceof ORPCError ? e.message : t("QUOTE_BLOCK_UNPRICED"));
  }
}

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
 *  last, with its live lines. ponytail: a block changed since the last quote shows SAP's lines until Update. */
async function postedLines(tenantId: string, docLines: Record<string, unknown>[], blocks: ConfigurationRow[], parts: boolean): Promise<ViewLine[]> {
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
    grouped.get(tag)!.push(blockLine(l));
  }
  // SAP's own lines carry SAP's prices: the quotation as sent. A block not in it yet shows its live parts to staff.
  const missing = await Promise.all(blocks.filter((b) => !grouped.has(b.id)).map((b) => liveBlock(tenantId, b, parts)));
  return [...out.map((x) => (typeof x === "string" ? blockView(byId.get(x)!, grouped.get(x)!) : x)), ...missing];
}

const blocksOf = (quotationId: string) => db.select().from(configuration).where(eq(configuration.quotationId, quotationId))
  .orderBy(asc(configuration.createdAt), asc(configuration.id));

/** What the actor may do from here, and where the quotation stands. A SAP-made quotation with no side yet is
 *  judged as one at `quoted`, where its side starts unless its documents took it further (then the move is
 *  refused, naming the step). */
const SAP_MADE: QuotationState = { step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null };
async function stepOf(tenantId: string, side: Quotation | undefined, actor: Actor) {
  const turn = actor.side === "external" ? "client" : "staff";
  const state = side ? await stateOf(db, side) : SAP_MADE;
  const lc = await lifecycleFor(db, tenantId, state);
  return { moves: movesFor(lc, state, turn), stepView: stepViewOf(state), journey: journeyOf(lc, state) };
}

/**
 * The quotation as the form reads it. A draft: no SAP call. A posted one (by its side's id, or by DocEntry in the
 * agent's company): one SAP read, the list fields refreshed off it. The fence is lifecycle.ts' `fenced`; a customer
 * proves a posted quotation is theirs by the CardCode this very read returned, and NOT_FOUND precedes any answer.
 */
export async function quotationView(
  tenantId: string, actor: Actor, ref: QuotationRef, o: { prices?: "all" | "indicative" } = {},
): Promise<QuotationView> {
  const prices = o.prices ?? "all";
  // A block's parts are staff's to read; a customer reads per-batch figures only (portal/projection.ts).
  const parts = actor.side === "internal";
  let side: Quotation | undefined;
  if ("id" in ref) {
    [side] = await db.select().from(quotation).where(and(eq(quotation.id, ref.id), eq(quotation.tenantId, tenantId))).limit(1);
    if (!side) throw new ORPCError("NOT_FOUND");
  }
  const common = async (s: Quotation) => ({
    id: s.id, step: s.step, clientPrivate: s.clientPrivate, fromPortal: s.fromPortal, updatedAt: s.updatedAt.toISOString(),
    commandId: actor.side === "internal" ? await currentCommandId(tenantId, s.id) : null,
    ...(await stepOf(tenantId, s, actor)),
  });

  if (side?.draft) {
    fenced(side, actor);
    const blocks = new Map((await blocksOf(side.id)).map((b) => [b.id, b]));
    // patchDraft keeps every block line naming one of the quotation's blocks; one that does not (a hand edit of
    // the row) is left out of the view, and posting refuses the draft (DRAFT_BLOCKS).
    const lines = await Promise.all(side.draft.lines.flatMap((l): (ViewLine | Promise<ViewLine>)[] => {
      if (l.kind !== "block") return [draftLine(l, prices === "all")];
      const b = blocks.get(l.configId);
      if (!b) console.warn(`[quotations] ${side!.id}: block line ${l.configId} names no block`);
      return b ? [liveBlock(tenantId, b, parts)] : [];
    }));
    return {
      ...(await common(side)), docEntry: null, docNum: null, posted: false, open: true,
      header: side.draft.header, lines, etag: null,
    };
  }

  const conn = await tenantConnector(tenantId);
  if (side && side.b1Company !== conn.companyDb) {
    // Fenced before the company is named: a customer cannot prove a quotation SAP cannot read is theirs.
    if (actor.side === "external") throw new ORPCError("NOT_FOUND");
    fenced(side, actor);
    throw new ORPCError("CONFLICT", { message: t("QUOTATION_OTHER_COMPANY", side.b1Company ?? "?") });
  }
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
      ...(await stepOf(tenantId, undefined, actor)),
    }),
    docEntry, docNum: num(doc.DocNum), posted: true, open: status === "bost_Open",
    header: { ...sapHeader(doc), ...(num(doc.DocTotal) === null ? {} : { DocTotal: num(doc.DocTotal)! }), ...(status ? { DocumentStatus: status } : {}) },
    lines: await postedLines(tenantId, (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? [], blocks, parts),
    etag: res.etag ?? null,
  };
}
