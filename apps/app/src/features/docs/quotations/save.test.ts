import { expect, test } from "bun:test";
import type { ViewLine } from "@confire/db/schema";
import { headerPatch, patchInput } from "./save.ts";

// The draft page's Save, pure: what it sends, and that its guard comes from the read the edits started on.

const item = (ItemCode: string, Quantity: number): ViewLine =>
  ({ kind: "item", lineNum: null, ItemCode, ItemDescription: ItemCode, Quantity, UnitPrice: null, LineTotal: null, code: null });

test("the header: a cleared customer, date or sales employee is null; another cleared field is not sent", () => {
  const diff = { CardCode: null, DocDueDate: "", SalesPersonCode: null, Comments: "", NumAtCard: "PO-1", DocCurrency: "" };
  expect(headerPatch(diff, {})).toEqual({ CardCode: null, DocDueDate: null, SalesPersonCode: null, Comments: "", NumAtCard: "PO-1" });
});

test("the header: the value help's code text is a number again; CardName goes with a new customer; other fields stay home", () => {
  expect(headerPatch({ SalesPersonCode: "4", CardCode: "C9", DocTotal: 5, CardName: "x" }, { CardName: "Nine" }))
    .toEqual({ SalesPersonCode: 4, CardCode: "C9", CardName: "Nine" });
});

test("a patch guards with the baseline's updatedAt, not a newer read's; lines go only when edited", () => {
  const read = [item("A", 1)];
  const baseline = { updatedAt: "2026-12-07T10:00:00.000Z", lines: read };
  expect(patchInput("q1", { NumAtCard: "PO" }, { ...baseline, NumAtCard: "PO" }, baseline))
    .toEqual({ id: "q1", header: { NumAtCard: "PO" }, expectUpdatedAt: new Date("2026-12-07T10:00:00.000Z") });
  expect(patchInput("q1", {}, { ...baseline, lines: [read[0]!, item("B", 2)] }, baseline).lines).toEqual([
    { kind: "item", ItemCode: "A", ItemDescription: "A", Quantity: 1 }, { kind: "item", ItemCode: "B", ItemDescription: "B", Quantity: 2 },
  ]);
});
