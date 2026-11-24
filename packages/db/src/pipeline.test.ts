import { describe, expect, test } from "bun:test";
import {
  activeSteps, allowedMove, applyMove, canDrop, canEdit, fixedTarget, journeyOf, movesFor, newStepKey, pipelineProblems,
  rankOf, SEEDED_PIPELINES, stepInfo, stepState, type ConfigState, type PipelineStep,
} from "./pipeline.ts";

const REQ = SEEDED_PIPELINES.requests.steps;
const QUO = SEEDED_PIPELINES.quotes.steps;
const at = (step: string, o: Partial<ConfigState> = {}): ConfigState =>
  ({ step, portal: true, clientPrivate: false, entered: null, ...o });

describe("allowedMove: today's ten transitions on Requests", () => {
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
  test("quote decline: the client back to the nearest custom step", () => {
    expect(allowedMove(REQ, at("quoted"), "client", "in_review")).toBe(true);
    expect(allowedMove(REQ, at("quoted"), "client", "draft")).toBe(false);
  });
  test("accepting is final: nothing is the client's from Accepted", () => {
    for (const s of REQ) expect(allowedMove(REQ, at("accepted"), "client", s.key)).toBe(false);
  });
  test("past quoted nobody moves by hand", () => {
    expect(allowedMove(REQ, at("ordered"), "staff", "in_review")).toBe(false);
    expect(allowedMove(REQ, at("in_review"), "staff", "ordered")).toBe(false);
  });
  test("staff may move after quoted to a custom step (Accepted)", () =>
    expect(allowedMove(REQ, at("quoted"), "staff", "accepted")).toBe(true));
  test("no move onto the current step", () => expect(allowedMove(REQ, at("in_review"), "staff", "in_review")).toBe(false));
  test("the client cannot move a staff step forward", () => expect(allowedMove(REQ, at("in_review"), "client", "quoted")).toBe(false));
  test("forward into a fixed step is never a client's move", () =>
    expect(allowedMove(REQ, at("in_review", { portal: true }), "client", "quoted")).toBe(false));
});

describe("allowedMove on Quotes (internal)", () => {
  const i = (step: string) => at(step, { portal: false });
  test("clients have no moves", () => {
    for (const s of QUO) expect(allowedMove(QUO, i("draft"), "client", s.key)).toBe(false);
    expect(allowedMove(QUO, i("quoted"), "client", "draft")).toBe(false);
  });
  test("staff reopen to the draft, mark lost", () => {
    expect(allowedMove(QUO, i("quoted"), "staff", "draft")).toBe(true);
    expect(allowedMove(QUO, i("draft"), "staff", "lost")).toBe(true);
    expect(allowedMove(QUO, i("lost"), "staff", "draft")).toBe(true);
  });
});

describe("movesFor", () => {
  test("a client on Quoted: accept forward, decline back", () => {
    expect(movesFor(REQ, at("quoted"), "client")).toEqual([{ to: "accepted", kind: "forward" }, { to: "in_review", kind: "back" }]);
  });
  test("a client after its submit: undo only", () =>
    expect(movesFor(REQ, at("submitted", { entered: { by: "client", from: "draft" } }), "client")).toEqual([{ to: "draft", kind: "undo" }]));
  test("staff on In review: every other custom step, forward ones marked forward", () => {
    const m = movesFor(REQ, at("in_review"), "staff");
    expect(m.map((x) => x.to)).toEqual(["draft", "submitted", "accepted", "declined"]);
    expect(m.find((x) => x.to === "accepted")!.kind).toBe("forward");
    expect(m.find((x) => x.to === "draft")!.kind).toBe("back");
  });
});

describe("canEdit (rule 4)", () => {
  test("Submitted is not editable: staff accept first", () => expect(canEdit(REQ, at("submitted"), "staff")).toBe(false));
  test("In review is staff's", () => {
    expect(canEdit(REQ, at("in_review"), "staff")).toBe(true);
    expect(canEdit(REQ, at("in_review"), "client")).toBe(false);
  });
  test("Draft is the client's on a request", () => {
    expect(canEdit(REQ, at("draft"), "client")).toBe(true);
    expect(canEdit(REQ, at("draft"), "staff")).toBe(false);
  });
  test("after quoted nothing is editable", () => {
    expect(canEdit(REQ, at("accepted"), "staff")).toBe(false);
    expect(canEdit(REQ, at("quoted"), "staff")).toBe(false);
    expect(canEdit(REQ, at("declined"), "staff")).toBe(false);
  });
  test("an internal configuration's Draft is staff's", () => {
    expect(canEdit(QUO, at("draft", { portal: false }), "staff")).toBe(true);
    expect(canEdit(QUO, at("lost", { portal: false }), "staff")).toBe(false);
  });
  test("a request's client step counts as staff's without a portal company", () =>
    expect(canEdit(REQ, at("draft", { portal: false }), "staff")).toBe(true));
  test("a pipeline without fixed steps: any custom step", () => {
    const steps: PipelineStep[] = [{ key: "a", turn: "staff" }, { key: "b", turn: "staff" }];
    expect(canEdit(steps, at("b", { portal: false }), "staff")).toBe(true);
  });
});

describe("stepInfo", () => {
  test("quoted is the client's on a request, staff's otherwise", () => {
    expect(stepInfo(REQ, "quoted", true)!.turn).toBe("client");
    expect(stepInfo(REQ, "quoted", false)!.turn).toBe("staff");
    expect(stepInfo(REQ, "ordered", true)!.outcome).toBe("won");
  });
  test("an unknown step is null", () => expect(stepInfo(REQ, "nope", true)).toBeNull());
});

describe("pipelineProblems", () => {
  const codes = (steps: PipelineStep[], kind: "config" | "deal" = "config", o = { sap: true, portalDefault: false }) =>
    pipelineProblems(steps, kind, o).map((p) => `${p.field}|${p.code}`);
  test("the seeded pipelines are valid", () => {
    expect(codes(REQ, "config", { sap: true, portalDefault: true })).toEqual([]);
    expect(codes(QUO)).toEqual([]);
  });
  test("every problem in one answer", () => {
    const steps: PipelineStep[] = [
      { key: "quoted", fixed: "quoted" }, { key: "a", turn: "staff", label: "x".repeat(61), stallDays: 0 },
      { key: "a", turn: "staff" }, { key: "invoiced", fixed: "invoiced" }, { key: "ordered", fixed: "ordered" },
    ];
    const c = codes(steps);
    expect(c).toContain("other|PIPELINE_FIRST_CUSTOM");
    expect(c).toContain("a:key|PIPELINE_KEY_TAKEN");
    expect(c).toContain("a:label|PIPELINE_LABEL_LENGTH");
    expect(c).toContain("a:stallDays|PIPELINE_STALL_DAYS");
    expect(c).toContain("ordered:fixed|PIPELINE_FIXED_ORDER");
  });
  test("a SAP workspace's configuration pipeline holds quoted", () =>
    expect(codes([{ key: "a", turn: "staff" }])).toContain("other|PIPELINE_NEEDS_QUOTED"));
  test("reclamation needs ordered: Beas hangs a reclamation off the sales order's line", () => {
    expect(codes([{ key: "a", turn: "staff" }, { key: "quoted", fixed: "quoted" }, { key: "invoiced", fixed: "invoiced" }, { key: "reclamation", fixed: "reclamation" }]))
      .toContain("reclamation:fixed|PIPELINE_RECLAMATION_ALONE");
    expect(codes([{ key: "a", turn: "staff" }, { key: "quoted", fixed: "quoted" }, { key: "ordered", fixed: "ordered" }, { key: "reclamation", fixed: "reclamation" }]))
      .not.toContain("reclamation:fixed|PIPELINE_RECLAMATION_ALONE");
  });
  test("at least one open custom step", () =>
    expect(codes([{ key: "a", turn: "staff", outcome: "lost" }, { key: "quoted", fixed: "quoted" }]))
      .toContain("other|PIPELINE_NO_OPEN_STEP"));
  test("the portal default starts with a client step", () =>
    expect(codes(QUO, "config", { sap: true, portalDefault: true })).toContain("other|PIPELINE_PORTAL_CLIENT_FIRST"));
  test("a deal pipeline, or a workspace without SAP, has custom steps only", () => {
    expect(codes(QUO, "deal", { sap: true, portalDefault: false })).toContain("quoted:fixed|PIPELINE_CUSTOM_ONLY");
    expect(codes(QUO, "config", { sap: false, portalDefault: false })).toContain("quoted:fixed|PIPELINE_CUSTOM_ONLY");
  });
  test("a fixed step twice", () =>
    expect(codes([{ key: "a", turn: "staff" }, { key: "quoted", fixed: "quoted" }, { key: "q2", fixed: "quoted" }]))
      .toContain("q2:fixed|PIPELINE_FIXED_TWICE"));
});

describe("activeSteps", () => {
  test("drops the Beas steps without Beas", () => {
    const keys = activeSteps(REQ, { beas: false }).map((s) => s.key);
    expect(keys).not.toContain("in_production");
    expect(keys).not.toContain("reclamation");
    expect(activeSteps(REQ, { beas: true })).toHaveLength(REQ.length);
  });
});

describe("stepState", () => {
  const s = (step: string, portal = true) => stepState(REQ, { step, portal });
  test("first step → None", () => expect(s("draft")).toBe("None"));
  test("lost → Negative", () => expect(s("declined")).toBe("Negative"));
  test("reclamation → Critical", () => expect(s("reclamation")).toBe("Critical"));
  test("won or fixed → Positive, quoted included (fixed before turn)", () => {
    expect(s("ordered")).toBe("Positive");
    expect(s("quoted")).toBe("Positive");
  });
  test("client's turn → Critical; staff's → Information", () => {
    const steps: PipelineStep[] = [{ key: "a", turn: "staff" }, { key: "b", turn: "client" }, { key: "quoted", fixed: "quoted" }];
    expect(stepState(steps, { step: "b", portal: true })).toBe("Critical");
    expect(s("in_review")).toBe("Information");
  });
});

describe("journeyOf", () => {
  const j = (c: ConfigState, beas = false) => journeyOf(activeSteps(REQ, { beas }), c);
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
  test("rank: the client's turn first, finished last", () => {
    expect(rankOf("answer")).toBe(0);
    expect(rankOf("review")).toBe(1);
    expect(rankOf("finish")).toBe(2);
    expect(rankOf("done")).toBe(3);
  });
});

describe("canvas: canDrop / applyMove / newStepKey", () => {
  const ix = (k: string) => QUO.findIndex((s) => s.key === k);
  test("a custom step may move before quoted", () => {
    const steps: PipelineStep[] = [...QUO.slice(0, 2), { key: "neg", turn: "staff" }, ...QUO.slice(2)];
    expect(canDrop(steps, 2, 1)).toBe(true);
    expect(applyMove(steps, 2, 1).map((s) => s.key).slice(0, 3)).toEqual(["draft", "neg", "quoted"]);
  });
  test("a fixed node never drags", () => expect(canDrop(QUO, ix("ordered"), ix("quoted"))).toBe(false));
  test("nothing may leave a fixed step first", () => expect(canDrop(QUO, ix("draft"), ix("ordered"))).toBe(false));
  test("a lost step may not go first: configurations would be born finished", () =>
    expect(canDrop(QUO, ix("lost"), 0)).toBe(false));
  test("a new key is unique", () => {
    const k = newStepKey(QUO);
    expect(k).toMatch(/^s_[0-9a-z]{6}$/);
    expect(QUO.some((s) => s.key === k)).toBe(false);
  });
});

describe("review 2026-11-24", () => {
  const codes = (steps: PipelineStep[], o = { sap: true, portalDefault: false }) =>
    pipelineProblems(steps, "config", o).map((p) => `${p.field}|${p.code}`);
  test("Beas going away keeps the step a configuration stands on", () => {
    const steps = activeSteps(REQ, { beas: false, at: "in_production" });
    expect(steps.map((s) => s.key)).toContain("in_production");
    expect(steps.map((s) => s.key)).not.toContain("reclamation");
    // so a SAP read finding only the order cannot move it back
    expect(fixedTarget(steps, "in_production", "ordered")).toBeNull();
    expect(fixedTarget(steps, "in_production", "delivered")).toBe("delivered");
  });
  test("fixedTarget: rule 1", () => {
    expect(fixedTarget(REQ, "declined", "ordered")).toBe("ordered"); // Lost/declined: the document wins
    expect(fixedTarget(REQ, "quoted", "invoiced")).toBe("invoiced"); // a jump is one move
    expect(fixedTarget(REQ, "invoiced", "delivered")).toBeNull(); // forward only
    expect(fixedTarget(REQ, "invoiced", "reclamation")).toBe("reclamation");
    expect(fixedTarget(REQ, "reclamation", "invoiced")).toBeNull(); // the overlay holds
    expect(fixedTarget(REQ, "reclamation", { dropTo: "delivered" })).toBe("delivered");
    expect(fixedTarget(REQ, "invoiced", { dropTo: "delivered" })).toBeNull();
    expect(fixedTarget(activeSteps(REQ, { beas: false }), "ordered", "in_production")).toBeNull(); // unreachable
  });
  test("undo only while nothing happened since", () => {
    expect(allowedMove(REQ, at("submitted", { entered: { by: "client", from: "draft", since: true } }), "client", "draft")).toBe(false);
  });
  test("a reclamation sits on the step it entered from", () => {
    const steps = activeSteps(REQ, { beas: true });
    const r = journeyOf(steps, at("reclamation", { entered: { by: "sap", from: "ordered" } }));
    expect(r.labels[r.step]!.key).toBe("ordered");
  });
  test("the portal default's second step is custom: a client can submit", () =>
    expect(codes([{ key: "draft", turn: "client" }, { key: "quoted", fixed: "quoted" }, { key: "x", label: "X" }], { sap: true, portalDefault: true }))
      .toContain("other|PIPELINE_PORTAL_CLIENT_FIRST"));
  test("the first step is open and editable", () => {
    expect(codes([{ key: "lost", outcome: "lost" }, { key: "draft" }, { key: "quoted", fixed: "quoted" }])).toContain("other|PIPELINE_FIRST_CUSTOM");
    expect(codes([{ key: "draft", editable: false }, { key: "quoted", fixed: "quoted" }])).toContain("other|PIPELINE_FIRST_CUSTOM");
  });
  test("a fixed step keeps the catalog's fields; its stall days are checked", () => {
    const c = codes([{ key: "draft" }, { key: "quoted", fixed: "quoted", label: "Q", stallDays: 0 }]);
    expect(c).toContain("quoted:fixed|PIPELINE_FIXED_CUSTOM_FIELD");
    expect(c).toContain("quoted:stallDays|PIPELINE_STALL_DAYS");
  });
  test("a custom step needs a label unless seeded, and a key of its own", () => {
    const c = codes([{ key: "draft" }, { key: "s_abc123" }, { key: "reclamation", label: "R" }, { key: "quoted", fixed: "quoted" }]);
    expect(c).toContain("s_abc123:label|PIPELINE_LABEL_LENGTH");
    expect(c).toContain("reclamation:key|PIPELINE_KEY_INVALID");
    expect(c).not.toContain("draft:label|PIPELINE_LABEL_LENGTH");
  });
});
