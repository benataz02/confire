import { expect, test } from "bun:test";
import { modelChanges, type ModelDef } from "@confire/config-engine";
import { toRecord, type ModelRow } from "../../features/model/record.ts";
import { localStarter } from "./starterModel.ts";
import { diffLabels, restoreBlock } from "./versionDiff.ts";

const t = (k: string) => k;
const L = diffLabels(t);
/** The builder's record as loaded, no edits since. */
const rec = (r: ModelRow, dirty = false) => ({ dirty, baseline: toRecord(r), formData: toRecord(r) });

function base(): ModelRow {
  const d = localStarter("M", t);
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

test("diffLabels lends the builder's words and field order to the engine's diff", () => {
  const a = base();
  const b = edit(a, (d) => { d.parameters[0]!.defaultExpr = "120"; d.bom.push({ qty: "3", itemCode: '"C-01"' }); });
  expect(modelChanges(a, b, L).map((r) => [r.area, r.field])).toEqual([
    ["MODEL_SECTION_PARAMS", "MODEL_DEFAULT"], ["MODEL_SECTION_OUTPUTS", "MODEL_ITEM"], ["MODEL_SECTION_OUTPUTS", "MODEL_QTY_PER"],
  ]);
});

test("restore is refused once the model was saved elsewhere after the builder loaded it", () => {
  const loaded = base();
  const newest = edit(loaded, (d) => { d.parameters[0]!.label = "Breadth"; });
  const target = edit(loaded, (d) => { d.pricing.margin = 5; });
  expect(restoreBlock(rec(loaded), newest, target)).toBe("stale");
});

test("restore is refused for a version that is the model as loaded, portal columns aside", () => {
  const loaded = base();
  expect(restoreBlock(rec(loaded), loaded, { ...loaded, portal: true })).toBe("same");
});

test("restore goes ahead for a different version of an up-to-date builder", () => {
  const loaded = base();
  expect(restoreBlock(rec(loaded), loaded, edit(loaded, (d) => { d.pricing.margin = 5; }))).toBeNull();
});

test("the record's own ordering of rules is not mistaken for a save elsewhere", () => {
  // Stored with a combination table before an expression rule; the record puts rules first.
  const stored = edit(base(), (d) => {
    d.constraints = [
      { kind: "table", params: ["width", "height"], rows: [], mode: "allow" },
      { kind: "expr", assert: "true", message: "m" },
    ];
  });
  expect(restoreBlock(rec(stored), stored, edit(stored, (d) => { d.pricing.margin = 5; }))).toBeNull();
});

test("restore is refused over unsaved edits", () => {
  const loaded = base();
  expect(restoreBlock(rec(loaded, true), loaded, edit(loaded, (d) => { d.pricing.margin = 5; }))).toBe("dirty");
});
