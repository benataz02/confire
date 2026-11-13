import { expect, test } from "bun:test";
import type { ModelDef } from "@confire/config-engine";
import { toRecord, type ModelRow } from "../../features/model/record.ts";
import { starterModel } from "./starterModel.ts";
import { diffLabels, modelChanges, restoreBlock } from "./versionDiff.ts";

const t = (k: string) => k;
const L = diffLabels(t);

function base(): ModelRow {
  const d = starterModel("M", t);
  d.parameters = [
    { key: "width", label: "Width", type: "number", ui: "input", defaultExpr: "100" },
    { key: "height", label: "Height", type: "number", ui: "input" },
  ];
  d.structure.sections[0]!.groups[0]!.params = ["width", "height", "items"];
  d.bom = [{ itemCode: '"A-01"', qty: "1" }, { itemCode: '"B-01"', qty: "1" }];
  return { definition: d, portal: false, portalPricing: "request" };
}
const edit = (r: ModelRow, fn: (d: ModelDef) => void): ModelRow => {
  const definition = structuredClone(r.definition);
  fn(definition);
  return { ...r, definition };
};

test("a changed parameter field is one row with the builder's label", () => {
  const a = base();
  const b = edit(a, (d) => { d.parameters[0]!.defaultExpr = "120"; });
  expect(modelChanges(a, b, L)).toEqual([{
    area: "MODEL_SECTION_PARAMS", item: "Width (width)", field: "MODEL_DEFAULT",
    path: "parameters[].defaultExpr", kind: "changed", before: "100", after: "120",
  }]);
});

test("reordering parameters is one moved row", () => {
  const a = base();
  const b = edit(a, (d) => { d.parameters.reverse(); });
  expect(modelChanges(a, b, L)).toEqual([expect.objectContaining({
    area: "MODEL_SECTION_PARAMS", path: "parameters[]", kind: "moved", before: "width, height", after: "height, width",
  })]);
});

test("an inserted BOM line is added rows for that line only", () => {
  const a = base();
  const b = edit(a, (d) => { d.bom.splice(1, 0, { itemCode: '"NEW-01"', qty: "1" }); });
  const rows = modelChanges(a, b, L);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect(r).toMatchObject({ area: "MODEL_SECTION_OUTPUTS", item: "#2 · NEW-01", kind: "added" });
});

test("an edited BOM line is field rows, not a remove and an add", () => {
  const a = base();
  const b = edit(a, (d) => { d.bom[1]!.qty = "2"; });
  expect(modelChanges(a, b, L)).toEqual([{
    area: "MODEL_SECTION_OUTPUTS", item: "#2 · B-01", field: "MODEL_QTY_PER",
    path: "bom[].qty", kind: "changed", before: "1", after: "2",
  }]);
});

test("jsonb key order, '' vs absent vs null are no change", () => {
  const a = base();
  const reordered = Object.fromEntries(Object.entries(structuredClone(a.definition)).reverse()) as ModelDef;
  reordered.parameters = reordered.parameters.map((p) => Object.fromEntries(Object.entries(p).reverse()) as typeof p);
  reordered.description = "";
  (reordered as Record<string, unknown>).instructions = null;
  expect(modelChanges(a, { ...a, definition: reordered }, L)).toEqual([]);
});

test("a field without a label shows its raw path", () => {
  const a = edit(base(), (d) => { d.visuals = [{ key: "v", kind: "k", inputs: { x: "1" } }]; });
  const b = edit(a, (d) => { d.visuals![0]!.inputs.x = "2"; });
  expect(modelChanges(a, b, L)).toEqual([expect.objectContaining({ field: "visuals[].inputs.x", path: "visuals[].inputs.x", before: "1", after: "2" })]);
});

test("portal columns are diffed under Settings", () => {
  const a = base();
  expect(modelChanges(a, { ...a, portal: true }, L)).toEqual([expect.objectContaining({
    area: "MODEL_SECTION_SETTINGS", path: "portal", field: "MODEL_PORTAL_PUBLISH", kind: "changed", before: "MODEL_NO", after: "MODEL_YES",
  })]);
});

test("a removed parameter is removed rows for each of its fields", () => {
  const a = base();
  const b = edit(a, (d) => {
    d.parameters = d.parameters.filter((p) => p.key !== "height");
    d.structure.sections[0]!.groups[0]!.params = ["width", "items"];
  });
  const rows = modelChanges(a, b, L);
  const height = rows.filter((r) => r.item === "Height (height)");
  expect(height.map((r) => r.path).sort()).toEqual(["parameters[].key", "parameters[].label", "parameters[].type", "parameters[].ui"]);
  for (const r of height) { expect(r.kind).toBe("removed"); expect(r.after).toBeUndefined(); }
  expect(rows).toContainEqual(expect.objectContaining({
    path: "structure.sections[].groups[].params", kind: "changed", before: "width, height, items", after: "width, items",
  }));
});

test("rows follow the builder's field order, whatever order the stored keys are in", () => {
  const a = base();
  // Postgres hands jsonb keys back shortest first: qty before itemCode.
  const b = edit(a, (d) => { d.bom.push({ qty: "3", itemCode: '"C-01"' }); });
  expect(modelChanges(a, b, L).map((r) => r.path)).toEqual(["bom[].itemCode", "bom[].qty"]);
});

test("a rule's kind reads as its type", () => {
  const a = base();
  const b = edit(a, (d) => { d.constraints = [{ kind: "expr", assert: "true", message: "m" }]; });
  expect(modelChanges(a, b, L).find((r) => r.path === "constraints[].kind")?.field).toBe("MODEL_TYPE");
});

test("restore is refused once the model was saved elsewhere after the builder loaded it", () => {
  const loaded = base();
  const newest = edit(loaded, (d) => { d.parameters[0]!.label = "Breadth"; });
  const target = edit(loaded, (d) => { d.pricing.margin = 5; });
  expect(restoreBlock(toRecord(loaded), newest, target)).toBe("stale");
});

test("restore is refused for a version that is the model as loaded, portal columns aside", () => {
  const loaded = base();
  expect(restoreBlock(toRecord(loaded), loaded, { ...loaded, portal: true })).toBe("same");
});

test("restore goes ahead for a different version of an up-to-date builder", () => {
  const loaded = base();
  expect(restoreBlock(toRecord(loaded), loaded, edit(loaded, (d) => { d.pricing.margin = 5; }))).toBeNull();
});

test("the record's own ordering of rules is not mistaken for a save elsewhere", () => {
  // Stored with a combination table before an expression rule; the record puts rules first.
  const stored = edit(base(), (d) => {
    d.constraints = [
      { kind: "table", params: ["width", "height"], rows: [], mode: "allow" },
      { kind: "expr", assert: "true", message: "m" },
    ];
  });
  expect(restoreBlock(toRecord(stored), stored, edit(stored, (d) => { d.pricing.margin = 5; }))).toBeNull();
});
