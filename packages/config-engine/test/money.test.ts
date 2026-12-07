import { describe, expect, test } from "bun:test";
import { computeOutputs } from "../src/output";
import { costBreakdown, pairMoney } from "../src/money";
import type { LineRow, ModelDef, ResolvedLookups } from "../src/model";

// unitCost = 10 (one sheet at 10, no routing), unitPrice = unitCost * 2 = 20. Two lines, 2:1 pieces.
const model: ModelDef = {
  name: "Merged sheet",
  parameters: [],
  structure: { sections: [] },
  computed: [],
  constraints: [],
  bom: [{ itemCode: '"SHEET"', qty: "1" }],
  routing: [],
  pricing: { margin: 50, quoteItemCode: "SHEET-CFG", priceList: 1 },
  batchDefaults: [3],
};

const lookups: ResolvedLookups = { domains: {}, tables: {}, prices: { SHEET: 10 } };
const lines: LineRow[] = [{ ItemCode: "CFG", Quantity: 2 }, { ItemCode: "CFG", Quantity: 1 }];
const candidatesOf = (m: ModelDef) => [{
  perBatch: [3, 6].map((n) => ({ batchQty: n, outputs: computeOutputs(m, lookups, {}, n, { lines }) })),
}];
const breakdown = (m = model, rows = lines, pick: number | null = null) => costBreakdown(candidatesOf(m), pick, [3, 6], rows);

describe("costBreakdown", () => {
  test("prices the first candidate at every batch before a pick, split by quantity", () => {
    const [at3, at6] = breakdown();
    // total price 20 * 3 = 60, split 2:1 -> 40 over 6 pieces and 20 over 3
    expect(at3!.batchQty).toBe(3);
    expect(at3!.lines[0]!.quantity).toBe(6);
    expect(at3!.lines[0]!.unitPrice).toBeCloseTo(40 / 6, 8);
    expect(at3!.lines[1]!.unitPrice).toBeCloseTo(20 / 3, 8);
    expect(at3!.lines[0]!.lineCost).toBeCloseTo(20, 8);
    expect(at3!.price).toBeCloseTo(60, 8);
    expect(at3!.cost).toBeCloseTo(30, 8);
    expect(at3!.margin).toBeCloseTo(0.5, 8);
    expect(at6!.lines[0]!.quantity).toBe(12);
  });

  test("a line that ships nothing gets no figures, and the rest still add up", () => {
    const [m] = breakdown(model, [lines[0]!, { ItemCode: "CFG", Quantity: 0 }, lines[1]!]);
    expect(m!.lines[1]).toBeNull();
    expect(m!.lines.filter(Boolean).reduce((a, r) => a + r!.unitPrice * r!.quantity, 0)).toBeCloseTo(60, 8);
  });

  test("the cost lines say what the money is made of, by description", () => {
    const withOps: ModelDef = {
      ...model,
      bom: [{ itemCode: '"SHEET"', qty: "1", desc: '"Steel sheet"' }],
      routing: [{ resource: "Laser", setupMin: "30", runMinPerUnit: "6", ratePerHour: "60" }],
    };
    const [m] = breakdown(withOps);
    expect(m!.materials).toEqual([{ label: "Steel sheet", amount: 30 }]);
    expect(m!.operations).toEqual([{ label: "Laser", amount: 48 }]);
    expect(m!.cost).toBeCloseTo(78, 8);
    expect(m!.lines.reduce((a, r) => a + (r ? r.lineCost : 0), 0)).toBeCloseTo(78, 8);
  });

  test("an unnamed BOM line falls back to its item code, and repeats merge", () => {
    const twice: ModelDef = { ...model, bom: [{ itemCode: '"SHEET"', qty: "1" }, { itemCode: '"SHEET"', qty: "2" }] };
    expect(breakdown(twice)[0]!.materials).toEqual([{ label: "SHEET", amount: 90 }]);
  });

  test("no candidates means no breakdown at all, not a zero", () => {
    expect(costBreakdown([], null, [3], lines)).toEqual([]);
  });
});

describe("pairMoney", () => {
  test("no lines is the configuration's own price", () => {
    const pm = pairMoney({ unitPrice: 20, unitCost: 10 }, 3, []);
    expect(pm.lines).toEqual([]);
    expect(pm.value).toBe(60);
  });
  test("a sole line ships the batch at the unit price", () => {
    expect(pairMoney({ unitPrice: 20, unitCost: 10 }, 5, [{ Quantity: 50 }]).lines).toEqual([{ index: 0, quantity: 5, cost: 50, unitPrice: 20 }]);
  });
});
