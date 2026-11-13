import { expect, test } from "bun:test";
import { modelChanges, starterModel, type Labels, type ModelDef, type ModelSnapshot } from "../src/index";

// The one diff of two model versions (spec 2026-11-13-model-assistant-design.md §2): the builder's
// Versions page passes its words, the assistant none.

const L: Labels = {
  areas: { params: "MODEL_SECTION_PARAMS", outputs: "MODEL_SECTION_OUTPUTS", settings: "MODEL_SECTION_SETTINGS" },
  fields: {
    "parameters[].defaultExpr": "MODEL_DEFAULT",
    "bom[].itemCode": "MODEL_ITEM",
    "bom[].qty": "MODEL_QTY_PER",
    "portal": "MODEL_PORTAL_PUBLISH",
    "constraints[].kind": "MODEL_TYPE",
  },
  yes: "MODEL_YES",
  no: "MODEL_NO",
};

function base(): ModelSnapshot {
  const d = starterModel("M");
  d.parameters = [
    { key: "width", label: "Width", type: "number", ui: "input", defaultExpr: "100" },
    { key: "height", label: "Height", type: "number", ui: "input" },
  ];
  d.structure.sections[0]!.groups[0]!.params = ["width", "height", "items"];
  d.bom = [{ itemCode: '"A-01"', qty: "1" }, { itemCode: '"B-01"', qty: "1" }];
  return { definition: d, portal: false, portalPricing: "request" };
}
const edit = (r: ModelSnapshot, fn: (d: ModelDef) => void): ModelSnapshot => {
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

test("without labels: tab ids, raw paths, true/false", () => {
  const a = base();
  expect(modelChanges(a, edit(a, (d) => { d.parameters[0]!.defaultExpr = "120"; }))).toEqual([{
    area: "params", item: "Width (width)", field: "parameters[].defaultExpr",
    path: "parameters[].defaultExpr", kind: "changed", before: "100", after: "120",
  }]);
  expect(modelChanges(a, { ...a, portal: true })).toEqual([expect.objectContaining({ area: "settings", before: "false", after: "true" })]);
});

test("a version number beside the snapshot is not a change", () => {
  const a = base();
  expect(modelChanges({ ...a, version: 1 } as never, { ...a, version: 2 } as never)).toEqual([]);
});

test("lines: a removed line is removed rows for it alone; an edit next to an insert pairs in order", () => {
  const a = edit(base(), (d) => { d.bom.push({ itemCode: '"C-01"', qty: "1" }); });
  const gone = modelChanges(a, edit(a, (d) => { d.bom.splice(1, 1); }));
  expect(gone.length).toBeGreaterThan(0);
  for (const r of gone) expect(r).toMatchObject({ item: "#2 · B-01", kind: "removed" });
  const both = modelChanges(a, edit(a, (d) => { d.bom[0]!.qty = "5"; d.bom.splice(1, 0, { itemCode: '"N-01"', qty: "1" }); }));
  expect(both.filter((r) => r.kind === "added").every((r) => r.item?.endsWith("N-01"))).toBe(true);
  expect(both).toContainEqual(expect.objectContaining({ path: "bom[].qty", kind: "changed", before: "1", after: "5" }));
});
