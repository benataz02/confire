import { expect, test } from "bun:test";
import { checkFields, initialRecord, recordDiff, recordReducer, sameRecord, type RecordState } from "./recordState.ts";
import type { FormField } from "../types.ts";

const edit = (s: RecordState, key: string, v: unknown) => recordReducer(s, { type: "edit", fn: (r) => ({ ...r, [key]: v }) });

test("an always-editing record takes what it saved as its new baseline and goes on editing", () => {
  let s = initialRecord({ name: "A" }, true);
  s = edit(s, "name", "B");
  s = recordReducer(s, { type: "saved", record: s.formData, keepEditing: true });
  expect(s.baseline).toEqual({ name: "B" });
  expect(s.formData).toBe(s.baseline!);
  // A record that edits on demand goes back to display.
  expect(recordReducer(s, { type: "saved", record: s.formData, keepEditing: false }).baseline).toBeNull();
});

test("validate replaces the declared rules", () => {
  const fields: FormField[] = [{ key: "name", required: true, metaEditable: true }];
  const opts = { baseline: null, isNew: true };
  expect(checkFields(undefined, fields, {}, opts).fields).toEqual({ name: "Enter a value." });
  // The declared `required` only draws the asterisk now: the record's own rule is the one answer.
  expect(checkFields(() => ({ fields: { other: "own rule" } }), fields, {}, opts)).toEqual({ fields: { other: "own rule" } });
});

test("the refused count goes up on a refused Save, never on an edit", () => {
  let s = initialRecord({ name: "" }, true);
  s = edit(s, "name", "x");
  expect(s.refused).toBe(0);
  s = recordReducer(s, { type: "saving" });
  s = recordReducer(s, { type: "refused", saveError: "nope" });
  expect(s.refused).toBe(1);
  expect(s.tried).toBe(true);
  s = edit(s, "name", "y");
  expect(s.refused).toBe(1);
  // A reload keeps the count: a page reloaded after a refusal must not re-open the popover.
  expect(recordReducer(s, { type: "load", data: {}, edit: true }).refused).toBe(1);
});

test("a record and its edit's unchanged keys compare by reference, never stringified", () => {
  const lines = [{ toJSON() { throw new Error("stringified"); } }];
  const r = { name: "A", lines };
  expect(sameRecord(r, r)).toBe(true);
  expect(sameRecord(r, { ...r })).toBe(true);
  expect(sameRecord(r, { ...r, name: "B" })).toBe(false);
});

test("sameRecord agrees with the canonical compare: key order, undefined and empty objects", () => {
  expect(sameRecord({ a: { x: 1, y: [1, 2] } }, { a: { y: [1, 2], x: 1 } })).toBe(true);
  expect(sameRecord({ a: 1, b: undefined, c: {} }, { a: 1 })).toBe(true);
  expect(sameRecord({ a: { x: 1 } }, { a: { x: 2 } })).toBe(false);
  expect(sameRecord({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  expect(sameRecord({ a: 1 }, { a: 1, b: 2 })).toBe(false);
});

test("an existing document's lines: each kept line as its LineNum and changed cells, a cleared one null, new ones without empties", () => {
  const fields = { DocumentLines: { Editable: true }, Comments: { Editable: true, Type: "string" } } as never;
  const baseline = { Comments: "a", DocumentLines: [
    { LineNum: 0, ItemCode: "A", Quantity: 1, FreeText: "x" }, { LineNum: 1, ItemCode: "B", Quantity: 2 }, { LineNum: 2, ItemCode: "C", Quantity: 3 },
  ] };
  // Line 1 deleted, line 0's quantity changed and its text cleared, line 2 untouched, one new line.
  const formData = { Comments: null, DocumentLines: [
    { LineNum: 0, ItemCode: "A", Quantity: 5, FreeText: null }, { LineNum: 2, ItemCode: "C", Quantity: 3 }, { ItemCode: "D", Quantity: 1, FreeText: "", "#i": 3 },
  ] };
  expect(recordDiff(formData, baseline, { fields, locked: new Set(), isNew: false })).toEqual({
    Comments: "",
    DocumentLines: [{ LineNum: 0, Quantity: 5, FreeText: null }, { LineNum: 2 }, { ItemCode: "D", Quantity: 1 }],
  });
  // A new document's lines carry no LineNum to keep: empties out, as ever.
  expect(recordDiff({ DocumentLines: [{ ItemCode: "D", Quantity: 1, FreeText: "" }, {}] }, {}, { fields, locked: new Set(), isNew: true }))
    .toEqual({ DocumentLines: [{ ItemCode: "D", Quantity: 1 }] });
  // Unchanged lines are not sent at all.
  expect(recordDiff(baseline, baseline, { fields, locked: new Set(), isNew: false })).toEqual({});
});
