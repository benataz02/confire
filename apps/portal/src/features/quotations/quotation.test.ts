import { expect, test } from "bun:test";
import type { ViewLine } from "@confire/db/schema";
import { mayDraft, patchInput, quotationTitle, rightsOf } from "./quotation.ts";

const draft = { posted: false, step: "draft", canEdit: true, canSubmit: true, canWithdraw: false, moves: [] };
const quoted = { posted: true, step: "quoted", canEdit: false, canSubmit: false, canWithdraw: false, moves: [{ to: "accepted" }] };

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

test("a sent draft is no longer the customer's; a SAP-made quotation without a side is answered at quoted", () => {
  const sent = { ...draft, canEdit: false, canSubmit: false, canWithdraw: true };
  expect(rightsOf("buyer", sent)).toMatchObject({ edit: false, remove: false, withdraw: true, answer: false });
  expect(rightsOf("buyer", { ...quoted, step: null }).answer).toBe(true);
  expect(rightsOf("buyer", { ...quoted, step: "accepted", moves: [] }).answer).toBe(false);
});

test("Save sends what changed, guarded by the read the edits began on", () => {
  const lines: ViewLine[] = [{ kind: "item", lineNum: null, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2, UnitPrice: null, LineTotal: null, code: null }];
  const baseline = { updatedAt: "2026-12-06T10:00:00.000Z", lines, NumAtCard: "" };
  // A refetch brought a newer updatedAt; the guard is still the baseline's.
  const formData = { updatedAt: "2026-12-06T11:00:00.000Z", lines, NumAtCard: "PO-1" };
  expect(patchInput("q1", { NumAtCard: "PO-1" }, formData, baseline)).toEqual({
    id: "q1", header: { NumAtCard: "PO-1" }, expectUpdatedAt: new Date("2026-12-06T10:00:00.000Z"),
  });
  const edited = [...lines, { ...lines[0]!, ItemCode: "BI-130", Quantity: 5 }];
  expect(patchInput("q1", { lines: edited, Comments: null }, { ...formData, lines: edited }, baseline)).toMatchObject({
    header: { Comments: "" },
    lines: [{ kind: "item", ItemCode: "BI-120", Quantity: 2 }, { kind: "item", ItemCode: "BI-130", Quantity: 5 }],
  });
});

test("a draft is called by its date, a posted quotation by its number", () => {
  const t = (k: string, ...a: string[]) => `${k}(${a.join(",")})`;
  expect(quotationTitle(t, { DocNum: 1234 })).toBe("PORTAL_QUOTATION_NUM(1234)");
  expect(quotationTitle(t, { DocNum: null, DocDate: "2026-12-06" })).toMatch(/^PORTAL_QUOTATION_DRAFT\(.+\)$/);
});
