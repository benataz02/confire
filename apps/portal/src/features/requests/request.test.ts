import { expect, test } from "bun:test";
import { quotationTitle } from "../quotations/quotation.ts";
import { createInput, mayDraft, patchInput, requestTitle, rightsOf } from "./request.ts";

const draft = { canEdit: true, canSubmit: true, canWithdraw: false };
const quoted = { answers: ["accepted", "declined"] };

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

test("a sent request is no longer the customer's; only a quotation with answers left is answered", () => {
  const sent = { ...draft, canEdit: false, canSubmit: false, canWithdraw: true };
  expect(rightsOf("buyer", sent)).toMatchObject({ edit: false, remove: false, withdraw: true, answer: false });
  // accepted, or a staff-made quotation (no request): no answer
  expect(rightsOf("buyer", { ...quoted, answers: [] }).answer).toBe(false);
  expect(rightsOf("buyer", {}).answer).toBe(false);
});

test("Save sends what changed, guarded by the read the edits began on", () => {
  const lines = [{ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2 }];
  const baseline = { updatedAt: "2026-12-06T10:00:00.000Z", lines, NumAtCard: "" };
  // A refetch brought a newer updatedAt; the guard is still the baseline's.
  const formData = { updatedAt: "2026-12-06T11:00:00.000Z", lines, NumAtCard: "PO-1" };
  expect(patchInput("q1", { NumAtCard: "PO-1" }, formData, baseline)).toEqual({
    id: "q1", header: { NumAtCard: "PO-1" }, expectUpdatedAt: new Date("2026-12-06T10:00:00.000Z"),
  });
  // A newer read that changed nothing the form writes (a configuration saved, its prices on the lines) guards it
  // instead; one that changed a line does not.
  const priced = { updatedAt: "2026-12-06T12:00:00.000Z", NumAtCard: "", lines: [{ ...lines[0], UnitPrice: 3 }] };
  expect(patchInput("q1", { NumAtCard: "PO-1" }, formData, baseline, priced).expectUpdatedAt).toEqual(new Date("2026-12-06T12:00:00.000Z"));
  const moved = { ...priced, lines: [{ ...lines[0], Quantity: 3 }] };
  expect(patchInput("q1", { NumAtCard: "PO-1" }, formData, baseline, moved).expectUpdatedAt).toEqual(new Date("2026-12-06T10:00:00.000Z"));
  // An indicative price and its alternative line, put on by the read, never go back; a configured line keeps its tag.
  const C = "11111111-1111-4111-8111-111111111111";
  const edited = [...lines, { ItemCode: "CFG", Quantity: 5, U_CF_Config: C, UnitPrice: 7, LineNum: 1 }, { ItemCode: "CFG", Quantity: 50, U_CF_Config: C, LineType: "dlt_Alternative", UnitPrice: 6 }];
  expect(patchInput("q1", { lines: edited, Comments: null }, { ...formData, lines: edited }, baseline)).toMatchObject({
    header: { Comments: "" },
    lines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2 }, { ItemCode: "CFG", Quantity: 5, U_CF_Config: C }],
  });
});

test("a new request's first Save sends its reference, comments and lines, never a grid's own field", () => {
  const formData = { NumAtCard: "PO-1", lines: [{ ItemCode: "BI-120", Quantity: 2, "#i": 0, UnitPrice: null }] };
  expect(createInput(formData)).toEqual({ header: { NumAtCard: "PO-1", Comments: "" }, lines: [{ ItemCode: "BI-120", Quantity: 2 }] });
});

test("a request is called by its reference, a quotation by its number", () => {
  const t = (k: string, ...a: string[]) => `${k}(${a.join(",")})`;
  expect(quotationTitle(t, { DocNum: 1234 })).toBe("PORTAL_QUOTATION_NUM(1234)");
  expect(requestTitle(t, { NumAtCard: " PO-7 " })).toBe("PO-7");
  expect(requestTitle(t, { NumAtCard: "" })).toBe(t("PORTAL_HOME_NEW_REQUEST"));
});
