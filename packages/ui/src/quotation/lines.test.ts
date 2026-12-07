import { expect, test } from "bun:test";
import type { ViewLine } from "@confire/db/schema";
import { dropTarget, editableLines, lineEdits, lineInvalid, moveLine, viewLine, withLine } from "./lines.ts";

const ID = "8f1d3c2e-1b4a-4c7e-9a7b-2f6d5e4c3b2a";
const ID2 = "9a2e4d3f-2c5b-4d8f-8b8c-3a7e6f5d4c3b";
const M = "1c2b3a4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const item = (ItemCode: string, Quantity = 1, lineNum: number | null = null): ViewLine =>
  ({ kind: "item", lineNum, ItemCode, ItemDescription: ItemCode, Quantity, UnitPrice: null, LineTotal: null, code: null });
const block = (configId: string): ViewLine =>
  ({ kind: "block", configId, name: "Fagor", modelId: M, calculated: true, lines: [], issue: null });

test("a view goes back to draft lines with blocks as placeholders", () => {
  expect(editableLines([
    { kind: "item", lineNum: null, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, UnitPrice: null, LineTotal: null, code: null },
    { kind: "block", configId: ID, name: "Fagor", modelId: M, calculated: true, lines: [], issue: null },
  ])).toEqual([{ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }, { kind: "block", configId: ID }]);
});

test("a typed price and a new item's code stay; a new item has no ItemCode", () => {
  expect(editableLines([
    { ...item("BI-120", 2), UnitPrice: 1.2, LineTotal: 2.4 },
    { kind: "new", lineNum: null, ItemCode: null, ItemDescription: "Soporte", Quantity: 50, UnitPrice: null, LineTotal: null, code: "SOP-1" },
    { kind: "new", lineNum: null, ItemCode: null, ItemDescription: "Otro", Quantity: 1, UnitPrice: null, LineTotal: null, code: null },
  ])).toEqual([
    { kind: "item", ItemCode: "BI-120", ItemDescription: "BI-120", Quantity: 2, UnitPrice: 1.2 },
    { kind: "new", ItemDescription: "Soporte", Quantity: 50, code: "SOP-1" },
    { kind: "new", ItemDescription: "Otro", Quantity: 1 },
  ]);
});

test("moving a line keeps every block once", () => {
  const lines = [item("A"), block(ID), block(ID2)];
  for (const [from, to] of [[0, 2], [2, 0], [1, 1], [0, 5], [-1, 0]] as const) {
    const moved = moveLine(lines, from, to);
    expect(moved).toHaveLength(3);
    expect(new Set(moved)).toEqual(new Set(lines));
  }
  expect(moveLine(lines, 0, 2)).toEqual([block(ID), block(ID2), item("A")]);
  expect(moveLine(lines, 2, 0)).toEqual([block(ID2), item("A"), block(ID)]);
});

test("withLine appends, or inserts at a position", () => {
  const lines = [item("A"), item("B")];
  expect(withLine(lines, item("C")).map((l) => (l as { ItemCode: string }).ItemCode)).toEqual(["A", "B", "C"]);
  expect(withLine(lines, item("C"), 1).map((l) => (l as { ItemCode: string }).ItemCode)).toEqual(["A", "C", "B"]);
  expect(lines).toHaveLength(2);
});

test("a new plain line in the view's shape: nothing priced yet, not in SAP", () => {
  expect(viewLine({ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 3 })).toEqual({
    kind: "item", lineNum: null, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 3, UnitPrice: null, LineTotal: null, code: null,
  });
  expect(viewLine({ kind: "new", ItemDescription: "Soporte", Quantity: 5, code: "S1", UnitPrice: 4 })).toEqual({
    kind: "new", lineNum: null, ItemCode: null, ItemDescription: "Soporte", Quantity: 5, UnitPrice: 4, LineTotal: null, code: "S1",
  });
});

test("a reopened quotation's edits: changed SAP lines by LineNum, new plain lines added, blocks never", () => {
  const read: ViewLine[] = [
    { ...item("A", 1, 0), UnitPrice: 5, LineTotal: 5 },
    { ...item("B", 2, 1), UnitPrice: 3, LineTotal: 6 },
    block(ID),
  ];
  const edited: ViewLine[] = [
    { ...read[0]!, Quantity: 4, LineTotal: null },
    read[1]!,
    read[2]!,
    viewLine({ kind: "new", ItemDescription: "Soporte", Quantity: 5 }),
    block(ID2),
  ];
  expect(lineEdits(read, edited)).toEqual({
    lines: [{ lineNum: 0, Quantity: 4 }],
    add: [{ kind: "new", ItemDescription: "Soporte", Quantity: 5 }],
  });
  expect(lineEdits(read, read)).toEqual({ lines: [], add: [] });
});

// UI5's keyboard move (Ctrl+Down) aims at the next row, After; for a block's header that row is its own first
// line, which stands for the block itself. A drop resolves through dropTarget, then moveLine.
test("a block moves down and up past a plain line and past another block", () => {
  const A = item("A"), C = item("C"), B1 = block(ID), B2 = block(ID2);
  const lines = [A, B1, C, B2];
  const drop = (ls: ViewLine[], from: number, dst: number, after: boolean) => moveLine(ls, from, dropTarget(from, dst, after, true));
  // Down past a plain line: the target is the block's own first line.
  const down1 = drop(lines, 1, 1, true);
  expect(down1).toEqual([A, C, B1, B2]);
  // Down past another block: its own first line again (or the other block's header, After).
  expect(drop(down1, 2, 2, true)).toEqual([A, C, B2, B1]);
  expect(drop(down1, 2, 3, true)).toEqual([A, C, B2, B1]);
  // Up past another block: the row above is that block's last line, Before: before the block whole.
  expect(drop([A, C, B2, B1], 3, 2, false)).toEqual([A, C, B1, B2]);
  // Up past a plain line.
  expect(drop(down1, 2, 1, false)).toEqual(lines);
  // A drop on the block's own line, Before, is no move.
  expect(drop(lines, 1, 1, false)).toEqual(lines);
  // At the list's end a move down stays put; a drop after the last row lands last.
  expect(drop(lines, 3, 3, true)).toEqual(lines);
  expect(drop(lines, 0, 3, true)).toEqual([B1, C, B2, A]);
});

test("a mouse drop on a line's own rows is no move", () => {
  const A = item("A"), C = item("C"), B1 = block(ID);
  const lines = [A, B1, C];
  for (const after of [false, true]) {
    expect(moveLine(lines, 1, dropTarget(1, 1, after))).toEqual(lines);
    expect(moveLine(lines, 0, dropTarget(0, 0, after))).toEqual(lines);
  }
});

test("a line the form flags blocks the save: no quantity, no description, a SAP line's cleared price", () => {
  const ok = viewLine({ kind: "item", ItemCode: "A", ItemDescription: "A", Quantity: 2 });
  expect(lineInvalid(ok)).toBe(false);
  expect(lineInvalid({ ...ok, Quantity: Number.NaN })).toBe(true);
  expect(lineInvalid({ ...ok, Quantity: 0 })).toBe(true);
  expect(lineInvalid(viewLine({ kind: "new", ItemDescription: " ", Quantity: 1 }))).toBe(true);
  // An unposted line's empty price is SAP's price at posting; a SAP line's is a cleared price.
  expect(lineInvalid({ ...ok, UnitPrice: null })).toBe(false);
  expect(lineInvalid({ ...ok, lineNum: 0, UnitPrice: null })).toBe(true);
  expect(lineInvalid(block(ID))).toBe(false);
});
