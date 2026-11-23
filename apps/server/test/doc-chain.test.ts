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
