import { expect, test } from "bun:test";
import { applyModelPatch, starterModel } from "@confire/config-engine";
import { conflicts, modelAction, takeQueued, targetOf } from "./modelBridge.ts";

test("an applied model_edit is a patch for its model; a refused one is nothing", () => {
  const patch = { name: "X" };
  expect(modelAction("model_edit", { patch }, { applied: true, modelId: "m1", open: [] })).toEqual({ target: "m1", run: "apply", patch });
  expect(modelAction("model_edit", { patch }, { error: "Not applied" })).toBeNull();
  expect(modelAction("model_edit", { patch }, undefined)).toBeNull();
  expect(modelAction("model_restore", {}, { restore: { modelId: "m1", version: 3 }, issues: [] })).toEqual({ target: "m1", run: "restore", version: 3 });
  expect(modelAction("model_get", {}, {})).toBeNull();
});

test("the queue hands a builder only its own actions, in order", () => {
  const q = [{ target: "a", n: 1 }, { target: "b", n: 2 }, { target: "a", n: 3 }];
  expect(takeQueued(q, "a")).toEqual([[{ target: "a", n: 1 }, { target: "a", n: 3 }], [{ target: "b", n: 2 }]]);
  expect(targetOf({ id: null })).toBe("new");
  expect(targetOf({ id: "m1" })).toBe("m1");
});

/** A base with two placed parameters, as a builder would hold it. */
function two() {
  const base = starterModel("M");
  return applyModelPatch(base, {
    parameters: { upsert: [{ key: "mine", label: "Mine", type: "number", ui: "input" }, { key: "theirs", label: "Theirs", type: "number", ui: "input" }] },
    structure: { sections: [{ ...base.structure.sections[0]!, groups: [{ key: "g", title: "", params: ["mine", "theirs"] }, ...base.structure.sections[0]!.groups] }] },
  });
}

test("a patch over the admin's edit to another item applies and keeps it", () => {
  const sent = two();
  const admin = structuredClone(sent);
  admin.parameters[0]!.label = "Mine!";
  const patch = { parameters: { upsert: [{ ...sent.parameters[1]!, defaultExpr: "5" }] } };
  expect(conflicts(sent, admin, patch)).toEqual([]);
  const out = applyModelPatch(admin, patch);
  expect(out.parameters.map((p) => [p.key, p.label, p.defaultExpr])).toEqual([["mine", "Mine!", undefined], ["theirs", "Theirs", "5"]]);
});

test("an edit the admin made meanwhile to what the patch writes is a conflict, never overwritten", () => {
  const sent = two();
  const regrouped = structuredClone(sent);
  regrouped.structure.sections[0]!.groups.unshift({ key: "new", title: "", params: [] });
  const withStructure = { name: "X", structure: sent.structure };
  expect(conflicts(sent, regrouped, withStructure)).toEqual(["structure"]);
  expect(conflicts(sent, { ...sent, description: "d" }, withStructure)).toEqual([]);
  const relabelled = structuredClone(sent);
  relabelled.parameters[1]!.label = "Theirs!";
  expect(conflicts(sent, relabelled, { parameters: { upsert: [{ ...sent.parameters[1]!, defaultExpr: "5" }] } })).toEqual(["parameters.theirs"]);
  expect(conflicts(sent, relabelled, { parameters: { remove: ["theirs"] } })).toEqual(["parameters.theirs"]);
});
