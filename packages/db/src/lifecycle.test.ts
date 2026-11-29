import { describe, expect, test } from "bun:test";
import {
  allowedMove, canEdit, fixedTarget, journeyOf, LIFECYCLES, lifecycleOf, movesFor, rankOf, stepColor, stepInfo, stepState,
  TRANSITIONS, type ConfigState,
} from "./lifecycle.ts";

const REQ = lifecycleOf(true, { beas: true });
const QUO = lifecycleOf(false, { beas: true });
const at = (step: string, o: Partial<ConfigState> = {}): ConfigState => ({ step, clientPrivate: false, entered: null, ...o });

describe("allowedMove: today's ten transitions on a request", () => {
  test("submit: a client sends its draft on", () => expect(allowedMove(REQ, at("draft"), "client", "submitted")).toBe(true));
  test("withdraw: the client undoes its submit while nothing happened since", () => {
    expect(allowedMove(REQ, at("submitted", { entered: { by: "client", from: "draft" } }), "client", "draft")).toBe(true);
    // accepted by staff since: In review was entered by staff
    expect(allowedMove(REQ, at("in_review", { entered: { by: "staff", from: "submitted" } }), "client", "draft")).toBe(false);
    expect(allowedMove(REQ, at("submitted", { entered: { by: "staff", from: "in_review" } }), "client", "draft")).toBe(false);
  });
  test("accept: staff take a submitted request", () => expect(allowedMove(REQ, at("submitted"), "staff", "in_review")).toBe(true));
  test("send back: staff to the draft", () => expect(allowedMove(REQ, at("in_review"), "staff", "draft")).toBe(true));
  test("decline: staff to Declined", () => expect(allowedMove(REQ, at("in_review"), "staff", "declined")).toBe(true));
  test("reopen: staff out of quoted", () => expect(allowedMove(REQ, at("quoted"), "staff", "in_review")).toBe(true));
  test("quote accept: the client forward from quoted", () => expect(allowedMove(REQ, at("quoted"), "client", "accepted")).toBe(true));
  test("quote decline: the client back to In review", () => {
    expect(allowedMove(REQ, at("quoted"), "client", "in_review")).toBe(true);
    expect(allowedMove(REQ, at("quoted"), "client", "draft")).toBe(false);
  });
  test("accepting is final: nothing is the client's from Accepted", () => {
    for (const s of REQ.steps) expect(allowedMove(REQ, at("accepted"), "client", s.key)).toBe(false);
  });
  test("past quoted nobody moves by hand", () => {
    expect(allowedMove(REQ, at("ordered"), "staff", "in_review")).toBe(false);
    expect(allowedMove(REQ, at("in_review"), "staff", "ordered")).toBe(false);
  });
  test("staff may move after quoted to Accepted", () => expect(allowedMove(REQ, at("quoted"), "staff", "accepted")).toBe(true));
  test("no move onto the current step", () => expect(allowedMove(REQ, at("in_review"), "staff", "in_review")).toBe(false));
  test("the client cannot move into a fixed step", () => expect(allowedMove(REQ, at("in_review"), "client", "quoted")).toBe(false));
});

describe("allowedMove on an internal configuration", () => {
  test("clients have no moves", () => {
    for (const s of QUO.steps) expect(allowedMove(QUO, at("draft"), "client", s.key)).toBe(false);
    expect(allowedMove(QUO, at("quoted"), "client", "draft")).toBe(false);
  });
  test("staff reopen to the draft, mark lost", () => {
    expect(allowedMove(QUO, at("quoted"), "staff", "draft")).toBe(true);
    expect(allowedMove(QUO, at("draft"), "staff", "lost")).toBe(true);
    expect(allowedMove(QUO, at("lost"), "staff", "draft")).toBe(true);
  });
});

describe("movesFor", () => {
  test("a client on Quoted: accept forward, decline back", () =>
    expect(movesFor(REQ, at("quoted"), "client")).toEqual([{ to: "accepted", kind: "forward" }, { to: "in_review", kind: "back" }]));
  test("a client after its submit: undo only", () =>
    expect(movesFor(REQ, at("submitted", { entered: { by: "client", from: "draft" } }), "client")).toEqual([{ to: "draft", kind: "undo" }]));
  test("staff on In review: every other custom step, forward ones marked forward", () => {
    const m = movesFor(REQ, at("in_review"), "staff");
    expect(m.map((x) => x.to)).toEqual(["draft", "submitted", "accepted", "declined"]);
    expect(m.find((x) => x.to === "accepted")!.kind).toBe("forward");
    expect(m.find((x) => x.to === "draft")!.kind).toBe("back");
  });
});

describe("the move tables are today's moves", () => {
  test("staff on a request: from any custom step or quoted, to every other custom step", () => {
    const custom = ["draft", "submitted", "in_review", "accepted", "declined"];
    for (const from of [...custom, "quoted"])
      expect(movesFor(REQ, at(from), "staff").map((m): string => m.to)).toEqual(custom.filter((k) => k !== from));
    for (const from of ["ordered", "in_production", "delivered", "invoiced", "reclamation"])
      expect(movesFor(REQ, at(from), "staff")).toEqual([]);
  });
  test("staff on an internal configuration: draft ⇄ lost, and out of quoted", () => {
    expect(movesFor(QUO, at("draft"), "staff").map((m) => m.to)).toEqual(["lost"]);
    expect(movesFor(QUO, at("quoted"), "staff").map((m) => m.to)).toEqual(["draft", "lost"]);
    expect(movesFor(QUO, at("lost"), "staff").map((m) => m.to)).toEqual(["draft"]);
  });
  test("a client: submit, answer the quote, undo its submit — nothing else", () => {
    expect(TRANSITIONS.request.filter((t) => t.by === "client").map((t) => `${t.from}>${t.to}:${t.kind}`).sort())
      .toEqual(["draft>submitted:forward", "quoted>accepted:forward", "quoted>in_review:back", "submitted>draft:undo"]);
    expect(TRANSITIONS.internal.filter((t) => t.by === "client")).toEqual([]);
  });
  test("undo only right after the client's own submit", () => {
    const fresh = { by: "client" as const, from: "draft" };
    expect(allowedMove(REQ, at("submitted", { entered: fresh }), "client", "draft")).toBe(true);
    expect(allowedMove(REQ, at("submitted", { entered: { ...fresh, since: true } }), "client", "draft")).toBe(false);
    expect(allowedMove(REQ, at("submitted", { entered: { by: "staff", from: "in_review" } }), "client", "draft")).toBe(false);
  });
});

describe("canEdit (rule 4)", () => {
  test("Submitted is not editable: staff accept first", () => expect(canEdit(REQ, "submitted", "staff")).toBe(false));
  test("In review is staff's", () => {
    expect(canEdit(REQ, "in_review", "staff")).toBe(true);
    expect(canEdit(REQ, "in_review", "client")).toBe(false);
  });
  test("Draft is the client's on a request", () => {
    expect(canEdit(REQ, "draft", "client")).toBe(true);
    expect(canEdit(REQ, "draft", "staff")).toBe(false);
  });
  test("after quoted nothing is editable", () => {
    expect(canEdit(REQ, "accepted", "staff")).toBe(false);
    expect(canEdit(REQ, "quoted", "staff")).toBe(false);
    expect(canEdit(REQ, "declined", "staff")).toBe(false);
  });
  test("an internal configuration's Draft is staff's", () => {
    expect(canEdit(QUO, "draft", "staff")).toBe(true);
    expect(canEdit(QUO, "lost", "staff")).toBe(false);
  });
});

describe("stepInfo", () => {
  test("quoted is the client's on a request, staff's otherwise", () => {
    expect(stepInfo(REQ, "quoted")!.turn).toBe("client");
    expect(stepInfo(QUO, "quoted")!.turn).toBe("staff");
    expect(stepInfo(REQ, "ordered")!.outcome).toBe("won");
  });
  test("an unknown step is null", () => expect(stepInfo(REQ, "s_yk5vus")).toBeNull());
});

describe("lifecycleOf", () => {
  test("without Beas: no in_production or reclamation", () => {
    const keys = lifecycleOf(true, { beas: false }).steps.map((s) => s.key);
    expect(keys).not.toContain("in_production");
    expect(keys).not.toContain("reclamation");
  });
  test("a configuration already on a Beas step keeps it", () => {
    const lc = lifecycleOf(true, { beas: false, at: "reclamation" });
    expect(lc.steps.map((s) => s.key)).toContain("reclamation");
    expect(stepState(lc, "reclamation")).toBe("Critical");
  });
  test("the step lists, in order", () => {
    expect(LIFECYCLES.request.map((s) => s.key)).toEqual(["draft", "submitted", "in_review", "quoted", "accepted",
      "ordered", "in_production", "delivered", "invoiced", "reclamation", "declined"]);
    expect(LIFECYCLES.internal.map((s) => s.key)).toEqual(["draft", "quoted", "ordered", "in_production",
      "delivered", "invoiced", "reclamation", "lost"]);
  });
});

describe("stepState", () => {
  const s = (step: string) => stepState(REQ, step);
  test("first step → None", () => expect(s("draft")).toBe("None"));
  test("lost → Negative", () => expect(s("declined")).toBe("Negative"));
  test("reclamation → Critical", () => expect(s("reclamation")).toBe("Critical"));
  test("won or fixed → Positive, quoted included (fixed before turn)", () => {
    expect(s("ordered")).toBe("Positive");
    expect(s("quoted")).toBe("Positive");
  });
  test("staff's turn → Information", () => expect(s("in_review")).toBe("Information"));
  test("an unknown step → None", () => expect(s("s_yk5vus")).toBe("None"));
});

test("stepColor: today's colours", () => {
  expect(["quoted", "ordered", "in_production", "delivered", "invoiced", "reclamation"].map(stepColor)).toEqual([5, 6, 7, 4, 14, 2]);
  expect(["draft", "submitted", "in_review", "accepted", "declined"].map(stepColor)).toEqual([10, 15, 3, 8, 17]);
  expect(stepColor("lost")).toBe(15); // Quotes' second custom step today
});

describe("journeyOf", () => {
  const j = (c: ConfigState, beas = false) => journeyOf(lifecycleOf(true, { beas, at: c.step }), c);
  test("a private draft: finish, at 0", () => expect(j(at("draft", { clientPrivate: true }))).toMatchObject({ step: 0, next: "finish" }));
  test("sent back: changes", () => expect(j(at("draft")).next).toBe("changes"));
  test("quoted on a request: answer", () => expect(j(at("quoted")).next).toBe("answer"));
  test("in review: review", () => expect(j(at("in_review"))).toMatchObject({ step: 2, next: "review" }));
  test("ordered: progress", () => expect(j(at("ordered")).next).toBe("progress"));
  test("invoiced without Beas: done", () => expect(j(at("invoiced")).next).toBe("done"));
  test("declined: lost; labels leave the lost steps out", () => {
    const r = j(at("declined"));
    expect(r.next).toBe("lost");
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
  });
});

describe("fixedTarget (rule 1)", () => {
  test("Beas going away keeps the step a configuration stands on", () => {
    const lc = lifecycleOf(true, { beas: false, at: "in_production" });
    // so a SAP read finding only the order cannot move it back
    expect(fixedTarget(lc, "in_production", "ordered")).toBeNull();
    expect(fixedTarget(lc, "in_production", "delivered")).toBe("delivered");
  });
  test("the documents win, forward only, reclamation as an overlay", () => {
    expect(fixedTarget(REQ, "declined", "ordered")).toBe("ordered");
    expect(fixedTarget(REQ, "quoted", "invoiced")).toBe("invoiced");
    expect(fixedTarget(REQ, "invoiced", "delivered")).toBeNull();
    expect(fixedTarget(REQ, "invoiced", "reclamation")).toBe("reclamation");
    expect(fixedTarget(REQ, "reclamation", "invoiced")).toBeNull();
    expect(fixedTarget(REQ, "reclamation", { dropTo: "delivered" })).toBe("delivered");
    expect(fixedTarget(REQ, "invoiced", { dropTo: "delivered" })).toBeNull();
    expect(fixedTarget(lifecycleOf(true, { beas: false }), "ordered", "in_production")).toBeNull();
  });
});
