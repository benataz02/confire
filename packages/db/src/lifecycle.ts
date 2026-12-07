// A quotation's lifecycle (spec 2026-12-06-quotations-design.md §5.4): one list of statuses fixed in code for
// every quotation, and the moves between them. No drizzle import, on purpose: the server, @confire/ui and both
// SPAs import this file (`@confire/db/lifecycle`), so the page and the server judge a move by the same code.
// The server's lifecycle.ts is the only writer; lifecycle-sql.ts mirrors these rules in SQL by mapping every
// step through them.

export type StepKey = "draft" | "quoted" | "accepted" | "ordered" | "in_production" | "delivered" | "invoiced"
  | "reclamation" | "declined";
export type FixedStepKey = "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
/** A status: whose move it is, how it ends, and — for the fixed ones — which system's documents enter it
 *  (lifecycle.ts enterFixed is their only way in). */
export type Step = { key: StepKey; turn: Turn; outcome: Outcome; fixed?: "sap" | "beas" };
export type StepInfo = Step & { index: number };
/** The lifecycle as the rules read it: `steps` are the active ones (lifecycleOf). */
export type Lifecycle = { steps: Step[] };
export type MoveKind = "forward" | "back";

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
const custom = (key: StepKey, outcome: Outcome = "open"): Step => ({ key, turn: "staff", outcome });
const fixed = (key: FixedStepKey, turn: Turn = "staff"): Step =>
  ({ key, turn, outcome: FIXED.get(key)!.outcome, fixed: FIXED.get(key)!.needs });

export const LIFECYCLE: readonly Step[] = [
  // every quotation not posted to SAP; the customer's while client_private (canEdit), staff's otherwise
  custom("draft"),
  // posted: the customer answers the quote
  fixed("quoted", "client"),
  custom("accepted"),
  fixed("ordered"), fixed("in_production"), fixed("delivered"), fixed("invoiced"), fixed("reclamation"),
  // the customer said no, or staff gave up
  custom("declined", "lost"),
];

type Transition = { from: StepKey; to: StepKey; by: Turn; kind: MoveKind };

/** Staff: from any custom step or `quoted` (leaving it is a reopen) to any other custom step, forward or back;
 *  past `quoted` the documents decide. */
const staffMoves = (steps: readonly Step[]): Transition[] => {
  const idx = (k: StepKey) => steps.findIndex((s) => s.key === k);
  return steps.filter((s) => !s.fixed || s.key === "quoted").flatMap((from) => steps
    .filter((to) => !to.fixed && to.key !== from.key)
    .map((to) => ({ from: from.key, to: to.key, by: "staff" as const, kind: (idx(to.key) > idx(from.key) ? "forward" : "back") as MoveKind })));
};

/** Every move a person may make. The customer's: on a posted quotation, accept (final) or request changes.
 *  Submit and Withdraw are not moves: they flip `client_private` on a draft (canSubmit, canWithdraw). */
export const TRANSITIONS: readonly Transition[] = [
  ...staffMoves(LIFECYCLE),
  { from: "quoted", to: "accepted", by: "client", kind: "forward" },
  { from: "quoted", to: "draft", by: "client", kind: "back" },
];

/** The steps a quotation can reach: the Beas ones only with Beas. `at`, the step a quotation stands on, always
 *  stays: Beas going away hides its steps as targets and columns, never from under a quotation already on
 *  one (else it reads as an unknown step and a SAP read moves it back). */
export const lifecycleOf = (o: { beas: boolean; at?: string }): Lifecycle =>
  ({ steps: LIFECYCLE.filter((s) => o.beas || s.fixed !== "beas" || s.key === o.at) });

/** A step and its place among the active ones, or null for a key the lifecycle lacks (an old step's in a
 *  `moved` event's history). */
export function stepInfo(lc: Lifecycle, key: string): StepInfo | null {
  const index = lc.steps.findIndex((s) => s.key === key);
  return index < 0 ? null : { ...lc.steps[index]!, index };
}

/** What a quotation needs to be judged: where it is and how it got there. */
export type QuotationState = {
  step: string;
  /** the customer's own unsent draft, which staff never see */
  clientPrivate: boolean;
  /** a portal customer made it */
  fromPortal: boolean;
  /** it is in SAP */
  posted: boolean;
  /** the move that entered the current step; null for the creation */
  entered: { by: "staff" | "client" | "sap"; from: string } | null;
  /** the customer's last Submit; null if never. `since`: something happened after it (an event, an edit) —
   *  a Withdraw is only for a submit nothing has followed */
  submitted: { since: boolean } | null;
};

/** A SAP quotation Confire has no side of yet, as the rules judge it: at `quoted`, where its side starts. */
export const SAP_MADE: QuotationState = { step: "quoted", clientPrivate: false, fromPortal: false, posted: true, entered: null, submitted: null };

/** Every move `actor` may make, in the table's order (staff's targets in lifecycle order; the customer's
 *  forward, back): the transitions out of the current step whose target is active. */
export const movesFor = (lc: Lifecycle, s: QuotationState, actor: Turn): { to: StepKey; kind: MoveKind }[] => {
  const active = (k: string) => lc.steps.some((x) => x.key === k);
  if (!active(s.step)) return [];
  return TRANSITIONS.filter((t) => t.from === s.step && t.by === actor && active(t.to)).map(({ to, kind }) => ({ to, kind }));
};

/** A person's move as a yes/no. Fixed steps are never a target here: lifecycle.ts enterFixed is their way in. */
export const allowedMove = (lc: Lifecycle, s: QuotationState, actor: Turn, to: string): boolean =>
  movesFor(lc, s, actor).some((m) => m.to === to);

/** The customer sends its private draft to the supplier. */
export const canSubmit = (s: QuotationState, actor: Turn): boolean =>
  actor === "client" && s.step === "draft" && s.clientPrivate;

/** The customer takes its sent draft back while nothing has happened since its submit. */
export const canWithdraw = (s: QuotationState, actor: Turn): boolean =>
  actor === "client" && s.step === "draft" && !s.clientPrivate && s.fromPortal && !s.posted && s.submitted?.since === false;

/**
 * Rule 1: where a document takes a quotation standing on `step` — `key` is the fixed step the documents
 * reached, `{ dropTo }` the furthest one once no reclamation is open. From any custom step (an order on a
 * reopened or declined quotation still makes it Ordered), from a fixed step only forward (a jump is one
 * move), `reclamation` in and out as an overlay. Null: nothing to write — the step is not active, or it
 * would not be forward.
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

/** Rule 4: editing a quotation — only its draft (the one custom step before `quoted`): the customer's while
 *  private, staff's otherwise. Posting happens only from where staff may edit. */
export function canEdit(lc: Lifecycle, s: Pick<QuotationState, "step" | "clientPrivate">, actor: Turn): boolean {
  const cur = stepInfo(lc, s.step);
  return !!cur && !cur.fixed && cur.index < lc.steps.findIndex((x) => x.fixed) && actor === (s.clientPrivate ? "client" : "staff");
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

/** UI5's 20 indication colours (1–10 Set1, 11–20 Set2), one per step, none shared. */
export type StepColor = number;
const COLOR: Record<StepKey, StepColor> = {
  draft: 10, quoted: 5, accepted: 8, ordered: 6, in_production: 7, delivered: 4, invoiced: 14, reclamation: 2, declined: 17,
};

/** A step's own colour (the tag's), apart from its state. An unknown key (an old step) is grey-blue. */
export const stepColor = (key: string): StepColor => COLOR[key as StepKey] ?? 10;

/** Where a quotation stands and whose move is next, for the portal home and both progress bars. */
export type Next = "finish" | "answer" | "review" | "progress" | "done" | "lost";

/** The progress: the active steps without the lost ones and the reclamation overlay as `labels`, the
 *  current step's index among them, and what happens next. A declined quotation sits at the draft (where it
 *  was given up, as far as the bar can tell); a reclamation at the step it entered from — the one it drops
 *  back to — else the furthest won step before it.
 *  ponytail: an invoice raised during the reclamation is not on the bar until it drops back. */
export function journeyOf(lc: Lifecycle, s: QuotationState): { step: number; next: Next; labels: Step[] } {
  const steps = lc.steps;
  const labels = steps.filter((x) => x.key !== "reclamation" && x.outcome !== "lost");
  const cur = stepInfo(lc, s.step);
  const at = (key: string | undefined) => Math.max(0, labels.findIndex((x) => x.key === key));
  if (!cur) return { step: 0, next: "review", labels };
  if (cur.outcome === "lost") return { step: 0, next: "lost", labels };
  if (cur.key === "reclamation") {
    const from = s.entered?.from && labels.some((x) => x.key === s.entered!.from && x.fixed) ? s.entered.from : undefined;
    return { step: at(from ?? steps.slice(0, cur.index).findLast((x) => x.fixed && x.key !== "quoted")?.key), next: "review", labels };
  }
  const step = at(s.step);
  const next: Next = cur.key === "draft" ? (s.clientPrivate ? "finish" : "review")
    : cur.key === "quoted" ? "answer"
    : cur.outcome === "won" && step === labels.length - 1 ? "done"
    : cur.fixed ? "progress"
    : "review";
  return { step, next, labels };
}

/** Sort group: 0 the customer's move, 1 the supplier's, 2 a private draft, 3 finished. */
export function rankOf(next: Next): 0 | 1 | 2 | 3 {
  switch (next) {
    case "answer": return 0;
    case "finish": return 2;
    case "done": case "lost": return 3;
    default: return 1;
  }
}
