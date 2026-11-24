import { expect, test } from "bun:test";
import { B1Error, type CrossJoinSpec } from "@confire/b1";
import { furthestOf, lineChain, lineOwners, type ChainDoc } from "../src/doc-chain.ts";

// The per-line walk: a quotation's lines say whose they are (U_CF_Config), and every later document
// is credited to a configuration only through a line whose BaseType/BaseEntry/BaseLine points at a
// line already credited to it.

type Line = { LineNum: number; BaseType?: number; BaseEntry?: number; BaseLine?: number; U_CF_Config?: string | null };
const doc = (DocEntry: number, DocDate: string, lines: Line[]) => ({
  DocEntry, DocNum: DocEntry, DocDate, DocTotal: 0, DocumentStatus: "bost_Open", CardCode: "C1", DocumentLines: lines,
});
/** a line copied from (type, entry, line) */
const from = (LineNum: number, BaseType: number, BaseEntry: number, BaseLine: number): Line => ({ LineNum, BaseType, BaseEntry, BaseLine });

const STORE: Record<string, ReturnType<typeof doc>[]> = {
  Quotations: [
    // a merged quotation: line 0 is A's, line 1 is B's
    doc(1, "2026-09-01", [{ LineNum: 0, U_CF_Config: "A" }, { LineNum: 1, U_CF_Config: "B" }]),
    // posted before the line tag existed: whoever names it owns its lines
    doc(2, "2026-09-02", [{ LineNum: 0, U_CF_Config: null }, { LineNum: 1 }]),
    // B's line on a quotation only A names (B was re-quoted elsewhere): nobody's
    doc(3, "2026-09-03", [{ LineNum: 0, U_CF_Config: "B" }]),
  ],
  Orders: [
    doc(10, "2026-10-01", [from(0, 23, 1, 0)]), // A's line only
    doc(11, "2026-10-02", [from(0, 23, 2, 1)]),
    doc(12, "2026-10-03", [from(0, 23, 3, 0)]),
    doc(19, "2026-10-09", [from(0, 23, 99, 0)]), // a quotation never asked for
  ],
  DeliveryNotes: [doc(20, "2026-10-05", [from(0, 17, 10, 0)])],
  Invoices: [doc(30, "2026-10-07", [from(0, 15, 20, 0)]), doc(31, "2026-10-08", [from(0, 17, 11, 0)])],
};

/** Answers as mock-agent's /cross-join does: every document of the lead entity paired with each of its
 *  lines, the $filter ignored — so attribution, not the filter, has to keep strangers out. */
const fake = (store = STORE) => {
  let calls = 0;
  return {
    get calls() { return calls; },
    crossJoin: async (spec: CrossJoinSpec) => {
      calls++;
      const lead = spec.entities[0]!;
      const value = (store[lead] ?? []).flatMap((d) => d.DocumentLines.map((l) => ({ [lead]: d, [`${lead}/DocumentLines`]: l })));
      return { status: 200, data: { value } };
    },
  };
};

const names = (docs: ChainDoc[] | undefined) => (docs ?? []).map((d) => `${d.entity}:${d.docEntry}`);

test("lineChain: only the configuration whose lines were copied gets the documents", async () => {
  const r = await lineChain(fake(), [{ docEntry: 1, projects: ["A", "B"] }, { docEntry: 2, projects: ["C"] }, { docEntry: 3, projects: ["A"] }]);
  expect(names(r.get("A")?.get(1))).toEqual(["Orders:10", "DeliveryNotes:20", "Invoices:30"]);
  expect(names(r.get("B")?.get(1))).toEqual([]);
  expect(names(r.get("C")?.get(2))).toEqual(["Orders:11", "Invoices:31"]);
  expect(names(r.get("A")?.get(3))).toEqual([]); // B's tag on a quotation only A names: nobody's
  expect(r.get("B")?.get(3)).toBeUndefined();
});

test("lineOwners: a tag is its project's when asked for; no tag is everyone's who names it", () => {
  expect(lineOwners("A", ["A", "B"])).toEqual(["A"]);
  expect(lineOwners("Z", ["A", "B"])).toEqual([]);
  expect(lineOwners(null, ["A", "B"])).toEqual(["A", "B"]);
  expect(lineOwners("", ["C"])).toEqual(["C"]);
  expect(lineOwners(undefined, ["C"])).toEqual(["C"]);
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

test("lineChain: no quotations, no SAP call", async () => {
  const b1 = fake();
  expect((await lineChain(b1, [])).size).toBe(0);
  expect(b1.calls).toBe(0);
});

test("lineChain: four crossjoins for one chunk — the quotations' lines, orders, deliveries, invoices", async () => {
  const b1 = fake();
  await lineChain(b1, [{ docEntry: 1, projects: ["A"] }]);
  expect(b1.calls).toBe(4);
});

test("lineChain: DocEntry is per document type — an unrelated delivery 10 never follows order 10", async () => {
  const b1 = fake({
    Quotations: [doc(1, "2026-09-01", [{ LineNum: 0, U_CF_Config: "A" }])],
    Orders: [doc(10, "2026-10-01", [from(0, 23, 1, 0)])],
    DeliveryNotes: [doc(10, "2026-12-31", [from(0, 17, 77, 0)])],
  });
  expect(names((await lineChain(b1, [{ docEntry: 1, projects: ["A"] }])).get("A")?.get(1))).toEqual(["Orders:10"]);
});

test("lineChain: a line of the right document but another line number is not followed", async () => {
  const b1 = fake({
    Quotations: [doc(1, "2026-09-01", [{ LineNum: 0, U_CF_Config: "A" }, { LineNum: 1, U_CF_Config: "B" }])],
    Orders: [doc(10, "2026-10-01", [from(0, 23, 1, 1)]), doc(11, "2026-10-02", [from(0, 23, 1, 0), from(1, 23, 1, 1)])],
    DeliveryNotes: [doc(20, "2026-10-03", [from(0, 17, 11, 1)])], // order 11's B line
  });
  const r = await lineChain(b1, [{ docEntry: 1, projects: ["A", "B"] }]);
  expect(names(r.get("A")?.get(1))).toEqual(["Orders:11"]);
  expect(names(r.get("B")?.get(1))).toEqual(["Orders:10", "Orders:11", "DeliveryNotes:20"]);
});

test("lineChain: a company without the line UDF yet (B1 refuses the field) reads every line as untagged", async () => {
  const b1 = fake({
    Quotations: [doc(1, "2026-09-01", [{ LineNum: 0 }, { LineNum: 1 }])],
    Orders: [doc(10, "2026-10-01", [from(0, 23, 1, 1)])],
  });
  const strict = {
    crossJoin: async (spec: CrossJoinSpec) => {
      if (spec.expand?.some((e) => e.select?.includes("U_CF_Config")))
        throw new B1Error(400, -1000, "Property 'U_CF_Config' of 'DocumentLine' is invalid");
      return b1.crossJoin(spec);
    },
  };
  expect(names((await lineChain(strict, [{ docEntry: 1, projects: ["A"] }])).get("A")?.get(1))).toEqual(["Orders:10"]);
});

// Beas (pipelines spec §5.3): a work order position names its sales order by DocEntry (BaseType 'K') and
// the order's LineNum in BaseLineNumber2; a reclamation names the order by DocEntry (baseObjType 'O') and
// its LineNum. Read on the Beas transport, credited per line like SAP's.
const BEAS = {
  WorkorderPos: [
    { DocEntry: 501, LineNumber: 10, BaseType: "K", BaseDocEntry: 10, BaseLineNumber: 3, BaseLineNumber2: 0 }, // order 10's line 0: A's
    { DocEntry: 502, LineNumber: 10, BaseType: "K", BaseDocEntry: 10, BaseLineNumber: 0, BaseLineNumber2: 1 }, // order 10's line 1: B's
    // another order whose DocNum is 10 (another series): never order 10's work order
    { DocEntry: 504, LineNumber: 10, BaseType: "K", BaseDocEntry: 9010, BaseLineNumber: 0, BaseLineNumber2: 0 },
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
const SAP_FOR_BEAS = {
  Quotations: [doc(1, "2026-09-01", [{ LineNum: 0, U_CF_Config: "A" }, { LineNum: 1, U_CF_Config: "B" }])],
  Orders: [{ ...doc(10, "2026-10-01", [from(0, 23, 1, 0), from(1, 23, 1, 1)]), DocNum: 9010 }],
};

test("lineChain with Beas: work orders and reclamations follow the order's lines — A's never move B", async () => {
  const beas = fakeBeas();
  const r = await lineChain(fake(SAP_FOR_BEAS as never), [{ docEntry: 1, projects: ["A", "B"] }], { beas: beas as never });
  expect(names(r.get("A")?.get(1))).toEqual(["Orders:10", "Workorder:501", "Reclamation:7", "Reclamation:8"]);
  expect(names(r.get("B")?.get(1))).toEqual(["Orders:10", "Workorder:502", "Reclamation:9"]);
  const recl = r.get("A")!.get(1)!.filter((d) => d.entity === "Reclamation");
  expect(recl.map((d) => [d.docNum, d.docStatus, d.docDate.slice(0, 10)])).toEqual([[7, "open", "2026-10-20"], [8, "closed", "2026-10-10"]]);
  expect(r.get("B")!.get(1)!.find((d) => d.entity === "Workorder")?.docStatus).toBe("closed"); // a char flag
  // Both name the order by its DocEntry; an order and a page size every time (Beas wants both).
  expect(beas.reads[0]).toStartWith("WorkorderPos?BaseType eq 'K' and (BaseDocEntry eq 10)|DocEntry|");
  expect(beas.reads.find((x) => x.startsWith("Reclamation"))).toStartWith("Reclamation?baseObjType eq 'O' and (baseDocEntry eq 10)|id|");
  expect(beas.reads.every((x) => x.endsWith("|0"))).toBe(true);
});

test("lineChain: a Beas failure leaves SAP's documents and says so", async () => {
  let failed = false;
  const beas = { readEntitySet: async () => { throw new Error("503"); } };
  const r = await lineChain(fake(SAP_FOR_BEAS as never), [{ docEntry: 1, projects: ["A"] }],
    { beas: beas as never, onBeasFailure: () => { failed = true; } });
  expect(names(r.get("A")?.get(1))).toEqual(["Orders:10"]);
  expect(failed).toBe(true);
});

test("lineChain without Beas: no Beas read; with Beas but no order: none either", async () => {
  const beas = fakeBeas();
  await lineChain(fake(SAP_FOR_BEAS as never), [{ docEntry: 1, projects: ["A"] }]);
  expect(beas.reads).toEqual([]);
  await lineChain(fake({ Quotations: SAP_FOR_BEAS.Quotations } as never), [{ docEntry: 1, projects: ["A"] }], { beas: beas as never });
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
