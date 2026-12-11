// A portal request's lifecycle (spec 2026-12-11-no-quotation-table-design.md §4.2, amending
// 2026-12-06-quotations-design.md §5.4): one list of statuses fixed in code, and the moves between them. SAP keeps
// the quotation; the request keeps where the customer's order stands. No drizzle import, on purpose: the server, @confire/ui and both
// SPAs import this file (`@confire/db/lifecycle`), so the page and the server judge a move by the same code.
// The server's lifecycle.ts is the only writer of `request.status`; lifecycle-sql.ts mirrors these rules in SQL
// by mapping every status through them.

export type StepKey = "quoted" | "accepted" | "ordered" | "in_production" | "delivered" | "invoiced"
  | "reclamation" | "declined";
/** The statuses only SAP's (and Beas') documents enter. `quoted` is entered by posting alone. */
export type FixedStepKey = "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
/** A status: whose move it is, how it ends, and — for the fixed ones — which system's documents enter it
 *  (lifecycle.ts enterFixed is their only way in). */
export type Step = { key: StepKey; turn: Turn; outcome: Outcome; fixed?: "sap" | "beas" };
export type StepInfo = Step & { index: number };
/** The lifecycle as the rules read it: `steps` are the active ones (lifecycleOf). */
export type Lifecycle = { steps: Step[] };

/** The fixed steps, in their one order. Each is entered only by its document (lifecycle.ts enterFixed). */
export const FIXED_STEPS: readonly { key: FixedStepKey; needs: "sap" | "beas"; outcome: Outcome }[] = [
  { key: "ordered", needs: "sap", outcome: "won" },
  { key: "in_production", needs: "beas", outcome: "won" },
  { key: "delivered", needs: "sap", outcome: "won" },
  { key: "invoiced", needs: "sap", outcome: "won" },
  // An overlay, not a further step: on while a Beas reclamation is open, back to the furthest step after.
  { key: "reclamation", needs: "beas", outcome: "won" },
];
const FIXED = new Map(FIXED_STEPS.map((f, i) => [f.key, { ...f, rank: i }]));
const rankOf = (k: StepKey) => FIXED.get(k as FixedStepKey)!.rank;
const custom = (key: StepKey, outcome: Outcome = "open"): Step => ({ key, turn: "staff", outcome });
const fixed = (key: FixedStepKey, turn: Turn = "staff"): Step =>
  ({ key, turn, outcome: FIXED.get(key)!.outcome, fixed: FIXED.get(key)!.needs });

export const LIFECYCLE: readonly Step[] = [
  // posted (markPosted): the customer's answer awaited. Before it, a request is `draft` or `submitted` (canSubmit
  // and the rest below), which no document moves.
  { key: "quoted", turn: "client", outcome: "open" },
  custom("accepted"),
  fixed("ordered"), fixed("in_production"), fixed("delivered"), fixed("invoiced"), fixed("reclamation"),
  // the customer said no, or staff will not quote what it sent
  custom("declined", "lost"),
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
  /** posted from a portal customer's request */
  fromPortal: boolean;
  /** the move that entered the current step; null for the creation */
  entered: { by: "staff" | "client" | "sap"; from: string } | null;
};

/** A SAP quotation Confire has no side of yet, as the rules judge it: at `quoted`, where its side starts. */
export const SAP_MADE: QuotationState = { step: "quoted", fromPortal: false, entered: null };

/** Every move `actor` may make — the only steps a person moves a quotation to; SAP's documents move the rest.
 *  Answers apply to a portal customer's quotation alone: once quoted, it is accepted or declined — by the customer
 *  in the portal, or by staff recording the answer. Accepting is final. */
export const movesFor = (lc: Lifecycle, s: QuotationState, _actor: Turn): StepKey[] => {
  const active = (k: string) => lc.steps.some((x) => x.key === k);
  if (!s.fromPortal || s.step !== "quoted" || !active(s.step)) return [];
  return (["accepted", "declined"] as const).filter(active);
};

/** A person's move as a yes/no. Fixed steps are never a target here: lifecycle.ts enterFixed is their way in. */
export const allowedMove = (lc: Lifecycle, s: QuotationState, actor: Turn, to: string): boolean =>
  movesFor(lc, s, actor).some((m) => m === to);

// --- the request (spec 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md) --------------

/** `draft`: the customer's, unsent, which staff never see; `submitted`: staff's to post or decline; then the
 *  lifecycle (`reclamation` an overlay). */
export const REQUEST_STATUSES = [
  "draft", "submitted", "quoted", "accepted", "declined", "ordered", "in_production", "delivered", "invoiced", "reclamation",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
/** A request as its rules judge it. `submitted.since`: something happened after the last Submit (an event, an
 *  edit) — a Withdraw is only for a submit nothing has followed. `answered`: it left `quoted` by an answer (the
 *  customer's, or staff recording it), not by a document. */
export type RequestState = { status: RequestStatus; submitted: { since: boolean } | null; answered: boolean };

/** Whose a request's configurations are to write: the customer's while a draft, staff's once sent (they configure
 *  its lines as they post it). Quoted, it is frozen as sent: SAP holds the quotation. Its header and lines only
 *  ever the customer's (requests.ts). */
export const canEditRequest = (status: RequestStatus, actor: Turn): boolean =>
  actor === "client" ? status === "draft" : status === "submitted";
/** The customer sends its draft to the supplier. */
export const canSubmit = (status: RequestStatus, actor: Turn): boolean => actor === "client" && status === "draft";
/** The customer takes its sent request back while nothing has happened since its submit. */
export const canWithdraw = (s: RequestState, actor: Turn): boolean =>
  actor === "client" && s.status === "submitted" && s.submitted?.since === false;
/** Staff will not quote what the customer sent. */
export const canDecline = (status: RequestStatus, actor: Turn): boolean => actor === "staff" && status === "submitted";
/** The customer's answer to its quoted request, or staff recording it: accepted or declined, once. Accepting is
 *  final; a document still moves a declined one on (fixedTarget). */
export const answersFor = (s: RequestState): ("accepted" | "declined")[] =>
  s.status === "quoted" ? ["accepted", "declined"] : [];

const EVERY = lifecycleOf({ beas: true });
/** A request's status as every list, card and page draws it: a step tag (`UI_STEP_<STATUS>`), its own colours. */
export const requestStepView = (status: string): { key: string; state: StepState; color: StepColor } =>
  status === "draft" ? { key: status, state: "None", color: 10 }
    : status === "submitted" ? { key: status, state: "Information", color: 9 }
    : { key: status, state: stepState(EVERY, status), color: stepColor(status) };

/**
 * Rule 1: where a document takes a request standing on `step` — `key` is the fixed step the documents
 * reached, `{ dropTo }` the furthest one once no reclamation is open. From `quoted`, `accepted` or `declined`
 * (an order on a declined quotation still makes it Ordered), from a fixed step only forward (a jump is one
 * move), `reclamation` in and out as an overlay. Null: nothing to write — not posted yet (`draft`,
 * `submitted`), the step is not active, or it would not be forward.
 */
export function fixedTarget(lc: Lifecycle, step: string, key: FixedStepKey | { dropTo: FixedStepKey }): StepKey | null {
  const cur = lc.steps.find((s) => s.key === step);
  if (typeof key === "object") {
    if (cur?.key !== "reclamation") return null;
    const rank = FIXED.get(key.dropTo)!.rank;
    return lc.steps.filter((s) => s.fixed && s.key !== "reclamation" && rankOf(s.key) <= rank).at(-1)?.key ?? null;
  }
  const target = lc.steps.find((s) => s.key === key);
  if (!target || !cur) return null;
  if (cur.fixed) {
    if (key === "reclamation" ? cur.key === "reclamation"
      : cur.key === "reclamation" || FIXED.get(key)!.rank <= rankOf(cur.key)) return null;
  }
  return target.key;
}

export type StepState = "None" | "Negative" | "Critical" | "Positive" | "Information";

/** A step's colour state, in every list and page of both apps. The order of the checks is the rule. */
export function stepState(lc: Lifecycle, step: string): StepState {
  const s = stepInfo(lc, step);
  if (!s) return "None";
  if (s.outcome === "lost") return "Negative";
  if (s.key === "reclamation") return "Critical";
  // quoted: posted, the customer's turn, yet a good place to stand (not "Critical")
  if (s.outcome === "won" || s.fixed || s.key === "quoted") return "Positive";
  return s.turn === "client" ? "Critical" : "Information";
}

/** UI5's 20 indication colours (1–10 Set1, 11–20 Set2), one per step, none shared. */
export type StepColor = number;
const COLOR: Record<StepKey, StepColor> = {
  quoted: 5, accepted: 8, ordered: 6, in_production: 7, delivered: 4, invoiced: 14, reclamation: 2, declined: 17,
};

/** A step's own colour (the tag's), apart from its state. An unknown key (an old step) is grey-blue. */
export const stepColor = (key: string): StepColor => COLOR[key as StepKey] ?? 10;
