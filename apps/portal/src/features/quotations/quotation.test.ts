import { expect, test } from "bun:test";
import { mayDraft, patchInput, quotationTitle, rightsOf } from "./quotation.ts";

const draft = { posted: false, canEdit: true, canSubmit: true, canWithdraw: false, moves: [] };
const quoted = { posted: true, canEdit: false, canSubmit: false, canWithdraw: false, moves: ["accepted", "declined"] };

test("a viewer reads: no Add, no Save, no Submit, no answer; a buyer and an owner do all of it", () => {
  expect(rightsOf("viewer", draft)).toEqual({ edit: false, submit: false, withdraw: false, remove: false, answer: false, upload: false });
  expect(rightsOf("viewer", quoted).answer).toBe(false);
  for (const role of ["buyer", "owner"] as const) {
    expect(rightsOf(role, draft)).toEqual({ edit: true, submit: true, withdraw: false, remove: true, answer: false, upload: true });
    expect(rightsOf(role, quoted)).toMatchObject({ edit: false, remove: false, answer: true });
  }
  expect(rightsOf(undefined, draft).edit).toBe(false);
  expect(mayDraft("viewer")).toBe(false);
  expect(mayDraft("buyer")).toBe(true);
});

test("a sent draft is no longer the customer's; only a quotation with answers left is answered", () => {
  const sent = { ...draft, canEdit: false, canSubmit: false, canWithdraw: true };
  expect(rightsOf("buyer", sent)).toMatchObject({ edit: false, remove: false, withdraw: true, answer: false });
  // accepted, or a staff-made quotation: the server lists no answer
  expect(rightsOf("buyer", { ...quoted, moves: [] }).answer).toBe(false);
});

test("Save sends what changed, guarded by the read the edits began on", () => {
  const lines = [{ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2 }];
  const baseline = { updatedAt: "2026-12-06T10:00:00.000Z", lines, NumAtCard: "" };
  // A refetch brought a newer updatedAt; the guard is still the baseline's.
  const formData = { updatedAt: "2026-12-06T11:00:00.000Z", lines, NumAtCard: "PO-1" };
  expect(patchInput("q1", { NumAtCard: "PO-1" }, formData, baseline)).toEqual({
    id: "q1", header: { NumAtCard: "PO-1" }, expectUpdatedAt: new Date("2026-12-06T10:00:00.000Z"),
  });
  // An indicative price and its alternative line, put on by the read, never go back; a configured line keeps its tag.
  const C = "11111111-1111-4111-8111-111111111111";
  const edited = [...lines, { ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 7, LineNum: 1 }, { ItemCode: "CFG", Quantity: 50, U_CF_Config: C, LineType: "dlt_Alternative", UnitPrice: 6 }];
  expect(patchInput("q1", { lines: edited, Comments: null }, { ...formData, lines: edited }, baseline)).toMatchObject({
    header: { Comments: "" },
    lines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2 }, { ItemCode: "CFG", Quantity: 5, U_CF_Config: C }],
  });
});

test("a draft is called by its date, a posted quotation by its number", () => {
  const t = (k: string, ...a: string[]) => `${k}(${a.join(",")})`;
  expect(quotationTitle(t, { DocNum: 1234 })).toBe("PORTAL_QUOTATION_NUM(1234)");
  expect(quotationTitle(t, { DocNum: null, DocDate: "2026-12-06" })).toMatch(/^PORTAL_QUOTATION_DRAFT\(.+\)$/);
});
