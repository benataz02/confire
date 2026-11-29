// A configuration's lifecycle (spec 2026-11-23-sales-lifecycle-crm-design.md §5.2): two lists of statuses fixed
// in code — a client's request and an internal configuration — and the moves between them. No drizzle
// import, on purpose: the server, @confire/ui and both SPAs import this file (`@confire/db/lifecycle`), so
// the page and the server judge a move by the same code. The server's lifecycle.ts is the only writer;
// lifecycle-sql.ts mirrors these rules in SQL by mapping every (lifecycle, step) through them.

export type StepKey = "draft" | "submitted" | "in_review" | "quoted" | "accepted" | "ordered" | "in_production"
  | "delivered" | "invoiced" | "reclamation" | "declined" | "lost";
export type FixedStepKey = "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
export type LifecycleKind = "request" | "internal";
/** A status: whose move it is, how it ends, whether the inputs may change there, and — for the fixed ones —
 *  which system's documents enter it (lifecycle.ts enterFixed is their only way in). */
export type Step = { key: StepKey; turn: Turn; outcome: Outcome; editable: boolean; fixed?: "sap" | "beas" };
export type StepInfo = Step & { index: number };
/** A configuration's lifecycle as the rules read it: `steps` are the active ones (lifecycleOf). */
export type Lifecycle = { kind: LifecycleKind; steps: Step[] };
export type MoveKind = "forward" | "back" | "undo";

/** The fixed steps, in their one order. Each is entered only by its document (lifecycle.ts enterFixed). */
export const FIXED_STEPS: readonly { key: FixedStepKey; needs: "sap" | "beas"; outcome: Outcome }[] = [
  { key: "quoted", needs: "sap", outcome: "open" },
  { key: "ordered", needs: "sap", outcome: "won" },
  { key: "in_production", needs: "beas", outcome: "won" },
  { key: "delivered", needs: "sap", outcome: "won" },
  { key: "invoiced", needs: "sap", outcome: "won" },
  // An overlay, not a further step: on while a Beas reclamation is open, back to the furthest step after.
  { key: "reclamation", needs: "beas", outcome: "won" },
];
const FIXED = new Map(FIXED_STEPS.map((f, i) => [f.key, { ...f, rank: i }]));
const rankOf_ = (k: StepKey) => FIXED.get(k as FixedStepKey)!.rank;
const custom = (key: StepKey, turn: Turn, o: Partial<Pick<Step, "outcome" | "editable">> = {}): Step =>
  ({ key, turn, outcome: o.outcome ?? "open", editable: o.editable ?? true });
const fixed = (key: FixedStepKey, turn: Turn = "staff"): Step =>
  ({ key, turn, outcome: FIXED.get(key)!.outcome, editable: false, fixed: FIXED.get(key)!.needs });
const DOCS = [fixed("ordered"), fixed("in_production"), fixed("delivered"), fixed("invoiced"), fixed("reclamation")];

export const LIFECYCLES: Record<LifecycleKind, readonly Step[]> = {
  request: [
    custom("draft", "client"),
    // staff accept a request (Submitted → In review, which assigns them) before editing or quoting it
    custom("submitted", "staff", { editable: false }),
    custom("in_review", "staff"),
    // the client answers the quote
    fixed("quoted", "client"),
    custom("accepted", "staff"),
    ...DOCS,
    custom("declined", "staff", { outcome: "lost" }),
  ],
  internal: [custom("draft", "staff"), fixed("quoted"), ...DOCS, custom("lost", "staff", { outcome: "lost" })],
};

type Transition = { from: StepKey; to: StepKey; by: Turn; kind: MoveKind };

/** Staff: from any custom step or `quoted` (leaving it is today's reopen) to any other custom step,
 *  forward or back; past `quoted` the documents decide. */
const staffMoves = (steps: readonly Step[]): Transition[] => {
  const idx = (k: StepKey) => steps.findIndex((s) => s.key === k);
  return steps.filter((s) => !s.fixed || s.key === "quoted").flatMap((from) => steps
    .filter((to) => !to.fixed && to.key !== from.key)
    .map((to) => ({ from: from.key, to: to.key, by: "staff" as const, kind: (idx(to.key) > idx(from.key) ? "forward" : "back") as MoveKind })));
};

/** Every move a person may make. A client's (requests only): submit, accept or decline the quote — accepting
 *  is final — and undo its own submit while nothing has happened since (withdraw). */
export const TRANSITIONS: Record<LifecycleKind, readonly Transition[]> = {
  request: [
    ...staffMoves(LIFECYCLES.request),
    { from: "draft", to: "submitted", by: "client", kind: "forward" },
    { from: "submitted", to: "draft", by: "client", kind: "undo" },
    { from: "quoted", to: "accepted", by: "client", kind: "forward" },
    { from: "quoted", to: "in_review", by: "client", kind: "back" },
  ],
  internal: staffMoves(LIFECYCLES.internal),
};

/** A client's request (it has a portal company) or staff's own configuration. */
export const kindOf = (portal: boolean): LifecycleKind => (portal ? "request" : "internal");

/** The steps a configuration can reach: the Beas ones only with Beas. `at`, the step a configuration stands
 *  on, always stays: Beas going away hides its steps as targets and columns, never from under a
 *  configuration already on one (else it reads as an unknown step and a SAP read moves it back). */
export const lifecycleOf = (portal: boolean, o: { beas: boolean; at?: string }): Lifecycle => {
  const kind = kindOf(portal);
  return { kind, steps: LIFECYCLES[kind].filter((s) => o.beas || s.fixed !== "beas" || s.key === o.at) };
};

/** A step and its place among the active ones, or null for a key this lifecycle lacks (an old custom
 *  step's in a `moved` event's history). */
export function stepInfo(lc: Lifecycle, key: string): StepInfo | null {
  const index = lc.steps.findIndex((s) => s.key === key);
  return index < 0 ? null : { ...lc.steps[index]!, index };
}

/** What a configuration needs to be judged: where it is and how it got there. */
export type ConfigState = {
  step: string;
  /** the client's own draft, which staff never see */
  clientPrivate: boolean;
  /** the move that entered the current step; null for the creation. `since`: something happened after it
   *  (an event, an edit) — a client's undo is only for a move nothing has followed */
  entered: { by: "staff" | "client" | "sap"; from: string; since?: boolean } | null;
};

/** Every move `actor` may make, in the table's order (staff's targets in lifecycle order; a client's forward,
 *  back, undo): the transitions out of the current step whose target is
 *  active — an undo only right after the client's own move from its target. */
export const movesFor = (lc: Lifecycle, c: ConfigState, actor: Turn): { to: StepKey; kind: MoveKind }[] => {
  const active = (k: string) => lc.steps.some((s) => s.key === k);
  if (!active(c.step)) return [];
  const ok = TRANSITIONS[lc.kind].filter((t) => t.from === c.step && t.by === actor && active(t.to)
    && (t.kind !== "undo" || (c.entered?.by === "client" && c.entered.from === t.to && !c.entered.since)));
  return ok.map(({ to, kind }) => ({ to, kind }));
};

/** A person's move as a yes/no. Fixed steps are never a target here: lifecycle.ts enterFixed is their way in. */
export const allowedMove = (lc: Lifecycle, c: ConfigState, actor: Turn, to: string): boolean =>
  movesFor(lc, c, actor).some((m) => m.to === to);

/**
 * Rule 1: where a document takes a configuration standing on `step` — `key` is the fixed step the
 * documents reached, `{ dropTo }` the furthest one once no reclamation is open. From any custom step
 * (an order on a reopened or Lost configuration still makes it Ordered), from a fixed step only forward
 * (a jump is one move), `reclamation` in and out as an overlay. Null: nothing to write — the step is not
 * active, or it would not be forward.
 */
export function fixedTarget(lc: Lifecycle, step: string, key: FixedStepKey | { dropTo: FixedStepKey }): StepKey | null {
  const cur = lc.steps.find((s) => s.key === step);
  if (typeof key === "object") {
    if (cur?.key !== "reclamation") return null;
    const rank = FIXED.get(key.dropTo)!.rank;
    return lc.steps.filter((s) => s.fixed && s.key !== "reclamation" && rankOf_(s.key) <= rank).at(-1)?.key ?? null;
  }
  const target = lc.steps.find((s) => s.key === key);
  if (!target) return null;
  if (cur?.fixed) {
    if (key === "reclamation" ? cur.key === "reclamation"
      : cur.key === "reclamation" || FIXED.get(key)!.rank <= rankOf_(cur.key)) return null;
  }
  return target.key;
}

/** Rule 4: editing a configuration — its step is custom, editable, before `quoted`, and the actor's turn.
 *  Quoting posts only from where staff may edit. */
export function canEdit(lc: Lifecycle, step: string, actor: Turn): boolean {
  const cur = stepInfo(lc, step);
  return !!cur && !cur.fixed && cur.editable && cur.index < lc.steps.findIndex((s) => s.fixed) && cur.turn === actor;
}

export type StepState = "None" | "Negative" | "Critical" | "Positive" | "Information";

/** A step's colour state, in every list and page of both apps. The order of the checks is the rule. */
export function stepState(lc: Lifecycle, step: string): StepState {
  const s = stepInfo(lc, step);
  if (!s || s.index === 0) return "None";
  if (s.outcome === "lost") return "Negative";
  if (s.key === "reclamation") return "Critical";
  if (s.outcome === "won" || s.fixed) return "Positive";
  return s.turn === "client" ? "Critical" : "Information";
}

/** UI5's 20 indication colours (1–10 Set1, 11–20 Set2). A fixed step's is its own; the custom steps get
 *  the rest in lifecycle order, so no two steps of one lifecycle share one. */
export type StepColor = number;
const FIXED_COLOR: Record<FixedStepKey, StepColor> = { quoted: 5, ordered: 6, in_production: 7, delivered: 4, invoiced: 14, reclamation: 2 };
const CUSTOM_COLORS: StepColor[] = [10, 15, 3, 8, 17, 16, 13, 18, 1, 9, 11, 12, 19, 20];

/** A step's own colour (the tag's), apart from its state. An unknown key (an old custom step) is grey-blue. */
export function stepColor(key: string): StepColor {
  if (FIXED.has(key as FixedStepKey)) return FIXED_COLOR[key as FixedStepKey];
  for (const steps of Object.values(LIFECYCLES)) {
    const i = steps.filter((s) => !s.fixed).findIndex((s) => s.key === key);
    if (i >= 0) return CUSTOM_COLORS[i]!;
  }
  return 10;
}

/** Where a request stands and whose move is next, for the portal home and both progress bars. */
export type Next = "finish" | "changes" | "answer" | "review" | "progress" | "done" | "lost";

/** The progress: the active steps without the lost ones and the reclamation overlay as `labels`, the
 *  current step's index among them, and what happens next. A lost configuration sits at the last custom
 *  step before `quoted` (where it was given up, as far as the bar can tell); a reclamation at the step it
 *  entered from — the one it drops back to — else the furthest won step before it.
 *  ponytail: an invoice raised during the reclamation is not on the bar until it drops back. */
export function journeyOf(lc: Lifecycle, c: ConfigState): { step: number; next: Next; labels: Step[] } {
  const steps = lc.steps;
  const labels = steps.filter((s) => s.key !== "reclamation" && s.outcome !== "lost");
  const cur = stepInfo(lc, c.step);
  const at = (key: string | undefined) => Math.max(0, labels.findIndex((s) => s.key === key));
  if (!cur) return { step: 0, next: "review", labels };
  const firstFixed = steps.findIndex((s) => s.fixed);
  if (cur.outcome === "lost") {
    return { step: at(steps.slice(0, firstFixed < 0 ? steps.length : firstFixed).findLast((s) => s.outcome !== "lost")?.key), next: "lost", labels };
  }
  if (cur.key === "reclamation") {
    const from = c.entered?.from && labels.some((s) => s.key === c.entered!.from && s.fixed) ? c.entered.from : undefined;
    return { step: at(from ?? steps.slice(0, cur.index).findLast((s) => s.fixed && s.key !== "quoted")?.key), next: "review", labels };
  }
  const step = at(c.step);
  const next: Next = c.clientPrivate ? "finish"
    : !cur.fixed && cur.turn === "client" ? "changes"
    : cur.key === "quoted" && cur.turn === "client" ? "answer"
    : !cur.fixed && cur.outcome === "open" ? "review"
    : cur.outcome === "won" && step === labels.length - 1 ? "done"
    : cur.fixed ? "progress"
    : "review";
  return { step, next, labels };
}

/** Sort group: 0 the client's move, 1 the supplier's, 2 a private draft, 3 finished. */
export function rankOf(next: Next): 0 | 1 | 2 | 3 {
  switch (next) {
    case "changes": case "answer": return 0;
    case "finish": return 2;
    case "done": case "lost": return 3;
    default: return 1;
  }
}
