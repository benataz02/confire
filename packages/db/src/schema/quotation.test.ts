import { expect, test } from "bun:test";
import { RequestLineZ, PortalHeaderZ } from "./quotation.ts";

test("a request line is a DocumentLine a customer may write", () => {
  expect(RequestLineZ.safeParse({ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200, Lengh1: 12 }).success).toBe(true);
  expect(RequestLineZ.safeParse({ ItemCode: " ", Quantity: 1 }).success).toBe(false);
  expect(RequestLineZ.safeParse({ ItemCode: "BI-120", Quantity: 0 }).success).toBe(false);
  expect(RequestLineZ.safeParse({ ItemCode: "BI-120", Quantity: 1, UnitPrice: 3 }).success).toBe(false);
  expect(RequestLineZ.safeParse({ ItemCode: "BI-120", Quantity: 1, U_CF_Config: "not-a-uuid" }).success).toBe(false);
});
test("the portal edits its reference and comments only", () => {
  expect(PortalHeaderZ.safeParse({ CardCode: "C2" }).success).toBe(false);
  expect(PortalHeaderZ.safeParse({ NumAtCard: "PO-8812" }).success).toBe(true);
});
