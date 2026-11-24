import { B1Error, readPages, type B1Transport, type CrossJoinSpec } from "@confire/b1";
import { FIXED_STEPS, type FixedStepKey } from "@confire/db";

// The forward document walk, per line. `configuration.b1DocEntry` is a configuration's way back to its
// quotation; the quotation's lines say whose each one is (U_CF_Config, config-quote.ts' CONFIG_UDF —
// several configurations can share one quotation). From there SAP's own line links are followed:
// every copied line carries BaseType/BaseEntry/BaseLine, whether Confire or the B1 client made the
// copy, so an order of A's lines moves A and not the B quoted beside it.
//
// $crossjoin, not $expand: B1's $filter has no lambda operators, so a document cannot be filtered
// by its lines directly. All three alternatives were tried against b1s/v2 and all three 400 with
// code 201 — keep this list, it is the reason the join is written by hand:
//   DocumentLines/any(d: d/ItemCode eq 'X')  -> "Invalid symbol in the filter condition"
//   DocumentLines/ItemCode eq 'X'            -> "Property 'DocumentLines/ItemCode' is invalid"
//   $expand=DocumentLines(...)               -> not a nav property (it's a complex collection)
// The DocEntry equality below IS the join; without it the crossjoin pairs every document with
// every line in the company.
//
// The BaseType codes are DOCUMENT_FLOWS' (doc-copy.ts) — the same table the forward copy writes,
// so the walk and the write agree by construction:
//   Quotation(23) -> Orders     Order(17) -> DeliveryNotes, Invoices     Delivery(15) -> Invoices

export type ChainEntity = SapEntity | "Workorder" | "Reclamation";
/** SAP's marketing documents; Workorder and Reclamation are Beas's, read on the Beas transport. */
type SapEntity = "Quotations" | "Orders" | "DeliveryNotes" | "Invoices";

export type ChainDoc = {
  entity: ChainEntity;
  docEntry: number;
  docNum: number;
  docDate: string;
  docTotal: number;
  docStatus: string;
  /** the portal's fence: a client sees a document only when it is theirs (spec §8) */
  cardCode: string;
};

const SELECT = ["DocEntry", "DocNum", "DocDate", "DocTotal", "DocumentStatus", "CardCode"];

/** `lines/BaseType eq T and (lines/BaseEntry eq a or lines/BaseEntry eq b …)` — B1's $filter has
 *  no `in` operator either, so a set of parents is an OR group. */
export function baseClause(entity: string, baseType: number, baseEntries: number[]): string {
  const ors = baseEntries.map((e) => `${entity}/DocumentLines/BaseEntry eq ${e}`).join(" or ");
  return `${entity}/DocumentLines/BaseType eq ${baseType} and (${ors})`;
}

/** One hop. The DocEntry equality IS the join — without it the crossjoin pairs every document
 *  with every line in the company. */
export function chainQuery(entity: SapEntity, clauses: string[], top = 50): CrossJoinSpec {
  return {
    entities: [entity, `${entity}/DocumentLines`],
    expand: [
      { entity, select: SELECT },
      { entity: `${entity}/DocumentLines`, select: ["BaseType", "BaseEntry", "BaseLine", "LineNum"] },
    ],
    filter: `${entity}/DocEntry eq ${entity}/DocumentLines/DocEntry and (${clauses.join(" or ")})`,
    orderby: `${entity}/DocDate desc`,
    // ponytail: $top counts (doc, line) pairs, not documents. A quotation copied into more than
    //           ~50 order lines would truncate; raise it then.
    top,
  };
}

const pairsOf = (json: unknown): Record<string, unknown>[] => {
  const pairs = Array.isArray(json) ? json : ((json as { value?: unknown } | null)?.value ?? []);
  return Array.isArray(pairs) ? pairs as Record<string, unknown>[] : [];
};

export type DocRef = { entity: ChainEntity; docEntry: number };

// Base document type → the entity it names, the walk back (the codes the forward walk above filters on).
const BASE: Record<number, ChainEntity> = { 23: "Quotations", 17: "Orders", 15: "DeliveryNotes" };

/**
 * The quotations documents descend from, walking back through their lines' BaseType/BaseEntry —
 * invoice → delivery → order → quotation at most. Unfenced: `readFirst` reads the starting documents
 * instead of a plain read when the caller fences them (the portal's CardCode check, which then runs
 * on a quotation too). The callers wrap it in viaB1.
 * ponytail: at most 50 documents per hop (a copy's own cap, CopyZ) — raise it if one document ever
 * gathers more base documents.
 */
export async function quotationsBehind(
  b1: B1Transport, from: DocRef[], readFirst?: (d: DocRef) => Promise<Record<string, unknown>>,
): Promise<number[]> {
  const found = new Set<number>();
  let frontier = from;
  for (let hop = 0; hop < 4 && frontier.length; hop++) {
    const next = new Map<string, DocRef>();
    for (const d of frontier.slice(0, 50)) {
      const fenced = hop === 0 && readFirst;
      if (d.entity === "Quotations" && !fenced) { found.add(d.docEntry); continue; }
      const row = fenced ? await readFirst(d)
        : (await b1.readEntity(d.entity, d.docEntry, { select: ["DocumentLines"] })).data as Record<string, unknown>;
      if (d.entity === "Quotations") { found.add(d.docEntry); continue; }
      for (const l of (row.DocumentLines as Record<string, unknown>[] | undefined) ?? []) {
        const base = BASE[Number(l.BaseType)];
        const entry = Number(l.BaseEntry);
        if (base && Number.isInteger(entry) && entry > 0) next.set(`${base}:${entry}`, { entity: base, docEntry: entry });
      }
    }
    frontier = [...next.values()];
  }
  return [...found];
}

/** Which configurations a quotation line belongs to: its U_CF_Config's when the caller asked about
 *  that configuration; an untagged line (a quotation posted before the tag existed, so only ever one
 *  configuration's) belongs to every configuration the caller says names the quotation. A tag naming
 *  someone else — a sibling since re-quoted elsewhere — belongs to none of them. */
export function lineOwners(tag: unknown, projects: string[]): string[] {
  if (tag === null || tag === undefined || tag === "") return projects;
  return projects.includes(String(tag)) ? [String(tag)] : [];
}

/** A quotation and the configurations that name it (b1DocEntry, or their `quoted` events). */
export type QuotationOwners = { docEntry: number; projects: string[] };

// ponytail: 25 quotations per walk (the OR group rides in the URL) and $top 1000 pairs per hop —
//           $top counts (doc, line) pairs (see chainQuery); raise it if a chunk's documents carry more lines.
const CHUNK = 25;
const PAIRS = 1000;
/** A hop's own BaseType, the code its lines are known by to the next hop. Invoices are never a base. */
const TYPE: Record<SapEntity, number> = { Quotations: 23, Orders: 17, DeliveryNotes: 15, Invoices: 13 };

const docOf = (entity: SapEntity, d: Record<string, unknown>): ChainDoc => ({
  entity,
  docEntry: Number(d.DocEntry ?? 0),
  docNum: Number(d.DocNum ?? 0),
  docDate: String(d.DocDate ?? ""),
  docTotal: Number(d.DocTotal ?? 0),
  docStatus: String(d.DocumentStatus ?? ""),
  cardCode: String(d.CardCode ?? ""),
});

// Beas's documents carry their base on the row, so no crossjoin is needed — but not as SAP does:
//   WorkorderPos: BaseType 'K' (Kundenauftrag, a sales order), BaseDocEntry = the order's DocEntry,
//                 BaseLineNumber2 = the order line's LineNum (the founder's mapping, review 2026-11-24 —
//                 it replaces a first reading of hera's samples as DocNum + BaseLineNumber, which only
//                 coincided there; DocNum repeats across series).
//   Reclamation:  baseObjType 'O' (the sales order — not a delivery or an invoice), baseDocEntry = the
//                 order's DocEntry, baseLineNum = its LineNum (an order whose LineNum 1 is VisualOrder 0
//                 was named 1); open while `finishDate` is empty (status 1 rows can be finished).
// Beas's Service Layer wants $top and $skip together, and an $orderby with them (query.ts sends $skip=0).
const BEAS_ORDER = "K";
const BEAS_RECLAMATION_ORDER = "O";
// ponytail: 10 pages of 1000 Beas rows per hop; raise it if a chunk's orders carry more work orders.
const BEAS_PAGES = { maxPages: 10 };
const ors = (field: string, values: (number | string)[]) => values.map((v) => `${field} eq ${v}`).join(" or ");
// ponytail: 50 keys per OR group — a URL of ~1 kB; Beas's IIS and its Service Layer refuse much longer ones.
const OR_CHUNK = 50;
const chunks = <T>(values: T[]): T[][] =>
  Array.from({ length: Math.ceil(values.length / OR_CHUNK) }, (_, i) => values.slice(i * OR_CHUNK, (i + 1) * OR_CHUNK));
/** Beas's flags come as a number or a char ('J'/'Y' for yes, as its German and English builds write them). */
const yes = (v: unknown) => (typeof v === "number" ? v !== 0 : typeof v === "boolean" ? v : /^(j|y|1|true)$/i.test(trimmed(v)));
const trimmed = (v: unknown) => String(v ?? "").trim();

/**
 * What SAP made of each configuration's lines: configuration → quotation → the orders, deliveries
 * and invoices descending from that configuration's lines of that quotation, and with `beas` the work
 * orders and reclamations on those orders' lines (a hop's documents in the reply's order; hops oldest
 * first). Per 25 quotations: one read of their lines, then one read per hop — never per quotation. A
 * line is credited only through a (BaseType, BaseEntry, BaseLine) already credited, so a reply wider
 * than the filter (the test agent ignores filters) credits nothing to anyone, and DocEntry, numbered
 * per document type, never confuses order 10 with delivery 10.
 * A Beas read that fails (Beas down, a refused query) never fails the SAP walk: its documents are left
 * out and `onBeasFailure` hears of it, so the caller neither enters nor leaves a Beas step on it.
 */
export async function lineChain(
  b1: Pick<B1Transport, "crossJoin">, quotations: QuotationOwners[],
  o: { beas?: B1Transport; onBeasFailure?: (e: unknown) => void } = {},
): Promise<Map<string, Map<number, ChainDoc[]>>> {
  const out = new Map<string, Map<number, ChainDoc[]>>();
  const add = (owner: string, doc: ChainDoc) => {
    const [project, q] = owner.split("|") as [string, string];
    const byQ = out.get(project) ?? new Map<number, ChainDoc[]>();
    out.set(project, byQ);
    const docs = byQ.get(Number(q)) ?? [];
    byQ.set(Number(q), docs);
    if (!docs.some((d) => d.entity === doc.entity && d.docEntry === doc.docEntry)) docs.push(doc);
  };

  for (let i = 0; i < quotations.length; i += CHUNK) {
    const chunk = quotations.slice(i, i + CHUNK);
    /** `<type>:<docEntry>:<LineNum>` → owners, as `<project>|<quotation>` */
    const credit = new Map<string, Set<string>>();

    const asked = new Map(chunk.map((q) => [q.docEntry, q.projects]));
    const readLines = (select: string[]) => b1.crossJoin({
      entities: ["Quotations", "Quotations/DocumentLines"],
      expand: [
        { entity: "Quotations", select: ["DocEntry"] },
        { entity: "Quotations/DocumentLines", select },
      ],
      filter: `Quotations/DocEntry eq Quotations/DocumentLines/DocEntry and (${chunk.map((q) => `Quotations/DocEntry eq ${q.docEntry}`).join(" or ")})`,
      top: PAIRS,
    });
    // A company whose line UDF is not made yet (ensureUdfs runs on the agent's status and the quote
    // path) refuses the field: every line is then untagged — the rule for quotations from before it.
    const qLines = await readLines(["DocEntry", "LineNum", "U_CF_Config"]).catch((e) => {
      if (e instanceof B1Error && e.status === 400) return readLines(["DocEntry", "LineNum"]);
      throw e;
    });
    for (const p of pairsOf(qLines.data)) {
      const q = Number((p.Quotations as Record<string, unknown> | undefined)?.DocEntry ?? 0);
      const l = (p["Quotations/DocumentLines"] ?? {}) as Record<string, unknown>;
      const projects = asked.get(q);
      if (!projects) continue;
      const owners = lineOwners(l.U_CF_Config, projects).map((pr) => `${pr}|${q}`);
      if (owners.length) credit.set(`23:${q}:${Number(l.LineNum)}`, new Set(owners));
    }

    /** One hop: its documents credited through `bases` (the previous hops' types); answers the documents
     *  it credited, DocEntry → DocNum. */
    const hop = async (entity: SapEntity, from: { type: number; entries: number[] }[]): Promise<Map<number, number>> => {
      const clauses = from.filter((f) => f.entries.length).map((f) => baseClause(entity, f.type, f.entries));
      if (!clauses.length) return new Map();
      const res = await b1.crossJoin(chainQuery(entity, clauses, PAIRS));
      const credited = new Map<number, number>();
      for (const p of pairsOf(res.data)) {
        const d = (p[entity] ?? {}) as Record<string, unknown>;
        const l = (p[`${entity}/DocumentLines`] ?? {}) as Record<string, unknown>;
        const owners = credit.get(`${Number(l.BaseType)}:${Number(l.BaseEntry)}:${Number(l.BaseLine)}`);
        const docEntry = Number(d.DocEntry ?? 0);
        if (!owners || !docEntry) continue;
        credit.set(`${TYPE[entity]}:${docEntry}:${Number(l.LineNum)}`, owners);
        const doc = docOf(entity, d);
        credited.set(docEntry, doc.docNum);
        for (const ow of owners) add(ow, doc);
      }
      return credited;
    };

    const orders = await hop("Orders", [{ type: 23, entries: chunk.map((q) => q.docEntry) }]);
    const deliveries = await hop("DeliveryNotes", [{ type: 17, entries: [...orders.keys()] }]);
    // An invoice can be raised straight from the order OR from the delivery — both, in one read.
    await hop("Invoices", [{ type: 17, entries: [...orders.keys()] }, { type: 15, entries: [...deliveries.keys()] }]);
    if (o.beas && orders.size) {
      try {
        await beasHops(o.beas, [...orders.keys()], credit, add);
      } catch (e) {
        console.error("beas chain read failed", e);
        o.onBeasFailure?.(e);
      }
    }
  }
  return out;
}

/** The order lines' Beas documents: work orders (their positions name the order line, then one read of
 *  their headers) and reclamations, each credited through an order line already credited. */
async function beasHops(
  beas: B1Transport, orders: number[], credit: Map<string, Set<string>>, add: (owner: string, doc: ChainDoc) => void,
) {
  /** work order → its owners */
  const wo = new Map<number, Set<string>>();
  for (const part of chunks(orders)) {
    const pos = await readPages(beas, "WorkorderPos", {
      filter: `BaseType eq '${BEAS_ORDER}' and (${ors("BaseDocEntry", part)})`,
      select: ["DocEntry", "LineNumber", "BaseType", "BaseDocEntry", "BaseLineNumber2"], orderby: "DocEntry", top: PAIRS, skip: 0,
    }, BEAS_PAGES);
    for (const r of pos.rows) {
      const owners = trimmed(r.BaseType) === BEAS_ORDER ? credit.get(`17:${Number(r.BaseDocEntry)}:${Number(r.BaseLineNumber2)}`) : undefined;
      if (owners) wo.set(Number(r.DocEntry), new Set([...(wo.get(Number(r.DocEntry)) ?? []), ...owners]));
    }
  }
  for (const part of chunks([...wo.keys()])) {
    const heads = await readPages(beas, "Workorder", {
      filter: ors("DocEntry", part), select: ["DocEntry", "DocNum", "DocDate", "CardCode", "Closed"],
      orderby: "DocEntry", top: PAIRS, skip: 0,
    }, BEAS_PAGES);
    for (const h of heads.rows) {
      const owners = wo.get(Number(h.DocEntry));
      if (!owners) continue;
      const doc: ChainDoc = {
        entity: "Workorder", docEntry: Number(h.DocEntry), docNum: Number(h.DocNum ?? 0), docDate: String(h.DocDate ?? ""),
        docTotal: 0, docStatus: yes(h.Closed) ? "closed" : "open", cardCode: trimmed(h.CardCode),
      };
      for (const ow of owners) add(ow, doc);
    }
  }
  for (const part of chunks(orders)) await reclamations(beas, part, credit, add);
}

async function reclamations(
  beas: B1Transport, orders: number[], credit: Map<string, Set<string>>, add: (owner: string, doc: ChainDoc) => void,
) {
  const recl = await readPages(beas, "Reclamation", {
    filter: `baseObjType eq '${BEAS_RECLAMATION_ORDER}' and (${ors("baseDocEntry", orders)})`,
    select: ["id", "documentNo", "status", "baseObjType", "baseDocEntry", "baseLineNum", "cardCode", "reclamationDate", "finishDate"],
    orderby: "id", top: PAIRS, skip: 0,
  }, BEAS_PAGES);
  for (const r of recl.rows) {
    const owners = trimmed(r.baseObjType) === BEAS_RECLAMATION_ORDER ? credit.get(`17:${Number(r.baseDocEntry)}:${Number(r.baseLineNum)}`) : undefined;
    if (!owners) continue;
    const doc: ChainDoc = {
      entity: "Reclamation", docEntry: Number(r.id), docNum: Number(r.documentNo ?? r.id), docDate: String(r.reclamationDate ?? ""),
      docTotal: 0, docStatus: trimmed(r.finishDate) ? "closed" : "open", cardCode: trimmed(r.cardCode),
    };
    for (const ow of owners) add(ow, doc);
  }
}

/** The fixed step a configuration's documents reached, and the document that took it there: the latest of
 *  that step. */
export type FurthestStep = { step: FixedStepKey; entity: ChainEntity; docEntry: number; docNum: number; at: string };
const STEP_OF: Partial<Record<ChainEntity, FixedStepKey>> = {
  Orders: "ordered", Workorder: "in_production", DeliveryNotes: "delivered", Invoices: "invoiced",
};
const rank = (s: FixedStepKey) => FIXED_STEPS.findIndex((f) => f.key === s);

/** A configuration's chain read: the latest document of the furthest fixed step (the reclamation overlay
 *  aside, it moves forward only) and the latest open reclamation, apart — the overlay rides on top. */
export function furthestOf(docs: ChainDoc[]): { furthest: FurthestStep | null; reclamation: ChainDoc | null } {
  let best: FurthestStep | null = null;
  let reclamation: ChainDoc | null = null;
  for (const d of docs) {
    if (d.entity === "Reclamation") {
      if (d.docStatus === "open" && (!reclamation || d.docDate > reclamation.docDate)) reclamation = d;
      continue;
    }
    const step = STEP_OF[d.entity];
    if (!step) continue;
    const at = d.docDate.slice(0, 10);
    const r = rank(step) - (best ? rank(best.step) : -1);
    if (r > 0 || (r === 0 && at > best!.at)) best = { step, entity: d.entity, docEntry: d.docEntry, docNum: d.docNum, at };
  }
  return { furthest: best, reclamation };
}
