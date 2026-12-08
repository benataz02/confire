import { describe, expect, test } from "bun:test";
import {
  allowedMove, canDecline, canEditRequest, canSubmit, canWithdraw, fixedTarget, LIFECYCLE, lifecycleOf, movesFor, stepColor,
  stepInfo, stepState, type QuotationState,
} from "./lifecycle.ts";

const LC = lifecycleOf({ beas: true });
const at = (step: string, o: Partial<QuotationState> = {}): QuotationState => ({ step, fromPortal: false, entered: null, ...o });

test("one lifecycle, quoted first, declined last", () => {
  expect(LIFECYCLE.map((s) => s.key)).toEqual(
    ["quoted", "accepted", "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
});
test("a request is the customer's while private, staff's once sent; staff decline a sent one", () => {
  expect(canEditRequest("private", "client")).toBe(true);
  expect(canEditRequest("private", "staff")).toBe(false);
  expect(canEditRequest("submitted", "client")).toBe(false);
  expect(canEditRequest("submitted", "staff")).toBe(true);
  expect(canEditRequest("declined", "staff")).toBe(false);
  expect(canDecline("submitted", "staff")).toBe(true);
  expect(canDecline("private", "staff")).toBe(false);
  expect(canDecline("submitted", "client")).toBe(false);
});
test("submit and withdraw", () => {
  expect(canSubmit("private", "client")).toBe(true);
  expect(canSubmit("private", "staff")).toBe(false);
  expect(canSubmit("submitted", "client")).toBe(false);
  const sent = { status: "submitted" as const, submitted: { since: false } };
  expect(canWithdraw(sent, "client")).toBe(true);
  expect(canWithdraw(sent, "staff")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: { since: true } }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: null }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, status: "declined" }, "client")).toBe(false);
});
test("Beas steps only with Beas, kept when standing on one", () => {
  expect(lifecycleOf({ beas: false }).steps.some((s) => s.key === "in_production")).toBe(false);
  expect(lifecycleOf({ beas: false, at: "in_production" }).steps.some((s) => s.key === "in_production")).toBe(true);
});

describe("moves", () => {
  const portal = (step: string, o: Partial<QuotationState> = {}) => at(step, { fromPortal: true, ...o });
  test("a portal customer's quoted quotation is answered, by the customer or by staff", () => {
    expect(movesFor(LC, portal("quoted"), "client")).toEqual(["accepted", "declined"]);
    expect(movesFor(LC, portal("quoted"), "staff")).toEqual(["accepted", "declined"]);
  });
  test("a staff-made or SAP-made quotation has no answers: its documents move it", () => {
    for (const step of ["quoted", "accepted", "declined"]) {
      expect(movesFor(LC, at(step), "staff")).toEqual([]);
      expect(movesFor(LC, at(step), "client")).toEqual([]);
    }
  });
  test("accepting and declining are final, fixed steps are the documents'", () => {
    for (const step of ["accepted", "declined", "ordered", "in_production", "delivered", "invoiced", "reclamation", "s_yk5vus"]) {
      expect(movesFor(LC, portal(step), "staff")).toEqual([]);
      expect(movesFor(LC, portal(step), "client")).toEqual([]);
    }
    for (const s of LC.steps) expect(allowedMove(LC, portal("quoted"), "staff", s.key)).toBe(s.key === "accepted" || s.key === "declined");
  });
});

describe("stepInfo", () => {
  test("quoted is the customer's turn, ordered won, declined lost", () => {
    expect(stepInfo(LC, "quoted")!.turn).toBe("client");
    expect(stepInfo(LC, "ordered")!.outcome).toBe("won");
    expect(stepInfo(LC, "declined")!.outcome).toBe("lost");
  });
  test("an unknown step is null", () => expect(stepInfo(LC, "s_yk5vus")).toBeNull());
});

describe("lifecycleOf", () => {
  test("without Beas: no in_production or reclamation", () => {
    const keys = lifecycleOf({ beas: false }).steps.map((s) => s.key);
    expect(keys).not.toContain("in_production");
    expect(keys).not.toContain("reclamation");
  });
  test("a quotation already on a Beas step keeps it", () => {
    const lc = lifecycleOf({ beas: false, at: "reclamation" });
    expect(lc.steps.map((s) => s.key)).toContain("reclamation");
    expect(stepState(lc, "reclamation")).toBe("Critical");
  });
});

describe("stepState", () => {
  const s = (step: string) => stepState(LC, step);
  test("declined → Negative", () => expect(s("declined")).toBe("Negative"));
  test("reclamation → Critical", () => expect(s("reclamation")).toBe("Critical"));
  test("won or fixed → Positive, quoted included (fixed before turn)", () => {
    expect(s("ordered")).toBe("Positive");
    expect(s("quoted")).toBe("Positive");
  });
  test("staff's turn → Information", () => expect(s("accepted")).toBe("Information"));
  test("an unknown step → None", () => expect(s("s_yk5vus")).toBe("None"));
});

test("stepColor: today's colours, one per step", () => {
  expect(LIFECYCLE.map((s) => stepColor(s.key))).toEqual([5, 8, 6, 7, 4, 14, 2, 17]);
  expect(stepColor("s_yk5vus")).toBe(10);
});

describe("fixedTarget (rule 1)", () => {
  test("Beas going away keeps the step a quotation stands on", () => {
    const lc = lifecycleOf({ beas: false, at: "in_production" });
    // so a SAP read finding only the order cannot move it back
    expect(fixedTarget(lc, "in_production", "ordered")).toBeNull();
    expect(fixedTarget(lc, "in_production", "delivered")).toBe("delivered");
  });
  test("the documents win, forward only, reclamation as an overlay", () => {
    expect(fixedTarget(LC, "declined", "ordered")).toBe("ordered");
    expect(fixedTarget(LC, "quoted", "invoiced")).toBe("invoiced");
    expect(fixedTarget(LC, "invoiced", "delivered")).toBeNull();
    expect(fixedTarget(LC, "invoiced", "reclamation")).toBe("reclamation");
    expect(fixedTarget(LC, "reclamation", "invoiced")).toBeNull();
    expect(fixedTarget(LC, "reclamation", { dropTo: "delivered" })).toBe("delivered");
    expect(fixedTarget(LC, "invoiced", { dropTo: "delivered" })).toBeNull();
    expect(fixedTarget(lifecycleOf({ beas: false }), "ordered", "in_production")).toBeNull();
  });
});
