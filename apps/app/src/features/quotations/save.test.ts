import { expect, test } from "bun:test";
import type { ViewLine } from "@confire/db/schema";
import { headerPatch, saveInput } from "./save.ts";

// The quotation page's Save, pure: what it sends, and that every guard comes from the read the edits started on.

const item = (ItemCode: string, Quantity: number, lineNum: number | null = null): ViewLine =>
  ({ kind: "item", lineNum, ItemCode, ItemDescription: ItemCode, Quantity, UnitPrice: lineNum === null ? null : 2, LineTotal: null, code: null });

test("the header: a cleared customer, date or sales employee is null on a draft and left out on a posted quotation", () => {
  const diff = { CardCode: null, DocDueDate: "", SalesPersonCode: null, Comments: "", NumAtCard: "PO-1", DocCurrency: "" };
  expect(headerPatch(diff, {}, false)).toEqual({ CardCode: null, DocDueDate: null, SalesPersonCode: null, Comments: "", NumAtCard: "PO-1" });
  expect(headerPatch(diff, {}, true)).toEqual({ Comments: "", NumAtCard: "PO-1" });
});

test("the header: the value help's code text is a number again; CardName goes with a new customer; other fields stay home", () => {
  expect(headerPatch({ SalesPersonCode: "4", CardCode: "C9", DocTotal: 5, CardName: "x" }, { CardName: "Nine" }, false))
    .toEqual({ SalesPersonCode: 4, CardCode: "C9", CardName: "Nine" });
});

test("a draft's patch guards with the baseline's updatedAt, not a newer read's; lines go only when edited", () => {
  const read = [item("A", 1)];
  const baseline = { updatedAt: "2026-12-07T10:00:00.000Z", lines: read };
  const same = saveInput({ id: "q1", commandId: "c", posted: false }, { NumAtCard: "PO" }, { ...baseline, NumAtCard: "PO" }, baseline);
  expect(same).toEqual({ op: "patch", input: { id: "q1", header: { NumAtCard: "PO" }, expectUpdatedAt: new Date("2026-12-07T10:00:00.000Z") } });
  const edited = saveInput({ id: "q1", commandId: "c", posted: false }, {}, { ...baseline, lines: [read[0]!, item("B", 2)] }, baseline);
  expect(edited.op === "patch" && edited.input.lines).toEqual([
    { kind: "item", ItemCode: "A", ItemDescription: "A", Quantity: 1 }, { kind: "item", ItemCode: "B", ItemDescription: "B", Quantity: 2 },
  ]);
});

test("a reopened quotation's update diffs against the baseline's lines and carries its ETag", () => {
  const read = [item("A", 1, 0), item("B", 1, 1)];
  const baseline = { etag: 'W/"7"', lines: read };
  // The form edited line 0; a newer read (another user's change to line 1) never reaches the diff.
  const s = saveInput({ id: "q1", commandId: "c1", posted: true }, {}, { ...baseline, lines: [{ ...read[0]!, Quantity: 5 } as ViewLine, read[1]!] }, baseline);
  expect(s).toEqual({ op: "update", input: { id: "q1", commandId: "c1", etag: 'W/"7"', lines: [{ lineNum: 0, Quantity: 5 }] } });
});
