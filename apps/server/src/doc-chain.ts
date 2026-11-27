import { createHash } from "node:crypto";
import { readPages, storedQueryRows, type B1Transport } from "@confire/b1";
import { FIXED_STEPS, type FixedStepKey } from "@confire/db";

// The forward document walk, per line. `configuration.b1DocEntry` is a configuration's way back to its
// quotation; the quotation's lines say whose each one is (U_CF_Config, config-quote.ts' CONFIG_UDF —
// several configurations can share one quotation). From there SAP's own line links are followed:
// every copied line carries BaseType/BaseEntry/BaseLine, whether Confire or the B1 client made the
// copy, so an order of A's lines moves A and not the B quoted beside it.
//
// One stored SQL query, not the Service Layer's OData: B1's $filter cannot filter a document by its lines
// (no lambda operators), so each hop was a hand-written $crossjoin — four calls per 25 quotations. The
// alternatives, tried against b1s/v2, all 400 with code 201:
//   DocumentLines/any(d: d/ItemCode eq 'X')  -> "Invalid symbol in the filter condition"
//   DocumentLines/ItemCode eq 'X'            -> "Property 'DocumentLines/ItemCode' is invalid"
//   $expand=DocumentLines(...)               -> not a nav property (it's a complex collection)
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
  /** when the owner's lines on it are due, the earliest: SAP's line ShipDate, a work order position's
   *  DeliveryDate (yyyy-MM-dd; absent when none says) */
  due?: string;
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
//   WorkorderPos: BaseType 'K' (Kundenauftrag, a sales order), BaseDocEntry = the order's DocNum
//                 (despite its name — the founder, 2026-11-25), BaseLineNumber2 = the order line's LineNum.
//   Reclamation:  baseObjType 'O' (the sales order — not a delivery or an invoice), baseDocEntry = the
//                 order's DocEntry, baseLineNum = its LineNum (an order whose LineNum 1 is VisualOrder 0
//                 was named 1); open while `finishDate` is empty (status 1 rows can be finished).
// Beas's Service Layer wants $top and $skip together, and an $orderby with them (query.ts sends $skip=0).
const BEAS_ORDER = "K";
const BEAS_RECLAMATION_ORDER = "O";
// ponytail: 10 pages of 1000 Beas rows per hop; raise it if a chunk's orders carry more work orders.
const BEAS_TOP = 1000;
const BEAS_PAGES = { maxPages: 10 };
const ors = (field: string, values: (number | string)[]) => values.map((v) => `${field} eq ${v}`).join(" or ");
// ponytail: 50 keys per OR group — a URL of ~1 kB; Beas's IIS and its Service Layer refuse much longer ones.
const OR_CHUNK = 50;
const chunks = <T>(values: T[]): T[][] =>
  Array.from({ length: Math.ceil(values.length / OR_CHUNK) }, (_, i) => values.slice(i * OR_CHUNK, (i + 1) * OR_CHUNK));
/** Beas's flags come as a number or a char ('J'/'Y' for yes, as its German and English builds write them). */
const yes = (v: unknown) => (typeof v === "number" ? v !== 0 : typeof v === "boolean" ? v : /^(j|y|1|true)$/i.test(trimmed(v)));
const trimmed = (v: unknown) => String(v ?? "").trim();

// The SAP half of the walk in one call: a stored SQL query (open-counts.ts' pattern) answers every line of the
// asked quotations and every order, delivery and invoice line descending from them, with its header. The
// quotations ride in the parameters, SLOTS
// per call (the unused ones 0, a DocEntry B1 never gives), so the answer is exactly theirs whether Confire
// posted them with U_CF_Key or before it existed (hera's 2023 ones). The same crediting runs over its rows,
// so a line still counts only through a (BaseType, BaseEntry, BaseLine) already credited. No literal in the
// select list (open-counts.ts): each header's ObjType says which document a row is, and U_CF_Config — on
// every lines table, as B1 adds a marketing document's line UDF to all of them — is the tag only a
// quotation line's matters for.
// Verified on hera (10.0, MSSQL, 2026-11-24): `BETWEEN :lo AND :hi` is refused with 701 "Invalid SQL
// syntax" (`>=`/`<=` pass, as do joins, UNION, IN (SELECT …), IS NOT NULL and a UDF column); and
// (2026-11-25) a parameter inside `IN (…)` — `Q.DocEntry IN (:q1, :q2)` — makes the create POST drop the
// connection (EOF, the agent's 503) at any length, where `Q.DocEntry = :q1 OR …` and a literal
// `IN (1, 2)` are created and answer. Each later
// document joins back line by line (BaseEntry + BaseLine) to the quotation it descends from, the line
// equality in WHERE rather than a two-condition ON.
// ponytail: 50 quotations per call (a board's usual quoted cards in one); more slots if boards outgrow it.
const SLOTS = 50;
const COLS = "H.ObjType, L.DocEntry, L.LineNum, L.BaseType, L.BaseEntry, L.BaseLine, L.U_CF_Config, L.ShipDate, " +
  "H.DocNum, H.DocDate, H.DocStatus, H.CardCode, H.DocTotal";
const OURS = `(${Array.from({ length: SLOTS }, (_, i) => `Q.DocEntry = :q${i + 1}`).join(" OR ")})`;
export const CHAIN_SQL = [
  `SELECT ${COLS} FROM QUT1 L INNER JOIN OQUT H ON H.DocEntry = L.DocEntry INNER JOIN OQUT Q ON Q.DocEntry = L.DocEntry WHERE ${OURS}`,
  `SELECT ${COLS} FROM RDR1 L INNER JOIN ORDR H ON H.DocEntry = L.DocEntry INNER JOIN OQUT Q ON Q.DocEntry = L.BaseEntry ` +
    `WHERE L.BaseType = 23 AND ${OURS}`,
  `SELECT ${COLS} FROM DLN1 L INNER JOIN ODLN H ON H.DocEntry = L.DocEntry INNER JOIN RDR1 R ON R.DocEntry = L.BaseEntry ` +
    `INNER JOIN OQUT Q ON Q.DocEntry = R.BaseEntry WHERE L.BaseType = 17 AND R.LineNum = L.BaseLine AND R.BaseType = 23 AND ${OURS}`,
  `SELECT ${COLS} FROM INV1 L INNER JOIN OINV H ON H.DocEntry = L.DocEntry INNER JOIN RDR1 R ON R.DocEntry = L.BaseEntry ` +
    `INNER JOIN OQUT Q ON Q.DocEntry = R.BaseEntry WHERE L.BaseType = 17 AND R.LineNum = L.BaseLine AND R.BaseType = 23 AND ${OURS}`,
  `SELECT ${COLS} FROM INV1 L INNER JOIN OINV H ON H.DocEntry = L.DocEntry INNER JOIN DLN1 D ON D.DocEntry = L.BaseEntry ` +
    `INNER JOIN RDR1 R ON R.DocEntry = D.BaseEntry INNER JOIN OQUT Q ON Q.DocEntry = R.BaseEntry ` +
    `WHERE L.BaseType = 15 AND D.LineNum = L.BaseLine AND D.BaseType = 17 AND R.LineNum = D.BaseLine AND R.BaseType = 23 AND ${OURS}`,
].join(" UNION ");
/** Derived from the text, so a changed query is a new entry (open-counts.ts). */
export const CHAIN_CODE = `CF_DC_${createHash("sha1").update(CHAIN_SQL).digest("hex").slice(0, 8)}`;
// ponytail: 20 pages of 500 lines per call (10,000 lines of documents per 50 quotations); raise it if a
//           board's quotations ever carry more.
const SQL_PAGE = 500;
const SQL_PAGES = 20;

const ENTITY_OF: Record<string, SapEntity> = { 23: "Quotations", 17: "Orders", 15: "DeliveryNotes", 13: "Invoices" };
/** SQLQueries answers a date as `20151002` (hera); every reader wants `2015-10-02…`. */
const isoDay = (v: unknown) => String(v ?? "").replace(/^(\d{4})-?(\d{2})-?(\d{2}).*$/, "$1-$2-$3");

/** The stored query's rows as (document, line) pairs, by entity, each hop newest first. Columns are matched
 *  case-insensitively: HANA may upper-case them. */
export function sqlPairs(rows: Record<string, unknown>[]): Record<SapEntity, Record<string, unknown>[]> {
  const out: Record<SapEntity, Record<string, unknown>[]> = { Quotations: [], Orders: [], DeliveryNotes: [], Invoices: [] };
  for (const r of rows) {
    const col = (name: string) => r[Object.keys(r).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name];
    const entity = ENTITY_OF[trimmed(col("ObjType"))];
    if (!entity) continue;
    out[entity].push({
      [entity]: {
        DocEntry: Number(col("DocEntry")), DocNum: Number(col("DocNum") ?? 0), DocDate: isoDay(col("DocDate")),
        DocTotal: Number(col("DocTotal") ?? 0), DocumentStatus: trimmed(col("DocStatus")), // 'O'/'C'
        CardCode: trimmed(col("CardCode")),
      },
      [`${entity}/DocumentLines`]: {
        LineNum: Number(col("LineNum")), BaseType: Number(col("BaseType")), BaseEntry: Number(col("BaseEntry")),
        BaseLine: Number(col("BaseLine")), U_CF_Config: col("U_CF_Config") ?? null, ShipDate: isoDay(col("ShipDate")),
      },
    });
  }
  const date = (p: Record<string, unknown>, e: SapEntity) => String((p[e] as Record<string, unknown>).DocDate);
  for (const e of ["Orders", "DeliveryNotes", "Invoices"] as const) out[e].sort((a, b) => date(b, e).localeCompare(date(a, e)));
  return out;
}

type ChainTransport = Pick<B1Transport, "sqlQuery" | "createEntity" | "readNext">;

/** CHAIN_SQL's rows for these quotations, SLOTS a call. A SAP that refuses it (no SQL authorization, a table
 *  missing from b1s_sqltable.conf, a B1 before 10.0 FP 2011, U_CF_Config not made yet — ensureUdfs makes it)
 *  fails the walk: there is no other way to read the chain. */
async function chainRows(b1: ChainTransport, entries: number[]): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < entries.length; i += SLOTS) {
    const part = entries.slice(i, i + SLOTS);
    const params = Object.fromEntries(Array.from({ length: SLOTS }, (_, j) => [`q${j + 1}`, part[j] ?? 0]));
    rows.push(...await storedQueryRows(b1, { code: CHAIN_CODE, name: "Confire: document chain", text: CHAIN_SQL },
      { maxPageSize: SQL_PAGE, maxPages: SQL_PAGES, params }));
  }
  return rows;
}

/**
 * What SAP made of each configuration's lines: configuration → quotation → the orders, deliveries
 * and invoices descending from that configuration's lines of that quotation, and with `beas` the work
 * orders and reclamations on those orders' lines (a hop's documents newest first; hops oldest first).
 * One stored SQL query for SAP's documents (CHAIN_SQL, a call per 50 quotations). A line is credited only
 * through a (BaseType, BaseEntry, BaseLine) already credited, so a reply wider than the filter (the test
 * agent, which ignores filters) credits nothing to anyone, and DocEntry, numbered per document
 * type, never confuses order 10 with delivery 10.
 * A Beas read that fails (Beas down, a refused query) never fails the SAP walk: its documents are left
 * out and `onBeasFailure` hears of it, so the caller neither enters nor leaves a Beas step on it.
 */
export async function lineChain(
  b1: ChainTransport, quotations: QuotationOwners[],
  o: { beas?: B1Transport; onBeasFailure?: (e: unknown) => void } = {},
): Promise<Map<string, Map<number, ChainDoc[]>>> {
  const out = new Map<string, Map<number, ChainDoc[]>>();
  if (!quotations.length) return out;
  const add = (owner: string, doc: ChainDoc) => {
    const [project, q] = owner.split("|") as [string, string];
    const byQ = out.get(project) ?? new Map<number, ChainDoc[]>();
    out.set(project, byQ);
    const docs = byQ.get(Number(q)) ?? [];
    byQ.set(Number(q), docs);
    // One entry per document; its due is the earliest of the owner's lines on it. A copy: owners share `doc`.
    const had = docs.find((d) => d.entity === doc.entity && d.docEntry === doc.docEntry);
    if (!had) docs.push({ ...doc });
    else if (doc.due && (!had.due || doc.due < had.due)) had.due = doc.due;
  };
  /** `<type>:<docEntry>:<LineNum>` → owners, as `<project>|<quotation>` */
  const credit = new Map<string, Set<string>>();
  const asked = new Map(quotations.map((q) => [q.docEntry, q.projects]));

  /** The quotations' own lines: whose each one is (lineOwners). */
  const creditQuotations = (pairs: Record<string, unknown>[]) => {
    for (const p of pairs) {
      const q = Number((p.Quotations as Record<string, unknown> | undefined)?.DocEntry ?? 0);
      const l = (p["Quotations/DocumentLines"] ?? {}) as Record<string, unknown>;
      const projects = asked.get(q);
      if (!projects) continue;
      const owners = lineOwners(l.U_CF_Config, projects).map((pr) => `${pr}|${q}`);
      if (owners.length) credit.set(`23:${q}:${Number(l.LineNum)}`, new Set(owners));
    }
  };
  /** One hop's documents, credited through lines already credited; answers them, DocEntry → DocNum. */
  const creditHop = (entity: SapEntity, pairs: Record<string, unknown>[]): Map<number, number> => {
    const credited = new Map<number, number>();
    for (const p of pairs) {
      const d = (p[entity] ?? {}) as Record<string, unknown>;
      const l = (p[`${entity}/DocumentLines`] ?? {}) as Record<string, unknown>;
      const owners = credit.get(`${Number(l.BaseType)}:${Number(l.BaseEntry)}:${Number(l.BaseLine)}`);
      const docEntry = Number(d.DocEntry ?? 0);
      if (!owners || !docEntry) continue;
      credit.set(`${TYPE[entity]}:${docEntry}:${Number(l.LineNum)}`, owners);
      const doc = { ...docOf(entity, d), due: String(l.ShipDate ?? "") || undefined };
      credited.set(docEntry, doc.docNum);
      for (const ow of owners) add(ow, doc);
    }
    return credited;
  };
  const withBeas = async (orders: Map<number, number>) => {
    if (!o.beas || !orders.size) return;
    try {
      await beasHops(o.beas, orders, credit, add);
    } catch (e) {
      console.error("beas chain read failed", e);
      o.onBeasFailure?.(e);
    }
  };

  const pairs = sqlPairs(await chainRows(b1, quotations.map((q) => q.docEntry)));
  creditQuotations(pairs.Quotations);
  // Hops in order: a delivery is credited through an order line, an invoice through either.
  const orders = creditHop("Orders", pairs.Orders);
  creditHop("DeliveryNotes", pairs.DeliveryNotes);
  creditHop("Invoices", pairs.Invoices);
  await withBeas(orders);
  return out;
}

/** The order lines' Beas documents: work orders (their positions name the order line, then one read of
 *  their headers) and reclamations, each credited through an order line already credited. */
async function beasHops(
  beas: B1Transport, orders: Map<number, number>, credit: Map<string, Set<string>>, add: (owner: string, doc: ChainDoc) => void,
) {
  // A position names its order by DocNum: back to the credited orders' DocEntries.
  // ponytail: two credited orders sharing a DocNum (two series) both take the position — WorkorderPos
  // carries no series; disambiguate by the order's CardCode if a tenant numbers series alike.
  const byNum = new Map<number, number[]>();
  for (const [entry, num] of orders) byNum.set(num, [...(byNum.get(num) ?? []), entry]);
  /** work order → its owners */
  const wo = new Map<number, Set<string>>();
  /** `<work order>|<owner>` → the earliest DeliveryDate of the owner's positions on it */
  const due = new Map<string, string>();
  for (const part of chunks([...byNum.keys()])) {
    const pos = await readPages(beas, "WorkorderPos", {
      filter: `BaseType eq '${BEAS_ORDER}' and (${ors("BaseDocEntry", part)})`,
      select: ["DocEntry", "LineNumber", "BaseType", "BaseDocEntry", "BaseLineNumber2", "DeliveryDate"], orderby: "DocEntry", top: BEAS_TOP, skip: 0,
    }, BEAS_PAGES);
    for (const r of pos.rows) {
      if (trimmed(r.BaseType) !== BEAS_ORDER) continue;
      for (const entry of byNum.get(Number(r.BaseDocEntry)) ?? []) {
        const owners = credit.get(`17:${entry}:${Number(r.BaseLineNumber2)}`);
        if (!owners) continue;
        wo.set(Number(r.DocEntry), new Set([...(wo.get(Number(r.DocEntry)) ?? []), ...owners]));
        const day = isoDay(r.DeliveryDate);
        for (const ow of owners) {
          const k = `${Number(r.DocEntry)}|${ow}`;
          if (day && (!due.has(k) || day < due.get(k)!)) due.set(k, day);
        }
      }
    }
  }
  for (const part of chunks([...wo.keys()])) {
    const heads = await readPages(beas, "Workorder", {
      filter: ors("DocEntry", part), select: ["DocEntry", "DocNum", "DocDate", "CardCode", "Closed"],
      orderby: "DocEntry", top: BEAS_TOP, skip: 0,
    }, BEAS_PAGES);
    for (const h of heads.rows) {
      const owners = wo.get(Number(h.DocEntry));
      if (!owners) continue;
      const doc: ChainDoc = {
        entity: "Workorder", docEntry: Number(h.DocEntry), docNum: Number(h.DocNum ?? 0), docDate: String(h.DocDate ?? ""),
        docTotal: 0, docStatus: yes(h.Closed) ? "closed" : "open", cardCode: trimmed(h.CardCode),
      };
      for (const ow of owners) add(ow, { ...doc, due: due.get(`${doc.docEntry}|${ow}`) });
    }
  }
  for (const part of chunks([...orders.keys()])) await reclamations(beas, part, credit, add);
}

async function reclamations(
  beas: B1Transport, orders: number[], credit: Map<string, Set<string>>, add: (owner: string, doc: ChainDoc) => void,
) {
  const recl = await readPages(beas, "Reclamation", {
    filter: `baseObjType eq '${BEAS_RECLAMATION_ORDER}' and (${ors("baseDocEntry", orders)})`,
    select: ["id", "documentNo", "status", "baseObjType", "baseDocEntry", "baseLineNum", "cardCode", "reclamationDate", "finishDate"],
    orderby: "id", top: BEAS_TOP, skip: 0,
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
/** When a configuration's goods are due while they are on their way: in production, its work orders'
 *  earliest DeliveryDate (else its orders'); ordered, its order lines' earliest ShipDate. None before an
 *  order or once delivered — the board's date. */
export function dueOf(docs: ChainDoc[], step: string): string | null {
  const earliest = (entity: ChainEntity) => docs.filter((d) => d.entity === entity && d.due).map((d) => d.due!).sort()[0] ?? null;
  if (step === "in_production") return earliest("Workorder") ?? earliest("Orders");
  return step === "ordered" ? earliest("Orders") : null;
}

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
