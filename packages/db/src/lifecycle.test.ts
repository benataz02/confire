import { describe, expect, test } from "bun:test";
import {
  answersFor, canDecline, canEditRequest, canSubmit, canWithdraw, FIXED_STEPS, fixedTarget, LIFECYCLE, lifecycleOf,
  REQUEST_STATUSES, requestStepView, stepColor, stepInfo, stepState, type RequestState,
} from "./lifecycle.ts";

const LC = lifecycleOf({ beas: true });
const req = (status: RequestState["status"], o: Partial<RequestState> = {}): RequestState =>
  ({ status, submitted: null, answered: false, ...o });

test("a request's statuses: draft and submitted, then the lifecycle", () => {
  expect([...REQUEST_STATUSES]).toEqual(
    ["draft", "submitted", "quoted", "accepted", "declined", "ordered", "in_production", "delivered", "invoiced", "reclamation"]);
  expect(LIFECYCLE.map((s) => s.key)).toEqual(
    ["quoted", "accepted", "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
});
test("quoted is entered by posting, not by a document", () => {
  expect(FIXED_STEPS.map((f) => f.key)).toEqual(["ordered", "in_production", "delivered", "invoiced", "reclamation"]);
});
test("a request is the customer's while a draft, staff's once sent; staff decline a sent one", () => {
  expect(canEditRequest("draft", "client")).toBe(true);
  expect(canEditRequest("draft", "staff")).toBe(false);
  expect(canEditRequest("submitted", "client")).toBe(false);
  expect(canEditRequest("submitted", "staff")).toBe(true);
  // quoted: frozen as sent, SAP holds the quotation
  expect(canEditRequest("quoted", "staff")).toBe(false);
  expect(canEditRequest("quoted", "client")).toBe(false);
  expect(canEditRequest("declined", "staff")).toBe(false);
  expect(canDecline("submitted", "staff")).toBe(true);
  expect(canDecline("draft", "staff")).toBe(false);
  expect(canDecline("quoted", "staff")).toBe(false);
  expect(canDecline("submitted", "client")).toBe(false);
});
test("submit and withdraw", () => {
  expect(canSubmit("draft", "client")).toBe(true);
  expect(canSubmit("draft", "staff")).toBe(false);
  expect(canSubmit("submitted", "client")).toBe(false);
  const sent = req("submitted", { submitted: { since: false } });
  expect(canWithdraw(sent, "client")).toBe(true);
  expect(canWithdraw(sent, "staff")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: { since: true } }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: null }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, status: "quoted" }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, status: "declined" }, "client")).toBe(false);
});

describe("answers", () => {
  test("a quoted request is answered: accepted or declined", () => {
    expect(answersFor(req("quoted"))).toEqual(["accepted", "declined"]);
  });
  test("accepting and declining are final; before quoted there is nothing to answer", () => {
    for (const s of ["draft", "submitted", "accepted", "declined", "ordered", "in_production", "delivered", "invoiced", "reclamation"] as const)
      expect(answersFor(req(s, { answered: s === "accepted" || s === "declined" }))).toEqual([]);
  });
});

describe("stepInfo", () => {
  test("quoted is the customer's turn, ordered won, declined lost", () => {
    expect(stepInfo(LC, "quoted")!.turn).toBe("client");
    expect(stepInfo(LC, "quoted")!.fixed).toBeUndefined();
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
  test("a request already on a Beas step keeps it", () => {
    const lc = lifecycleOf({ beas: false, at: "reclamation" });
    expect(lc.steps.map((s) => s.key)).toContain("reclamation");
    expect(stepState(lc, "reclamation")).toBe("Critical");
    expect(lifecycleOf({ beas: false, at: "in_production" }).steps.some((s) => s.key === "in_production")).toBe(true);
  });
});

describe("stepState", () => {
  const s = (step: string) => stepState(LC, step);
  test("declined → Negative", () => expect(s("declined")).toBe("Negative"));
  test("reclamation → Critical", () => expect(s("reclamation")).toBe("Critical"));
  test("won → Positive, quoted too (posted, the customer's answer awaited)", () => {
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

test("requestStepView: one view for every status", () => {
  expect(requestStepView("draft")).toEqual({ key: "draft", state: "None", color: 10 });
  expect(requestStepView("submitted")).toEqual({ key: "submitted", state: "Information", color: 9 });
  expect(requestStepView("quoted")).toEqual({ key: "quoted", state: "Positive", color: 5 });
  expect(requestStepView("declined")).toEqual({ key: "declined", state: "Negative", color: 17 });
  expect(requestStepView("in_production")).toEqual({ key: "in_production", state: "Positive", color: 7 });
});

describe("fixedTarget (rule 1)", () => {
  test("never before the request is quoted", () => {
    expect(fixedTarget(LC, "submitted", "ordered")).toBeNull();
    expect(fixedTarget(LC, "draft", "ordered")).toBeNull();
  });
  test("Beas going away keeps the step a request stands on", () => {
    const lc = lifecycleOf({ beas: false, at: "in_production" });
    // so a SAP read finding only the order cannot move it back
    expect(fixedTarget(lc, "in_production", "ordered")).toBeNull();
    expect(fixedTarget(lc, "in_production", "delivered")).toBe("delivered");
  });
  test("the documents win, forward only, reclamation as an overlay", () => {
    expect(fixedTarget(LC, "declined", "ordered")).toBe("ordered");
    expect(fixedTarget(LC, "accepted", "ordered")).toBe("ordered");
    expect(fixedTarget(LC, "quoted", "invoiced")).toBe("invoiced");
    expect(fixedTarget(LC, "delivered", "ordered")).toBeNull();
    expect(fixedTarget(LC, "invoiced", "delivered")).toBeNull();
    expect(fixedTarget(LC, "invoiced", "reclamation")).toBe("reclamation");
    expect(fixedTarget(LC, "reclamation", "invoiced")).toBeNull();
    expect(fixedTarget(LC, "reclamation", { dropTo: "delivered" })).toBe("delivered");
    expect(fixedTarget(LC, "invoiced", { dropTo: "delivered" })).toBeNull();
    expect(fixedTarget(lifecycleOf({ beas: false }), "ordered", "in_production")).toBeNull();
  });
});
