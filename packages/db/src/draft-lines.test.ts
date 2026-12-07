import { expect, test } from "bun:test";
import { engineBatches, engineRows, priceLines, regularOf, seedExtras, type PricedConfig } from "./draft-lines.ts";
import type { DocLine } from "./schema/quotation.ts";

const C = "11111111-1111-4111-8111-111111111111";
const D = "22222222-2222-4222-8222-222222222222";
const cand = (unitPrice: number, batches: number[]) => ({ perBatch: batches.map((batchQty) => ({ batchQty, unitPrice, unitCost: unitPrice / 2 })) });
const cfg = (o: Partial<PricedConfig> = {}): PricedConfig => ({ id: C, candidates: [cand(2, [50, 10, 100])], pick: null, batches: [10, 100], ...o });
const price = (lines: DocLine[], c: PricedConfig) => priceLines(lines, c);
const row = (l: DocLine) => [l.ItemCode, l.Quantity, l.UnitPrice, l.U_CF_CalcPrice, l.LineType ?? "dlt_Regular"];

test("one line: its quantity is the batch, extras are alternatives at those quantities", () => {
  const out = price([{ ItemCode: "CFG", Quantity: 50, U_CF_Config: C }], cfg());
  expect(out.map((l) => [l.Quantity, l.UnitPrice, l.U_CF_CalcPrice, l.LineType ?? "dlt_Regular"])).toEqual([
    [50, 2, 2, "dlt_Regular"], [10, 2, 2, "dlt_Alternative"], [100, 2, 2, "dlt_Alternative"]]);
  expect(out.every((l) => l.U_CF_Config === C)).toBe(true);
});

test("several lines: extras multiply each line's quantity", () => {
  // batches [1, 5]: the unit price per piece is 2 / 4 (4 pieces per set)
  const out = price([{ ItemCode: "CFG", Quantity: 3, U_CF_Config: C }, { ItemCode: "CFG", Quantity: 1, U_CF_Config: C }],
    cfg({ candidates: [cand(2, [1, 5])], batches: [5] }));
  expect(out.map((l) => [l.Quantity, l.LineType ?? "dlt_Regular"])).toEqual([[3, "dlt_Regular"], [1, "dlt_Regular"], [15, "dlt_Alternative"], [5, "dlt_Alternative"]]);
  expect(out[0]!.UnitPrice).toBeCloseTo(0.5, 10);
  expect(out[2]!.UnitPrice).toBeCloseTo(0.5, 10);
});

test("a typed UnitPrice survives, U_CF_CalcPrice moves", () => {
  const [l] = price([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 99, U_CF_CalcPrice: 80 }], cfg({ candidates: [cand(70, [5])], batches: [] }));
  expect([l!.UnitPrice, l!.U_CF_CalcPrice]).toEqual([99, 70]);
});

test("a UnitPrice equal to the previous calculated price follows the new one", () => {
  const [l] = price([{ ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 80, U_CF_CalcPrice: 80 }], cfg({ candidates: [cand(70, [5])], batches: [] }));
  expect([l!.UnitPrice, l!.U_CF_CalcPrice]).toEqual([70, 70]);
});

test("a price typed on an alternative is replaced", () => {
  const lines: DocLine[] = [
    { ItemCode: "CFG", Quantity: 50, U_CF_Config: C },
    { ItemCode: "CFG", Quantity: 10, U_CF_Config: C, UnitPrice: 1, U_CF_CalcPrice: 2, LineType: "dlt_Alternative" },
  ];
  const out = price(lines, cfg({ batches: [10] }));
  expect(out.map(row)).toEqual([["CFG", 50, 2, 2, "dlt_Regular"], ["CFG", 10, 2, 2, "dlt_Alternative"]]);
});

test("several candidates and no pick clear the prices and the alternatives", () => {
  const lines: DocLine[] = [
    { ItemCode: "CFG", Quantity: 50, U_CF_Config: C, UnitPrice: 2, U_CF_CalcPrice: 2 },
    { ItemCode: "CFG", Quantity: 10, U_CF_Config: C, UnitPrice: 2, U_CF_CalcPrice: 2, LineType: "dlt_Alternative" },
    { ItemCode: "CFG", Quantity: 7, U_CF_Config: C, UnitPrice: 9, U_CF_CalcPrice: 2 },
  ];
  const out = price(lines, cfg({ candidates: [cand(2, [50]), cand(3, [50])] }));
  expect(out.map(row)).toEqual([["CFG", 50, undefined, undefined, "dlt_Regular"], ["CFG", 7, 9, undefined, "dlt_Regular"]]);
  // the pick prices it
  expect(price(lines.slice(0, 1), cfg({ candidates: [cand(2, [50]), cand(3, [50])], pick: 1, batches: [] }))[0]!.UnitPrice).toBe(3);
});

test("alternatives go right after the configuration's last regular line", () => {
  const out = price([
    { ItemCode: "CFG", Quantity: 1, U_CF_Config: C }, { ItemCode: "PLAIN", Quantity: 1 },
    { ItemCode: "CFG", Quantity: 1, U_CF_Config: C }, { ItemCode: "PLAIN2", Quantity: 1 },
  ], cfg({ candidates: [cand(2, [1, 5])], batches: [5] }));
  expect(out.map((l) => `${l.ItemCode}${l.LineType ? "*" : ""}`)).toEqual(["CFG", "PLAIN", "CFG", "CFG*", "CFG*", "PLAIN2"]);
});

test("other lines are untouched", () => {
  const out = price([{ ItemCode: "PLAIN", Quantity: 2, UnitPrice: 7 }, { ItemCode: "CFG", Quantity: 1, U_CF_Config: D }], cfg());
  expect(out).toEqual([{ ItemCode: "PLAIN", Quantity: 2, UnitPrice: 7 }, { ItemCode: "CFG", Quantity: 1, U_CF_Config: D }]);
});

test("seedExtras drops the regular batch and duplicates", () => expect(seedExtras([1, 10, 10, 100], 10)).toEqual([1, 100]));

test("engine rows leave the prices, the tag and what SAP derives out", () => {
  expect(engineRows([{ ItemCode: "CFG", Quantity: 2, UnitPrice: 5, U_CF_CalcPrice: 5, U_CF_Config: C, LineNum: 0, Lengh1: 12, LineTotal: 10 }]))
    .toEqual([{ ItemCode: "CFG", Quantity: 2, Lengh1: 12 }]);
});

test("engine batches: one line's quantity, else multipliers", () => {
  expect(engineBatches([{ Quantity: 50 }], [10])).toEqual([50, 10]);
  expect(engineBatches([{ Quantity: 3 }, { Quantity: 1 }], [5])).toEqual([1, 5]);
  expect(engineBatches([], [5])).toEqual([5]);
  expect(engineBatches([{ Quantity: 10 }], [10, 100])).toEqual([10, 100]);
});

test("regularOf keeps a configuration's own regular lines in order", () => {
  const lines: DocLine[] = [{ ItemCode: "A", Quantity: 1, U_CF_Config: C }, { ItemCode: "B", Quantity: 1, U_CF_Config: C, LineType: "dlt_Alternative" }, { ItemCode: "C", Quantity: 1, U_CF_Config: D }];
  expect(regularOf(lines, C).map((l) => l.ItemCode)).toEqual(["A"]);
});
