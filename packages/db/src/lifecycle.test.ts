import { describe, expect, test } from "bun:test";
import {
  allowedMove, canEdit, canSubmit, canWithdraw, fixedTarget, journeyOf, LIFECYCLE, lifecycleOf, movesFor, rankOf, stepColor,
  stepInfo, stepState, TRANSITIONS, type QuotationState,
} from "./lifecycle.ts";

const LC = lifecycleOf({ beas: true });
const at = (step: string, o: Partial<QuotationState> = {}): QuotationState =>
  ({ step, clientPrivate: false, fromPortal: false, posted: false, entered: null, submitted: null, ...o });

test("one lifecycle, draft first, declined last", () => {
  expect(LIFECYCLE.map((s) => s.key)).toEqual(
    ["draft", "quoted", "accepted", "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
});
test("draft is the customer's while private, staff's otherwise", () => {
  const lc = lifecycleOf({ beas: true });
  expect(canEdit(lc, { step: "draft", clientPrivate: true }, "client")).toBe(true);
  expect(canEdit(lc, { step: "draft", clientPrivate: true }, "staff")).toBe(false);
  expect(canEdit(lc, { step: "draft", clientPrivate: false }, "staff")).toBe(true);
  expect(canEdit(lc, { step: "draft", clientPrivate: false }, "client")).toBe(false);
  expect(canEdit(lc, { step: "quoted", clientPrivate: false }, "staff")).toBe(false);
});
test("after quoted nothing is editable", () => {
  for (const step of ["accepted", "ordered", "declined", "s_yk5vus"]) expect(canEdit(LC, { step, clientPrivate: false }, "staff")).toBe(false);
});
test("submit and withdraw", () => {
  const s = { step: "draft", clientPrivate: true, fromPortal: true, posted: false, entered: null, submitted: null };
  expect(canSubmit(s, "client")).toBe(true);
  expect(canSubmit(s, "staff")).toBe(false);
  const sent = { ...s, clientPrivate: false, submitted: { since: false } };
  expect(canSubmit(sent, "client")).toBe(false);
  expect(canWithdraw(sent, "client")).toBe(true);
  expect(canWithdraw(sent, "staff")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: { since: true } }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, posted: true }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, fromPortal: false }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, submitted: null }, "client")).toBe(false);
  expect(canWithdraw({ ...sent, step: "quoted" }, "client")).toBe(false);
});
test("the customer answers a quoted quotation; staff reopen it", () => {
  const lc = lifecycleOf({ beas: false });
  const q = { step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null };
  expect(movesFor(lc, q, "client").map((m) => m.to).sort()).toEqual(["accepted", "draft"]);
  expect(movesFor(lc, q, "staff").map((m) => m.to)).toEqual(["draft", "accepted", "declined"]);
});
test("Beas steps only with Beas, kept when standing on one", () => {
  expect(lifecycleOf({ beas: false }).steps.some((s) => s.key === "in_production")).toBe(false);
  expect(lifecycleOf({ beas: false, at: "in_production" }).steps.some((s) => s.key === "in_production")).toBe(true);
});
test("journey labels and next", () => {
  const lc = lifecycleOf({ beas: false });
  const base = { clientPrivate: false, fromPortal: true, posted: false, entered: null, submitted: null };
  expect(journeyOf(lc, { ...base, step: "draft", clientPrivate: true }).next).toBe("finish");
  expect(journeyOf(lc, { ...base, step: "draft" }).next).toBe("review");
  expect(journeyOf(lc, { ...base, step: "quoted", posted: true }).next).toBe("answer");
  expect(journeyOf(lc, { ...base, step: "draft" }).labels.map((s) => s.key))
    .toEqual(["draft", "quoted", "accepted", "ordered", "delivered", "invoiced"]);
});

describe("moves", () => {
  test("a client: accept forward, request changes back — nothing else", () => {
    expect(TRANSITIONS.filter((t) => t.by === "client").map((t) => `${t.from}>${t.to}:${t.kind}`))
      .toEqual(["quoted>accepted:forward", "quoted>draft:back"]);
    for (const s of LC.steps) {
      expect(allowedMove(LC, at("draft", { clientPrivate: true }), "client", s.key)).toBe(false);
      expect(allowedMove(LC, at("accepted"), "client", s.key)).toBe(false); // accepting is final
    }
  });
  test("staff: from any custom step or quoted to every other custom step; the documents decide past it", () => {
    const custom = ["draft", "accepted", "declined"];
    for (const from of [...custom, "quoted"])
      expect(movesFor(LC, at(from), "staff").map((m): string => m.to)).toEqual(custom.filter((k) => k !== from));
    for (const from of ["ordered", "in_production", "delivered", "invoiced", "reclamation"])
      expect(movesFor(LC, at(from), "staff")).toEqual([]);
    expect(movesFor(LC, at("draft"), "staff")).toEqual([{ to: "accepted", kind: "forward" }, { to: "declined", kind: "forward" }]);
    expect(movesFor(LC, at("declined"), "staff").map((m) => m.kind)).toEqual(["back", "back"]);
  });
  test("nobody moves into a fixed step or onto the current one, nor off an unknown step", () => {
    expect(allowedMove(LC, at("draft"), "staff", "quoted")).toBe(false);
    expect(allowedMove(LC, at("draft"), "staff", "ordered")).toBe(false);
    expect(allowedMove(LC, at("draft"), "staff", "draft")).toBe(false);
    expect(movesFor(LC, at("s_yk5vus"), "staff")).toEqual([]);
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
  test("first step → None", () => expect(s("draft")).toBe("None"));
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
  expect(LIFECYCLE.map((s) => stepColor(s.key))).toEqual([10, 5, 8, 6, 7, 4, 14, 2, 17]);
  expect(stepColor("s_yk5vus")).toBe(10);
});

describe("journeyOf", () => {
  const j = (c: QuotationState, beas = false) => journeyOf(lifecycleOf({ beas, at: c.step }), c);
  test("a private draft: finish, at 0", () => expect(j(at("draft", { clientPrivate: true }))).toMatchObject({ step: 0, next: "finish" }));
  test("accepted: review, at 2", () => expect(j(at("accepted"))).toMatchObject({ step: 2, next: "review" }));
  test("ordered: progress", () => expect(j(at("ordered")).next).toBe("progress"));
  test("invoiced without Beas: done", () => expect(j(at("invoiced")).next).toBe("done"));
  test("an unknown step: review at 0", () => expect(j(at("s_yk5vus"))).toMatchObject({ step: 0, next: "review" }));
  test("declined: lost at the draft; labels leave it out", () => {
    const r = j(at("declined"));
    expect(r).toMatchObject({ step: 0, next: "lost" });
    expect(r.labels.map((s) => s.key)).not.toContain("declined");
  });
  test("a reclamation sits on the step it entered from", () => {
    const r = j(at("reclamation", { entered: { by: "sap", from: "ordered" } }), true);
    expect(r.labels[r.step]!.key).toBe("ordered");
  });
  test("rank: the client's turn first, finished last", () => {
    expect(rankOf("answer")).toBe(0);
    expect(rankOf("review")).toBe(1);
    expect(rankOf("finish")).toBe(2);
    expect(rankOf("done")).toBe(3);
    expect(rankOf("lost")).toBe(3);
  });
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
    expect(fixedTarget(LC, "draft", "quoted")).toBe("quoted");
    expect(fixedTarget(LC, "quoted", "invoiced")).toBe("invoiced");
    expect(fixedTarget(LC, "invoiced", "delivered")).toBeNull();
    expect(fixedTarget(LC, "invoiced", "reclamation")).toBe("reclamation");
    expect(fixedTarget(LC, "reclamation", "invoiced")).toBeNull();
    expect(fixedTarget(LC, "reclamation", { dropTo: "delivered" })).toBe("delivered");
    expect(fixedTarget(LC, "invoiced", { dropTo: "delivered" })).toBeNull();
    expect(fixedTarget(lifecycleOf({ beas: false }), "ordered", "in_production")).toBeNull();
  });
});
