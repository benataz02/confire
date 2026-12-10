import { expect, test } from "bun:test";
import { configureTarget, loadForm, saveForm, staleConfigs, tagLines, type FormStore } from "./lines.ts";

const C = "11111111-1111-4111-8111-111111111111";
const D = "22222222-2222-4222-8222-222222222222";
const memory = (): FormStore => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
const MODELS = [{ id: "m1", quoteItemCode: "CFG" }, { id: "m2", quoteItemCode: "OTHER" }];

test("a saved form loads back as it was", () => {
  const store = memory();
  const record = { CardCode: "C1", DocumentLines: [{ ItemCode: "CFG", Quantity: 2, U_CF_Config: C }] };
  saveForm("k", record, store);
  expect(loadForm("k", store)).toEqual(record);
  expect(loadForm("other", store)).toBeNull();
});

test("staleConfigs names a configuration whose line quantity moved, not one whose only change is a price", () => {
  const views = new Map([[C, { lines: [{ ItemCode: "CFG", Quantity: 5 }] }], [D, { lines: [{ ItemCode: "CFG", Quantity: 1 }] }]]);
  const lines = [
    { ItemCode: "CFG", Quantity: 6, U_CF_Config: C },
    { ItemCode: "CFG", Quantity: 1, U_CF_Config: D, UnitPrice: 99, U_CF_CalcPrice: 7 },
    { ItemCode: "CFG", Quantity: 10, U_CF_Config: D, LineType: "dlt_Alternative" },
  ];
  expect(staleConfigs(lines, views)).toEqual([C]);
  // the view's copy in jsonb's key order, the form's in the grid's: the same lines
  const jsonb = new Map([[C, { lines: [{ Width1: 120, ItemCode: "CFG", Quantity: 5 }] }]]);
  expect(staleConfigs([{ ItemCode: "CFG", Quantity: 5, Width1: 120, U_CF_Config: C }], jsonb)).toEqual([]);
});

test("Configure: nothing picked asks for a model; one configured line opens it", () => {
  const lines = [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: C }, { ItemCode: "BI-120", Quantity: 1 }];
  expect(configureTarget(lines, [], MODELS)).toEqual({ kind: "pick" });
  expect(configureTarget(lines, [0], MODELS)).toEqual({ kind: "open", configId: C });
});

test("Configure: lines of one model's item join its one configuration, or make a new one", () => {
  const lines = [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: C }, { ItemCode: "cfg", Quantity: 2 }, { ItemCode: "CFG", Quantity: 3 }];
  expect(configureTarget(lines, [0, 1], MODELS)).toEqual({ kind: "join", configId: C, modelId: "m1", positions: [0, 1] });
  expect(configureTarget(lines, [1, 2], MODELS)).toEqual({ kind: "new", modelId: "m1", positions: [1, 2] });
  expect(tagLines(lines, [1, 2], D).map((l) => l.U_CF_Config)).toEqual([C, D, D]);
});

test("Configure refuses a plain item, two models, two configurations and an alternative line", () => {
  const lines = [
    { ItemCode: "CFG", Quantity: 1, U_CF_Config: C }, { ItemCode: "CFG", Quantity: 1, U_CF_Config: D },
    { ItemCode: "BI-120", Quantity: 1 }, { ItemCode: "OTHER", Quantity: 1 },
    { ItemCode: "CFG", Quantity: 10, U_CF_Config: C, LineType: "dlt_Alternative" },
  ];
  expect(configureTarget(lines, [0, 2], MODELS)).toEqual({ kind: "refused", reason: "UI_CONFIGURE_PLAIN_ITEM" });
  expect(configureTarget(lines, [0, 3], MODELS)).toEqual({ kind: "refused", reason: "UI_CONFIGURE_TWO_MODELS" });
  expect(configureTarget(lines, [0, 1], MODELS)).toEqual({ kind: "refused", reason: "UI_CONFIGURE_TWO_CONFIGS" });
  expect(configureTarget(lines, [4], MODELS)).toEqual({ kind: "refused", reason: "UI_CONFIGURE_ALTERNATIVE" });
});
