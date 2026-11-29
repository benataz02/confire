// The CRM's rules (spec 2026-11-23-sales-lifecycle-crm-design.md §5.3): deal pipelines, channel rules,
// the calling desk's outcomes. Pure, no drizzle — the server and the app import this file
// (`@confire/db/crm`), so the page disables what the server would refuse by the same code. The writers
// are the server's pipelines.ts, deals.ts and crm.ts; configurations never pass through here.

// --- pipelines ------------------------------------------------------------------------------------

export type DealOutcome = "open" | "won" | "lost";
export type DealStep = {
  /** stable, generated on add */
  key: string;
  /** absent = translated by key (the seeded steps) */
  label?: string;
  /** default open */
  outcome?: DealOutcome;
  /** flag a deal sitting here longer */
  stallDays?: number;
  /** "passed when", shown on the board and the deal's page */
  criteria?: string[];
};

/** Every workspace's starting pipeline (auth.ts' hook, migration 0034 for the ones made before). Its
 *  name and step labels are stored absent/English and shown translated while unchanged. */
export const SEEDED_PIPELINE_NAME = "New customers";
export const SEEDED_STEPS: readonly DealStep[] = [
  { key: "demo_booked" },
  { key: "demo_held", stallDays: 50 },
  { key: "offer_sent", stallDays: 50 },
  { key: "won", outcome: "won" },
  { key: "lost", outcome: "lost" },
];
const SEEDED_KEYS = new Set(SEEDED_STEPS.map((s) => s.key));

export const outcomeOf = (s: DealStep): DealOutcome => s.outcome ?? "open";
/** The text key a seeded step is shown by. */
export const seededStepText = (key: string) => `CRM_STEP_${key.toUpperCase()}`;
export const dealStepLabel = (s: DealStep, t: (key: string) => string): string =>
  s.label ?? (SEEDED_KEYS.has(s.key) ? t(seededStepText(s.key)) : s.key);
export const pipelineName = (name: string, t: (key: string) => string): string =>
  name === SEEDED_PIPELINE_NAME ? t("CRM_PIPELINE_SEEDED") : name;

/** A key no step of `steps` has: what the canvas gives a step it adds. */
export function newStepKey(steps: readonly DealStep[]): string {
  const taken = new Set(steps.map((s) => s.key));
  let n = steps.length + 1;
  while (taken.has(`s${n}`)) n++;
  return `s${n}`;
}

/** One thing wrong with a pipeline. `step` null = the pipeline as a whole. `code` is a text key both
 *  bundles carry (the app's and the server's). */
export type PipelineProblem = { step: string | null; field: "key" | "label" | "outcome" | "stallDays" | "steps"; code: string };

export const PIPELINE_MAX_STEPS = 30;

/** Every problem at once — the gate on save (checkModel's pattern): keys unique; the first step open;
 *  at least one won and one lost step; labels 1–60 characters (a step that is not seeded needs one);
 *  `stallDays` a positive integer. */
export function pipelineProblems(steps: readonly DealStep[]): PipelineProblem[] {
  const out: PipelineProblem[] = [];
  if (steps.length > PIPELINE_MAX_STEPS) out.push({ step: null, field: "steps", code: "CRM_PIPELINE_TOO_MANY" });
  const seen = new Set<string>();
  for (const s of steps) {
    if (!/^[a-z0-9_]{1,40}$/.test(s.key)) out.push({ step: s.key, field: "key", code: "CRM_PIPELINE_BAD_KEY" });
    if (seen.has(s.key)) out.push({ step: s.key, field: "key", code: "CRM_PIPELINE_DUP_KEY" });
    seen.add(s.key);
    const label = s.label?.trim();
    if (s.label !== undefined ? !label || label.length > 60 : !SEEDED_KEYS.has(s.key))
      out.push({ step: s.key, field: "label", code: "CRM_PIPELINE_LABEL" });
    if (s.stallDays !== undefined && !(Number.isInteger(s.stallDays) && s.stallDays > 0 && s.stallDays <= 3650))
      out.push({ step: s.key, field: "stallDays", code: "CRM_PIPELINE_STALL" });
    if ((s.criteria?.length ?? 0) > 20 || s.criteria?.some((c) => !c.trim() || c.length > 200))
      out.push({ step: s.key, field: "steps", code: "CRM_PIPELINE_CRITERIA" });
  }
  const first = steps[0];
  if (!first) out.push({ step: null, field: "steps", code: "CRM_PIPELINE_EMPTY" });
  else if (outcomeOf(first) !== "open") out.push({ step: first.key, field: "outcome", code: "CRM_PIPELINE_FIRST_OPEN" });
  if (!steps.some((s) => outcomeOf(s) === "won")) out.push({ step: null, field: "steps", code: "CRM_PIPELINE_NEED_WON" });
  if (!steps.some((s) => outcomeOf(s) === "lost")) out.push({ step: null, field: "steps", code: "CRM_PIPELINE_NEED_LOST" });
  return out;
}

/** The in-use check: steps `next` drops that deals still sit on. Everything else applies to them at once. */
export const removedInUse = (prev: readonly DealStep[], next: readonly DealStep[], counts: Record<string, number>): string[] =>
  prev.filter((s) => !next.some((n) => n.key === s.key) && (counts[s.key] ?? 0) > 0).map((s) => s.key);

const DAY = 86_400_000;

/** Sitting on `step` longer than its `stallDays`. Computed on read, never stored. */
export const isStalled = (step: DealStep | undefined, stepAt: Date, now = new Date()): boolean =>
  !!step?.stallDays && outcomeOf(step) === "open" && stepAt.getTime() + step.stallDays * DAY < now.getTime();

// --- people and channels --------------------------------------------------------------------------

export type Basis = "consent" | "customer" | "legitimate_interest";
export type Permission = { state: "allowed" | "objected"; basis: Basis; evidence: string; at: string; by: string };
export type PermissionChannel = "email" | "phone" | "whatsapp";
export type Channels = Partial<Record<PermissionChannel, Permission>>;
export type PersonSource = { kind: "manual" | "vendor" | "portal" | "demo_form"; ref?: string; at: string };
/** A company fact: a value or "unknown", with where it came from — the page and quote it was read off,
 *  or the person who typed it (the configurator's ValueSource, extended to the web). */
export type Fact = {
  value: string;
  source: { url: string; quote: string; fetchedAt: string; model: string } | { by: string };
};

/** How a channel may be used: `phone` is the person's direct number, `switchboard` the company's. */
export type Channel = PermissionChannel | "switchboard" | "linkedin";
export type ChannelVerdict = {
  allowed: boolean;
  /** a text key: why it is refused, or what goes with it */
  why: string;
  /** France's job-relevant B2B email: the draft carries a source line and an opt-out */
  footer?: boolean;
  /** LinkedIn: a person does it by hand, never Confire */
  human?: boolean;
};
type PersonLike = { channels: Channels; objectedAt: Date | string | null; exclusionCheckedAt: Date | string | null };
type CompanyLike = { exclusionCheckedAt: Date | string | null };

/** Countries whose email rule this table knows; any other is strict (needs a recorded permission). */
const EMAIL_OPT_OUT = new Set(["FR"]);

/**
 * May `channel` be used for this person (§5.3, the report's §5; research, not legal advice)? Spain,
 * Germany and every country not listed: email needs a recorded permission (consent or an existing
 * customer — LSSI art. 21 covers business addresses too). France: job-relevant email is allowed with a
 * source line and an opt-out. A phone needs the exclusion-list check of the number being called (the
 * switchboard's on the company, a direct number's on the person). LinkedIn is a person's task. WhatsApp
 * needs consent. An objection closes every channel of the person, for good.
 */
export function channelRule(country: string | null, channel: Channel, person: PersonLike | null, company?: CompanyLike | null): ChannelVerdict {
  if (person?.objectedAt) return { allowed: false, why: "CRM_RULE_OBJECTED" };
  const p = person && (channel === "email" || channel === "phone" || channel === "whatsapp") ? person.channels[channel] : undefined;
  if (p?.state === "objected") return { allowed: false, why: "CRM_RULE_OBJECTED" };
  switch (channel) {
    case "switchboard":
      return company?.exclusionCheckedAt ? { allowed: true, why: "CRM_RULE_CHECKED" } : { allowed: false, why: "CRM_RULE_EXCLUSION" };
    case "phone":
      return person?.exclusionCheckedAt ? { allowed: true, why: "CRM_RULE_CHECKED" } : { allowed: false, why: "CRM_RULE_EXCLUSION" };
    case "linkedin":
      return { allowed: true, why: "CRM_RULE_HUMAN", human: true };
    case "whatsapp":
      return p?.state === "allowed" && p.basis === "consent" ? { allowed: true, why: "CRM_RULE_CONSENT" } : { allowed: false, why: "CRM_RULE_NEED_CONSENT" };
    case "email": {
      if (p?.state === "allowed" && (p.basis === "consent" || p.basis === "customer")) return { allowed: true, why: "CRM_RULE_PERMISSION" };
      if (country && EMAIL_OPT_OUT.has(country.toUpperCase())) return { allowed: true, why: "CRM_RULE_FR", footer: true };
      return { allowed: false, why: "CRM_RULE_NEED_PERMISSION" };
    }
  }
}

// --- the calling desk -----------------------------------------------------------------------------

export const CALL_OUTCOMES = ["no_answer", "call_back", "not_interested", "wrong_person", "meeting_booked"] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number] | "connected";
export const ACTIVITY_KINDS = ["call", "meeting", "email", "note", "task", "move"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const EMPLOYEE_BANDS = ["1-9", "10-49", "50-249", "250-999", "1000+"] as const;

/** `n` working days after `from` (Monday to Friday), at the same time of day.
 *  ponytail: weekends only, no public holidays; a calendar per country if a call lands on one. */
export function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from);
  while (n > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) n--;
  }
  return d;
}

/** What a logged call sets in motion: a call task, a parked company, or a deal (with the meeting as its
 *  task). `at` is the date the user gave (Call back, Meeting booked). */
export type NextStep =
  | { kind: "task"; task: "call"; dueAt: Date }
  | { kind: "park"; until: Date }
  | { kind: "deal"; meetingAt: Date | null };

export const RECONTACT_MONTHS = 6;

export function nextStepOf(outcome: (typeof CALL_OUTCOMES)[number], now: Date, at?: Date | null): NextStep {
  switch (outcome) {
    case "no_answer": return { kind: "task", task: "call", dueAt: addWorkingDays(now, 2) };
    case "call_back": return { kind: "task", task: "call", dueAt: at ?? addWorkingDays(now, 1) };
    case "wrong_person": return { kind: "task", task: "call", dueAt: addWorkingDays(now, 1) };
    case "not_interested": {
      const until = new Date(now);
      until.setMonth(until.getMonth() + RECONTACT_MONTHS);
      return { kind: "park", until };
    }
    case "meeting_booked": return { kind: "deal", meetingAt: at ?? null };
  }
}
