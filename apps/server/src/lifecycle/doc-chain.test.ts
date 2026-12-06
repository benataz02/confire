import { expect, test } from "bun:test";
import { B1Error } from "@confire/b1";
import { dueOf, furthestOf, quotationChain, sqlPairs, type ChainDoc } from "./doc-chain.ts";
import { chainSqlRows } from "../../test/mock-agent.ts";

// The walk from a quotation (quotations spec §5.6): every line of the root is the quotation's, and every later
// document is credited to it only through a line whose BaseType/BaseEntry/BaseLine points at a line already
// credited to it.

type Line = { LineNum: number; BaseType?: number; BaseEntry?: number; BaseLine?: number; U_CF_Config?: string | null; ShipDate?: string };
const doc = (DocEntry: number, DocDate: string, lines: Line[]) => ({
  DocEntry, DocNum: DocEntry, DocDate, DocTotal: 0, DocumentStatus: "bost_Open", CardCode: "C1", DocumentLines: lines,
});
/** a line copied from (type, entry, line) */
const from = (LineNum: number, BaseType: number, BaseEntry: number, BaseLine: number): Line => ({ LineNum, BaseType, BaseEntry, BaseLine });

const STORE: Record<string, ReturnType<typeof doc>[]> = {
  Quotations: [
    // a block's line, a plain line and an untagged one: all the quotation's
    doc(1, "2026-09-01", [{ LineNum: 0, U_CF_Config: "A" }, { LineNum: 1, U_CF_Config: "B" }, { LineNum: 2 }]),
    doc(2, "2026-09-02", [{ LineNum: 0 }, { LineNum: 1 }]),
  ],
  Orders: [
    doc(10, "2026-10-01", [from(0, 23, 1, 0)]),
    doc(11, "2026-10-02", [from(0, 23, 2, 1)]),
    doc(12, "2026-10-03", [from(0, 23, 1, 2)]),
    doc(19, "2026-10-09", [from(0, 23, 99, 0)]), // a quotation never asked for
  ],
  DeliveryNotes: [doc(20, "2026-10-05", [from(0, 17, 10, 0)])],
  Invoices: [doc(30, "2026-10-07", [from(0, 15, 20, 0)]), doc(31, "2026-10-08", [from(0, 17, 11, 0)])],
};

/** Answers as SAP would not: the stored chain query's every line of every document, the parameters ignored, so
 *  attribution, not the filter, has to keep strangers out. */
const fake = (store = STORE, o: { refuse?: boolean } = {}) => {
  let sqlCalls = 0;
  return {
    get sqlCalls() { return sqlCalls; },
    sqlQuery: async (_code?: string, _o?: { params?: Record<string, string | number> }) => {
      sqlCalls++;
      if (o.refuse) throw new B1Error(400, -1, "Table 'RDR1' is not allowed");
      return { status: 200, data: { value: chainSqlRows(store as never) } };
    },
    createEntity: async () => ({ status: 204, data: null }),
    readNext: async () => ({ status: 200, data: { value: [] } }),
  };
};

const names = (docs: ChainDoc[] | undefined) => (docs ?? []).map((d) => `${d.entity}:${d.docEntry}`);

test("an order of any line moves the whole quotation", async () => {
  const b1 = fake({
    Quotations: [doc(7, "2026-09-01", [0, 1, 2, 3].map((LineNum) => ({ LineNum, U_CF_Config: LineNum < 2 ? "blk" : null })))],
    Orders: [doc(70, "2026-10-01", [from(0, 23, 7, 3)])], // line 3 only, a plain line
  });
  expect(names((await quotationChain(b1, [{ quotationId: "Q7", docEntry: 7 }])).chains.get("Q7"))).toEqual(["Orders:70"]);
});

test("quotationChain: each quotation gets the documents of its own lines, every line its own", async () => {
  const { chains: r, heads } = await quotationChain(fake(), [{ quotationId: "Q1", docEntry: 1 }, { quotationId: "Q2", docEntry: 2 }]);
  // A hop newest first.
  expect(names(r.get("Q1"))).toEqual(["Orders:12", "Orders:10", "DeliveryNotes:20", "Invoices:30"]);
  expect(names(r.get("Q2"))).toEqual(["Orders:11", "Invoices:31"]);
  expect(r.size).toBe(2); // order 19's quotation was never asked for
  // Each root's header as the query read it: the list fields' source.
  expect([...heads.keys()]).toEqual(["Q1", "Q2"]);
  expect(heads.get("Q2")).toMatchObject({ DocEntry: 2, DocNum: 2, CardCode: "C1" });
});

test("furthestOf: the highest step, then the latest of it", () => {
  const d = (entity: ChainDoc["entity"], docEntry: number, docDate: string): ChainDoc =>
    ({ entity, docEntry, docNum: docEntry, docDate, docTotal: 0, docStatus: "bost_Open", cardCode: "C1" });
  expect(furthestOf([d("Orders", 1, "2026-10-01"), d("Invoices", 3, "2026-10-02"), d("DeliveryNotes", 2, "2026-10-09")]).furthest)
    .toEqual({ step: "invoiced", entity: "Invoices", docEntry: 3, docNum: 3, at: "2026-10-02" });
  expect(furthestOf([d("Orders", 1, "2026-10-01T00:00:00Z"), d("Orders", 2, "2026-10-05T00:00:00Z")]).furthest)
    .toEqual({ step: "ordered", entity: "Orders", docEntry: 2, docNum: 2, at: "2026-10-05" });
  expect(furthestOf([])).toEqual({ furthest: null, reclamation: null });
});

test("quotationChain: no quotations, no SAP call", async () => {
  const b1 = fake();
  expect((await quotationChain(b1, [])).chains.size).toBe(0);
  expect(b1.sqlCalls).toBe(0);
});

test("quotationChain: the quotations ride in the stored query's parameters, 50 a call", async () => {
  const b1 = fake({ Quotations: Array.from({ length: 60 }, (_, i) => doc(i + 1, "2026-09-01", [{ LineNum: 0 }])) });
  const asked: Record<string, string | number>[] = [];
  const sql = b1.sqlQuery;
  b1.sqlQuery = async (_code?: string, o?: { params?: Record<string, string | number> }) => { asked.push(o!.params!); return sql(); };
  await quotationChain(b1, Array.from({ length: 60 }, (_, i) => ({ quotationId: `Q${i + 1}`, docEntry: i + 1 })));
  expect(b1.sqlCalls).toBe(2);
  expect(Object.values(asked[0]!)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  expect(Object.values(asked[1]!)).toEqual([...Array.from({ length: 10 }, (_, i) => i + 51), ...Array(40).fill(0)]);
});

test("quotationChain: SAP refusing the query fails the walk — there is no other read", async () => {
  await expect(quotationChain(fake(STORE, { refuse: true }), [{ quotationId: "Q1", docEntry: 1 }])).rejects.toThrow("not allowed");
});

test("sqlPairs: HANA's upper-cased columns, SQL's compact dates, a hop newest first", () => {
  const row = (DOCENTRY: number, DOCDATE: string) => ({
    OBJTYPE: "17", DOCENTRY, LINENUM: 0, BASETYPE: 23, BASEENTRY: 1, BASELINE: 0, SHIPDATE: "20261120",
    DOCNUM: DOCENTRY, DOCDATE, DOCSTATUS: "C", CARDCODE: "C1 ", DOCTOTAL: "12.5", CARDNAME: "Fagor ", SLPCODE: 4, DOCCUR: "EUR",
  });
  const p = sqlPairs([row(10, "20261001"), row(11, "2026-10-03T00:00:00Z"), { ...row(12, "2026-10-02"), OBJTYPE: "202" }]);
  expect(p.Orders.map((x) => x.Orders)).toEqual([
    { DocEntry: 11, DocNum: 11, DocDate: "2026-10-03", DocTotal: 12.5, DocumentStatus: "C", CardCode: "C1", CardName: "Fagor", SalesPersonCode: 4, DocCurrency: "EUR" },
    { DocEntry: 10, DocNum: 10, DocDate: "2026-10-01", DocTotal: 12.5, DocumentStatus: "C", CardCode: "C1", CardName: "Fagor", SalesPersonCode: 4, DocCurrency: "EUR" },
  ]);
  expect(p.Orders[0]!["Orders/DocumentLines"]).toEqual({ LineNum: 0, BaseType: 23, BaseEntry: 1, BaseLine: 0, ShipDate: "2026-11-20" });
});

test("quotationChain: DocEntry is per document type — an unrelated delivery 10 never follows order 10", async () => {
  const b1 = fake({
    Quotations: [doc(1, "2026-09-01", [{ LineNum: 0 }])],
    Orders: [doc(10, "2026-10-01", [from(0, 23, 1, 0)])],
    DeliveryNotes: [doc(10, "2026-12-31", [from(0, 17, 77, 0)])],
  });
  expect(names((await quotationChain(b1, [{ quotationId: "Q1", docEntry: 1 }])).chains.get("Q1"))).toEqual(["Orders:10"]);
});

test("quotationChain: a copy of a line the quotation does not have is not followed", async () => {
  const b1 = fake({
    Quotations: [doc(1, "2026-09-01", [{ LineNum: 0 }])],
    Orders: [doc(10, "2026-10-01", [from(0, 23, 1, 5)]), doc(11, "2026-10-02", [from(0, 23, 1, 0)])],
    DeliveryNotes: [doc(20, "2026-10-03", [from(0, 17, 10, 0)])], // order 10's line, itself never credited
  });
  expect(names((await quotationChain(b1, [{ quotationId: "Q1", docEntry: 1 }])).chains.get("Q1"))).toEqual(["Orders:11"]);
});

// Beas (pipelines spec §5.3): a work order position names its sales order by DocNum (BaseType 'K') and
// the order's LineNum in BaseLineNumber2; a reclamation names the order by DocEntry (baseObjType 'O') and
// its LineNum. Read on the Beas transport, credited per line like SAP's.
const BEAS = {
  WorkorderPos: [
    { DocEntry: 501, LineNumber: 10, BaseType: "K", BaseDocEntry: 9010, BaseLineNumber: 3, BaseLineNumber2: 0, DeliveryDate: "2026-12-04T00:00:00Z" }, // order 9010's line 0: quotation 1's (A)
    { DocEntry: 501, LineNumber: 20, BaseType: "K", BaseDocEntry: 9010, BaseLineNumber: 3, BaseLineNumber2: 0, DeliveryDate: "2026-12-01T00:00:00Z" }, // its earlier position
    { DocEntry: 502, LineNumber: 10, BaseType: "K", BaseDocEntry: 9010, BaseLineNumber: 0, BaseLineNumber2: 1, DeliveryDate: null }, // order 9010's line 1: quotation 2's (B)
    // another order, whose DocNum is 10 — our order's DocEntry: never our order's work order
    { DocEntry: 504, LineNumber: 10, BaseType: "K", BaseDocEntry: 10, BaseLineNumber: 0, BaseLineNumber2: 0 },
    { DocEntry: 503, LineNumber: 10, BaseType: " ", BaseDocEntry: 0, BaseLineNumber: 0, BaseLineNumber2: 0 },
  ],
  Workorder: [
    { DocEntry: 501, DocNum: "001501", DocDate: "2026-10-04T00:00Z", CardCode: "C1", Closed: 0 },
    { DocEntry: 502, DocNum: "001502", DocDate: "2026-10-04T00:00Z", CardCode: "C1", Closed: "J" },
  ],
  Reclamation: [
    { id: 7, documentNo: "7", status: 1, baseObjType: "O", baseDocEntry: 10, baseLineNum: 0, cardCode: "C1", reclamationDate: "2026-10-20T00:00Z", finishDate: "" },
    { id: 8, documentNo: "8", status: 10, baseObjType: "O", baseDocEntry: 10, baseLineNum: 0, cardCode: "C1", reclamationDate: "2026-10-10T00:00Z", finishDate: "2026-10-12T00:00Z" },
    { id: 9, documentNo: "9", status: 1, baseObjType: "O", baseDocEntry: 10, baseLineNum: 1, cardCode: "C1", reclamationDate: "2026-10-21T00:00Z", finishDate: "" },
  ],
} as Record<string, Record<string, unknown>[]>;
/** Beas's Service Layer as the test agent answers it: every row, the filter ignored. */
const fakeBeas = (store = BEAS) => {
  const reads: string[] = [];
  return {
    reads,
    readEntitySet: async (set: string, q?: { filter?: string; orderby?: string; top?: number; skip?: number }) => {
      reads.push(`${set}?${q?.filter ?? ""}|${q?.orderby ?? ""}|${q?.top ?? ""}|${q?.skip ?? ""}`);
      return { status: 200, data: { value: store[set] ?? [] }, etag: null };
    },
  };
};
// One order of two quotations' lines: line 0 is quotation 1's, line 1 quotation 2's.
const SAP_FOR_BEAS = {
  Quotations: [doc(1, "2026-09-01", [{ LineNum: 0 }]), doc(2, "2026-09-01", [{ LineNum: 0 }])],
  Orders: [{ ...doc(10, "2026-10-01", [{ ...from(0, 23, 1, 0), ShipDate: "2026-12-10" }, { ...from(1, 23, 2, 0), ShipDate: "2026-12-12" }]), DocNum: 9010 }],
};
const BOTH = [{ quotationId: "A", docEntry: 1 }, { quotationId: "B", docEntry: 2 }];
const ONE = [{ quotationId: "A", docEntry: 1 }];

test("quotationChain with Beas: work orders and reclamations follow the order's lines — A's never move B", async () => {
  const beas = fakeBeas();
  const { chains: r } = await quotationChain(fake(SAP_FOR_BEAS as never), BOTH, { beas: beas as never });
  expect(names(r.get("A"))).toEqual(["Orders:10", "Workorder:501", "Reclamation:7", "Reclamation:8"]);
  expect(names(r.get("B"))).toEqual(["Orders:10", "Workorder:502", "Reclamation:9"]);
  const recl = r.get("A")!.filter((d) => d.entity === "Reclamation");
  expect(recl.map((d) => [d.docNum, d.docStatus, d.docDate.slice(0, 10)])).toEqual([[7, "open", "2026-10-20"], [8, "closed", "2026-10-10"]]);
  expect(r.get("B")!.find((d) => d.entity === "Workorder")?.docStatus).toBe("closed"); // a char flag
  // Each owner's own due: the earliest of its lines (A's two positions), B's order line, none on B's work order.
  const dues = (p: string) => r.get(p)!.filter((d) => d.entity !== "Reclamation").map((d) => `${d.entity}:${d.due ?? "-"}`);
  expect(dues("A")).toEqual(["Orders:2026-12-10", "Workorder:2026-12-01"]);
  expect(dues("B")).toEqual(["Orders:2026-12-12", "Workorder:-"]);
  expect([dueOf(r.get("A")!, "in_production"), dueOf(r.get("B")!, "in_production")]).toEqual(["2026-12-01", "2026-12-12"]);
  expect([dueOf(r.get("A")!, "ordered"), dueOf(r.get("A")!, "delivered")]).toEqual(["2026-12-10", null]);
  // A position names the order by its DocNum, a reclamation by its DocEntry; an order and a page size every time (Beas wants both).
  expect(beas.reads[0]).toStartWith("WorkorderPos?BaseType eq 'K' and (BaseDocEntry eq 9010)|DocEntry|");
  expect(beas.reads.find((x) => x.startsWith("Reclamation"))).toStartWith("Reclamation?baseObjType eq 'O' and (baseDocEntry eq 10)|id|");
  expect(beas.reads.every((x) => x.endsWith("|0"))).toBe(true);
});

test("quotationChain: a Beas failure leaves SAP's documents and says so", async () => {
  let failed = false;
  const beas = { readEntitySet: async () => { throw new Error("503"); } };
  const { chains: r } = await quotationChain(fake(SAP_FOR_BEAS as never), ONE,
    { beas: beas as never, onBeasFailure: () => { failed = true; } });
  expect(names(r.get("A"))).toEqual(["Orders:10"]);
  expect(failed).toBe(true);
});

test("quotationChain without Beas: no Beas read; with Beas but no order: none either", async () => {
  const beas = fakeBeas();
  await quotationChain(fake(SAP_FOR_BEAS as never), ONE);
  expect(beas.reads).toEqual([]);
  await quotationChain(fake({ Quotations: SAP_FOR_BEAS.Quotations } as never), ONE, { beas: beas as never });
  expect(beas.reads).toEqual([]);
});

test("furthestOf: a work order ranks between the order and the delivery; the latest open reclamation apart", () => {
  const d = (entity: ChainDoc["entity"], docEntry: number, docDate: string, docStatus = "bost_Open"): ChainDoc =>
    ({ entity, docEntry, docNum: docEntry, docDate, docTotal: 0, docStatus, cardCode: "C1" });
  expect(furthestOf([d("Orders", 1, "2026-10-01"), d("Workorder", 5, "2026-10-02")]).furthest?.step).toBe("in_production");
  expect(furthestOf([d("Workorder", 5, "2026-10-02"), d("DeliveryNotes", 2, "2026-10-01")]).furthest?.step).toBe("delivered");
  const r = furthestOf([d("Orders", 1, "2026-10-01"), d("Reclamation", 7, "2026-10-20", "open"), d("Reclamation", 8, "2026-10-25", "closed"), d("Reclamation", 6, "2026-10-05", "open")]);
  expect(r.furthest?.step).toBe("ordered");
  expect(r.reclamation?.docEntry).toBe(7);
});
