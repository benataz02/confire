import { expect, test } from "bun:test";
import { DraftLineZ, PortalHeaderZ } from "./quotation.ts";

test("a draft line is item, new or block", () => {
  expect(DraftLineZ.safeParse({ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }).success).toBe(true);
  expect(DraftLineZ.safeParse({ kind: "item", ItemCode: "BI-120", ItemDescription: "x", Quantity: 0 }).success).toBe(false);
  expect(DraftLineZ.safeParse({ kind: "new", ItemDescription: "", Quantity: 1 }).success).toBe(false);
  expect(DraftLineZ.safeParse({ kind: "block", configId: "not-a-uuid" }).success).toBe(false);
});
test("the portal edits its reference and comments only", () => {
  expect(PortalHeaderZ.safeParse({ CardCode: "C2" }).success).toBe(false);
  expect(PortalHeaderZ.safeParse({ NumAtCard: "PO-8812" }).success).toBe(true);
});
