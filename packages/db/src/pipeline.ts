// Pipelines (spec 2026-11-23-sales-lifecycle-crm-design.md §5.2, §5.4): the pure rules of where a
// configuration may go, who may move it and who may edit it. No drizzle import, on purpose: the server,
// @confire/ui and both SPAs import this file (`@confire/db/pipeline`), so the page and the server judge a
// move by the same code. lifecycle.ts is the only writer; pipeline-sql.ts mirrors these rules in SQL by
// mapping every (pipeline, step) through them.

export type FixedStepKey = "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation";
export type Turn = "staff" | "client";
export type Outcome = "open" | "won" | "lost";
export type PipelineStep = {
  /** stable; a fixed step's is its catalog key, a custom one's generated on add (newStepKey) */
  key: string;
  /** custom only; absent = translated by key (fixed and seeded steps) */
  label?: string;
  fixed?: FixedStepKey;
  /** custom only; default staff */
  turn?: Turn;
  /** custom only; default open */
  outcome?: Outcome;
  /** custom only; default true — "configurations can be edited here" */
  editable?: boolean;
  /** flag a configuration sitting here longer */
  stallDays?: number;
  /** "passed when", shown on the board and the configuration's page */
  criteria?: string[];
};
export type PipelineKind = "config" | "deal";
export type DefaultFor = "portal" | "internal" | "deal";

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
const fixed = (key: FixedStepKey): PipelineStep => ({ key, fixed: key });

/** A Beas step: reachable only while the workspace has Beas. */
export const needsBeas = (s: PipelineStep): boolean => !!s.fixed && FIXED.get(s.fixed)?.needs === "beas";
/** The fixed steps in catalog order, each once (pipelineProblems names which is wrong; the canvas only asks). */
export const fixedInOrder = (steps: PipelineStep[]): boolean => {
  const ranks = steps.flatMap((s) => (s.fixed ? [FIXED.get(s.fixed)!.rank] : []));
  return ranks.every((r, i) => i === 0 || r > ranks[i - 1]!);
};
/** What configurations can be created on: a custom, open, editable step. */
const canStart = (s: PipelineStep | undefined): boolean =>
  !!s && !s.fixed && (s.outcome ?? "open") === "open" && s.editable !== false;

/** Every workspace's two pipelines (afterCreateOrganization; migration 0030 seeds the older ones — a test
 *  keeps the two equal). Keys are today's status names, so they are translated by key in every app. */
export const SEEDED_PIPELINES = {
  requests: {
    name: "Requests", defaultFor: "portal" as DefaultFor, steps: [
      { key: "draft", turn: "client" },
      // staff accept a request (Submitted → In review, which assigns them) before editing or quoting it
      { key: "submitted", turn: "staff", editable: false },
      { key: "in_review", turn: "staff" },
      fixed("quoted"),
      { key: "accepted", turn: "staff" },
      fixed("ordered"), fixed("in_production"), fixed("delivered"), fixed("invoiced"), fixed("reclamation"),
      { key: "declined", turn: "staff", outcome: "lost" },
    ] as PipelineStep[],
  },
  quotes: {
    name: "Quotes", defaultFor: "internal" as DefaultFor, steps: [
      { key: "draft", turn: "staff" },
      fixed("quoted"), fixed("ordered"), fixed("in_production"), fixed("delivered"), fixed("invoiced"), fixed("reclamation"),
      { key: "lost", turn: "staff", outcome: "lost" },
    ] as PipelineStep[],
  },
} as const;

/** What a configuration needs to be judged: is it a client's request, where it is, how it got there. */
export type ConfigState = {
  step: string;
  /** a client's request (a portal company); without one every custom step is staff's */
  portal: boolean;
  /** the client's own draft, which staff never see */
  clientPrivate: boolean;
  /** the move that entered the current step; null for the creation. `since`: something happened after it
   *  (an event, an edit) — a client's undo is only for a move nothing has followed */
  entered: { by: "staff" | "client" | "sap"; from: string; since?: boolean } | null;
};
export type StepInfo = PipelineStep & { turn: Turn; outcome: Outcome; editable: boolean; index: number };

/** The steps a workspace can reach: the Beas ones only with Beas. `at`, the step a configuration stands
 *  on, always stays: Beas going away hides its steps as targets and columns, never from under a
 *  configuration already on one (else it reads as an unknown step and a SAP read moves it back). */
export const activeSteps = (steps: PipelineStep[], o: { beas: boolean; at?: string }): PipelineStep[] =>
  o.beas ? steps : steps.filter((s) => s.key === o.at || !needsBeas(s));

/** A step with its defaults resolved. `quoted` is the client's turn on a client's request (it answers
 *  the quote), staff's otherwise; the other fixed steps are staff's. */
export function stepInfo(steps: PipelineStep[], key: string, portal: boolean): StepInfo | null {
  const index = steps.findIndex((s) => s.key === key);
  if (index < 0) return null;
  const s = steps[index]!;
  if (s.fixed) {
    return { ...s, index, editable: false, outcome: FIXED.get(s.fixed)!.outcome,
      turn: s.fixed === "quoted" && portal ? "client" : "staff" };
  }
  return { ...s, index, editable: s.editable ?? true, outcome: s.outcome ?? "open", turn: portal ? s.turn ?? "staff" : "staff" };
}

const firstFixed = (steps: PipelineStep[]) => {
  const i = steps.findIndex((s) => s.fixed);
  return i < 0 ? steps.length : i;
};

export type MoveKind = "forward" | "back" | "undo";

/** Rule 3: a client's moves. Only while it is the client's turn: forward to the next step if it is custom
 *  (submit; accept the quote), back from `quoted` to the nearest custom step before it (decline the quote) —
 *  and the undo of its own last move out of a client custom step while nothing has happened since (withdraw). */
function clientMoves(steps: PipelineStep[], c: ConfigState): { to: string; kind: MoveKind }[] {
  if (!c.portal) return [];
  const cur = stepInfo(steps, c.step, true);
  if (!cur) return [];
  const out: { to: string; kind: MoveKind }[] = [];
  if (cur.turn === "client") {
    const next = steps[cur.index + 1];
    if (next && !next.fixed) out.push({ to: next.key, kind: "forward" });
    if (cur.fixed === "quoted") {
      const back = steps.slice(0, cur.index).findLast((s) => !s.fixed);
      if (back) out.push({ to: back.key, kind: "back" });
    }
  }
  const from = c.entered?.by === "client" && !c.entered.since ? stepInfo(steps, c.entered.from, true) : null;
  if (from && !from.fixed && from.turn === "client" && from.key !== c.step) out.push({ to: from.key, kind: "undo" });
  return out;
}

/** Rule 2: staff move to any custom step, forward or back — from a custom step or `quoted`; past `quoted`
 *  the documents decide (rule 1). */
function staffMoves(steps: PipelineStep[], c: ConfigState): { to: string; kind: MoveKind }[] {
  const cur = stepInfo(steps, c.step, c.portal);
  if (!cur || (cur.fixed && cur.fixed !== "quoted")) return [];
  return steps.flatMap((s, i) => (s.fixed || s.key === c.step ? [] : [{ to: s.key, kind: (i > cur.index ? "forward" : "back") as MoveKind }]));
}

/** Every move `actor` may make, in pipeline order (a client's: forward, back, undo). `steps` are the
 *  active ones (activeSteps). */
export const movesFor = (steps: PipelineStep[], c: ConfigState, actor: Turn): { to: string; kind: MoveKind }[] =>
  actor === "staff" ? staffMoves(steps, c) : clientMoves(steps, c);

/** Rules 2 and 3 as a yes/no. Fixed steps are never a target here: lifecycle.ts enterFixed is their way in. */
export const allowedMove = (steps: PipelineStep[], c: ConfigState, actor: Turn, to: string): boolean =>
  movesFor(steps, c, actor).some((m) => m.to === to);

/**
 * Rule 1: where a document takes a configuration standing on `step` — `key` is the fixed step the
 * documents reached, `{ dropTo }` the furthest one once no reclamation is open. From any custom step
 * (an order on a reopened or Lost configuration still makes it Ordered), from a fixed step only forward
 * (a jump is one move), `reclamation` in and out as an overlay. Null: nothing to write — the pipeline
 * lacks the step, or it would not be forward. `steps` are the active ones, the current kept.
 */
export function fixedTarget(steps: PipelineStep[], step: string, key: FixedStepKey | { dropTo: FixedStepKey }): string | null {
  const cur = steps.find((s) => s.key === step);
  if (typeof key === "object") {
    if (cur?.fixed !== "reclamation") return null;
    const rank = FIXED.get(key.dropTo)!.rank;
    return steps.filter((s) => s.fixed && s.fixed !== "reclamation" && FIXED.get(s.fixed)!.rank <= rank).at(-1)?.key ?? null;
  }
  const target = steps.find((s) => s.fixed === key);
  if (!target) return null;
  if (cur?.fixed) {
    if (key === "reclamation" ? cur.fixed === "reclamation"
      : cur.fixed === "reclamation" || FIXED.get(key)!.rank <= FIXED.get(cur.fixed)!.rank) return null;
  }
  return target.key;
}

/** Rule 4: editing a configuration — its step is custom, editable, sits before the pipeline's first fixed
 *  step, and is the actor's turn. Quoting posts only from where staff may edit. */
export function canEdit(steps: PipelineStep[], c: Pick<ConfigState, "step" | "portal">, actor: Turn): boolean {
  const cur = stepInfo(steps, c.step, c.portal);
  return !!cur && !cur.fixed && cur.editable && cur.index < firstFixed(steps) && cur.turn === actor;
}

export type StepState = "None" | "Negative" | "Critical" | "Positive" | "Information";

/** A step's colour, in every list and page of both apps (spec §5.4). The order of the checks is the rule. */
export function stepState(steps: PipelineStep[], c: Pick<ConfigState, "step" | "portal">): StepState {
  const s = stepInfo(steps, c.step, c.portal);
  if (!s) return "None";
  if (s.index === 0) return "None";
  if (s.outcome === "lost") return "Negative";
  if (s.fixed === "reclamation") return "Critical";
  if (s.outcome === "won" || s.fixed) return "Positive";
  return s.turn === "client" ? "Critical" : "Information";
}

/** UI5's 20 indication colours (1–10 Set1, 11–20 Set2: dark red, red, yellow, green, blue, teal,
 *  purple, pink, black/white, grey). A fixed step's is its own in every pipeline; the rest go to the
 *  custom steps in pipeline order, so no two steps of one pipeline share one. */
export type StepColor = number;
const FIXED_COLOR: Record<FixedStepKey, StepColor> = { quoted: 5, ordered: 6, in_production: 7, delivered: 4, invoiced: 14, reclamation: 2 };
const CUSTOM_COLORS: StepColor[] = [10, 15, 3, 8, 17, 16, 13, 18, 1, 9, 11, 12, 19, 20];

/** A step's own colour (the tag's), apart from its state (whose turn, won or lost). */
export function stepColor(steps: PipelineStep[], key: string): StepColor {
  const s = steps.find((x) => x.key === key);
  if (s?.fixed) return FIXED_COLOR[s.fixed];
  // ponytail: a pipeline past 14 custom steps wraps and repeats colours; UI5 has no more.
  const i = steps.filter((x) => !x.fixed).findIndex((x) => x.key === key);
  return i < 0 ? 10 : CUSTOM_COLORS[i % CUSTOM_COLORS.length]!;
}

/** Where a request stands and whose move is next, for the portal home and both progress bars. */
export type Next = "finish" | "changes" | "answer" | "review" | "progress" | "done" | "lost";

/** The progress: the active steps without the lost ones and the reclamation overlay as `labels`, the
 *  current step's index among them, and what happens next. A lost configuration sits at the last custom
 *  step before the first fixed one (where it was given up, as far as the bar can tell); a reclamation at
 *  the step it entered from — the one it drops back to — else the furthest won step before it.
 *  ponytail: an invoice raised during the reclamation is not on the bar until it drops back.
 *  `steps` are the active ones. */
export function journeyOf(steps: PipelineStep[], c: ConfigState): { step: number; next: Next; labels: PipelineStep[] } {
  const labels = steps.filter((s) => s.fixed !== "reclamation" && (s.fixed || (s.outcome ?? "open") !== "lost"));
  const cur = stepInfo(steps, c.step, c.portal);
  const at = (key: string | undefined) => Math.max(0, labels.findIndex((s) => s.key === key));
  if (!cur) return { step: 0, next: "review", labels };
  if (cur.outcome === "lost") {
    return { step: at(steps.slice(0, firstFixed(steps)).findLast((s) => (s.outcome ?? "open") !== "lost")?.key), next: "lost", labels };
  }
  if (cur.fixed === "reclamation") {
    const from = c.entered?.from && labels.some((s) => s.key === c.entered!.from && s.fixed) ? c.entered.from : undefined;
    return { step: at(from ?? steps.slice(0, cur.index).findLast((s) => s.fixed && s.fixed !== "quoted")?.key), next: "review", labels };
  }
  const step = at(c.step);
  const next: Next = c.clientPrivate ? "finish"
    : !cur.fixed && cur.turn === "client" ? "changes"
    : cur.fixed === "quoted" && cur.turn === "client" ? "answer"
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

/** The seeded custom steps' keys: translated by key, so they need no label. */
const SEEDED_KEYS = new Set(Object.values(SEEDED_PIPELINES).flatMap((p) => p.steps.filter((s) => !s.fixed).map((s) => s.key)));

export type PipelineProblem = { field: string; code: string; args?: string[] };

/** Everything wrong with a pipeline, all at once — the gate on save (checkModel's pattern). `field` is
 *  `<stepKey>:<field>` or `other`; `code` a text key (PIPELINE_<CODE>) each app translates. */
export function pipelineProblems(
  steps: PipelineStep[], kind: PipelineKind, o: { sap: boolean; portalDefault: boolean },
): PipelineProblem[] {
  const out: PipelineProblem[] = [];
  const seen = new Set<string>();
  const fixedSeen = new Set<FixedStepKey>();
  let lastRank = -1;
  const customOnly = kind === "deal" || !o.sap;
  for (const s of steps) {
    if (s.stallDays !== undefined && !(Number.isInteger(s.stallDays) && s.stallDays > 0))
      out.push({ field: `${s.key}:stallDays`, code: "PIPELINE_STALL_DAYS" });
    if (seen.has(s.key)) out.push({ field: `${s.key}:key`, code: "PIPELINE_KEY_TAKEN", args: [s.key] });
    seen.add(s.key);
    if (s.fixed) {
      const f = FIXED.get(s.fixed);
      if (!f) { out.push({ field: `${s.key}:fixed`, code: "PIPELINE_FIXED_UNKNOWN", args: [s.fixed] }); continue; }
      if (customOnly) out.push({ field: `${s.key}:fixed`, code: "PIPELINE_CUSTOM_ONLY" });
      if (s.key !== s.fixed) out.push({ field: `${s.key}:key`, code: "PIPELINE_FIXED_KEY" });
      if (fixedSeen.has(s.fixed)) out.push({ field: `${s.key}:fixed`, code: "PIPELINE_FIXED_TWICE" });
      else if (f.rank < lastRank) out.push({ field: `${s.key}:fixed`, code: "PIPELINE_FIXED_ORDER" });
      fixedSeen.add(s.fixed);
      lastRank = Math.max(lastRank, f.rank);
      // A fixed step's name, turn and outcome are the catalog's.
      if (s.label !== undefined || s.turn !== undefined || s.outcome !== undefined || s.editable !== undefined)
        out.push({ field: `${s.key}:fixed`, code: "PIPELINE_FIXED_CUSTOM_FIELD" });
      continue;
    }
    // Lifecycle and the SQL match fixed steps by `fixed`, but a custom key equal to a fixed one would still
    // read as one in a `moved` event's `to`.
    if (FIXED.has(s.key as FixedStepKey) || !/^[a-z0-9_]{1,40}$/.test(s.key))
      out.push({ field: `${s.key}:key`, code: "PIPELINE_KEY_INVALID", args: [s.key] });
    if (s.label === undefined ? !SEEDED_KEYS.has(s.key) : s.label.trim().length < 1 || s.label.trim().length > 60)
      out.push({ field: `${s.key}:label`, code: "PIPELINE_LABEL_LENGTH" });
  }
  // Configurations are created on the first step: it must be one they can be worked on.
  if (!canStart(steps[0])) out.push({ field: "other", code: "PIPELINE_FIRST_CUSTOM" });
  if (kind === "config" && o.sap && !fixedSeen.has("quoted")) out.push({ field: "other", code: "PIPELINE_NEEDS_QUOTED" });
  // Beas hangs a reclamation off the sales order's line (verified on hera, doc-chain.ts): no order, no overlay.
  if (fixedSeen.has("reclamation") && !fixedSeen.has("ordered"))
    out.push({ field: "reclamation:fixed", code: "PIPELINE_RECLAMATION_ALONE" });
  if (!steps.some((s) => !s.fixed && (s.outcome ?? "open") === "open")) out.push({ field: "other", code: "PIPELINE_NO_OPEN_STEP" });
  // Else clients create requests they can never edit, or never submit (a client moves forward only onto
  // a custom step).
  if (o.portalDefault && (steps[0]?.fixed || steps[0]?.turn !== "client" || !steps[1] || steps[1].fixed))
    out.push({ field: "other", code: "PIPELINE_PORTAL_CLIENT_FIRST" });
  return out;
}

/** The list moved: `from` taken out and put at `to`. */
export function applyMove(steps: PipelineStep[], from: number, to: number): PipelineStep[] {
  const next = [...steps];
  const [s] = next.splice(from, 1);
  next.splice(to, 0, s!);
  return next;
}

/** The canvas's drag gate (ParamsTab's canDrop pattern): only a custom step moves, and only where the
 *  result keeps a custom step first and the fixed steps in catalog order. */
export function canDrop(steps: PipelineStep[], from: number, to: number): boolean {
  if (!steps[from] || steps[from]!.fixed || to < 0 || to >= steps.length || from === to) return false;
  const next = applyMove(steps, from, to);
  return canStart(next[0]) && fixedInOrder(next);
}

/** A custom step's key: generated on add, never changed after. */
export function newStepKey(steps: PipelineStep[]): string {
  for (;;) {
    const key = `s_${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
    if (!steps.some((s) => s.key === key)) return key;
  }
}
