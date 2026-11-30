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
/** `run`: published by the company on a page a research run read (`url`, `quote`); `vendor`: an enrichment
 *  provider (`lookup` keeps the last direct-phone lookup and what it cost). */
export type PersonSource = {
  kind: "manual" | "vendor" | "portal" | "demo_form" | "run"; ref?: string; at: string; url?: string; quote?: string;
  lookup?: PhoneLookup;
};
export type PhoneLookup = { provider: string; id?: string; status: "pending" | "found" | "none" | "failed"; at: string; credits?: number; costUsd?: number };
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

// --- phase 2: prospecting (§5.4) -------------------------------------------------------------------

export type CompanyState = "active" | "proposed" | "rejected";
export const REJECT_REASONS = ["not_manufacturer", "too_small", "too_big", "not_b1", "competitor", "other"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** The deal's qualification, as Fill from notes proposes it and a person accepts it. */
export type DealQualification = { problem?: string; decider?: string; timeline?: string };

/** A dated intent signal. `theirstack`: SAP B1 seen in its job posts; `borme`: a registry act (an
 *  appointment, a resignation); `inbound`: it asked (the demo form); `web`: a research run read it. */
export type Signal = { kind: "theirstack" | "borme" | "inbound" | "web"; at: string; text: string; url?: string };

/** A yes/no question research answers per company (`text`: a one-line answer that does not count to fit). */
export type RubricItem = { key: string; question: string; kind?: "yes_no" | "text" };
export type Icp = { countries: string[]; regions: string[]; employees: string[]; cnae: string[] };
/** crm_settings.doc. `keys` hold encryptSecret'ed provider keys; they are never answered to a browser. */
export type CrmSettingsDoc = {
  icp: Icp;
  rubric: RubricItem[];
  keys: { theirstack?: string; fullenrich?: string };
  /** USD a month for research and list-building; the assistant's monthly cap applies on top. */
  budgetUsd: number;
};

/** The rubric key that is SAP Business One evidence (fit's `sap_b1` reason reads it). */
export const SAP_B1_KEY = "runs_sap_b1";
export const DEFAULT_SETTINGS: CrmSettingsDoc = {
  icp: { countries: ["ES"], regions: [], employees: ["10-49", "50-249"], cnae: ["22", "25", "27", "28", "29", "30", "31", "33"] },
  rubric: [
    { key: SAP_B1_KEY, question: "Does the company run SAP Business One (job posts asking for B1, a partner's customer story, its own site)?" },
    { key: "configure_to_order", question: "Does it make configure-to-order or engineer-to-order products (variants, custom sizes, made to drawing)?" },
    { key: "quote_form", question: "Does its website have a product configurator or a request-for-quote form?" },
    { key: "hiring_estimators", question: "Is it hiring estimators or technical-office staff (técnico de ofertas, presupuestos, oficina técnica)?" },
    { key: "products", question: "What does it make, in one line?", kind: "text" },
  ],
  keys: {},
  budgetUsd: 20,
};

/** One reason of a company's fit: the rule, whether it holds (null = not known yet) and the fact it
 *  rests on, when one does. */
export type FitReason = { code: "country" | "region" | "employees" | "cnae" | "sap_b1" | "rubric"; key?: string; ok: boolean | null; fact?: string };
/** `score`: reasons that hold, of `of` — an order for the desk, never shown bare. */
export type Fit = { score: number; of: number; reasons: FitReason[] };

type FitInput = {
  country: string | null; region: string | null; employees: string | null; cnae: string | null;
  facts: Record<string, Fact>; signals: Signal[];
};

const yesNo = (f: Fact | undefined): boolean | null => {
  const v = f?.value.trim().toLowerCase();
  return v === "yes" ? true : v === "no" ? false : null;
};

/** The company against the workspace's fixed rules (country, region, employee band, CNAE) and its
 *  rubric, each reason linked to the fact it read. A rule the ICP leaves empty is no reason. */
export function fitOf(c: FitInput, s: Pick<CrmSettingsDoc, "icp" | "rubric">): Fit {
  const r: FitReason[] = [];
  const { countries, regions, employees, cnae } = s.icp;
  if (countries.length) r.push({ code: "country", ok: c.country ? countries.some((x) => x.toUpperCase() === c.country!.toUpperCase()) : null });
  if (regions.length) r.push({ code: "region", ok: c.region ? regions.some((x) => c.region!.toLowerCase().includes(x.trim().toLowerCase())) : null });
  if (employees.length) r.push({ code: "employees", ok: c.employees ? employees.includes(c.employees) : null });
  if (cnae.length) r.push({ code: "cnae", ok: c.cnae ? cnae.some((x) => c.cnae!.replace(/\D/g, "").startsWith(x.replace(/\D/g, ""))) : null });
  const b1 = yesNo(c.facts[SAP_B1_KEY]);
  r.push({ code: "sap_b1", ok: c.signals.some((x) => x.kind === "theirstack") || b1 === true ? true : b1, ...(c.facts[SAP_B1_KEY] ? { fact: SAP_B1_KEY } : {}) });
  for (const q of s.rubric) {
    if (q.key === SAP_B1_KEY || q.kind === "text") continue;
    r.push({ code: "rubric", key: q.key, ok: yesNo(c.facts[q.key]), ...(c.facts[q.key] ? { fact: q.key } : {}) });
  }
  return { score: r.filter((x) => x.ok === true).length, of: r.length, reasons: r };
}

/** B1 10.0's end of mainstream maintenance (SAP's support schedule): a dated reason to talk to a B1 user. */
export const B1_10_END = "2028-12-31";

/** Intent, newest first: the stored signals, and B1 10.0's end of maintenance for a company that runs B1
 *  (derived, never stored). */
export type Intent = Signal | { kind: "b1_eom"; at: string; text: string };
export function intentOf(c: { fit: Fit | null; signals: Signal[] }, now = new Date()): Intent[] {
  const b1 = c.fit?.reasons.some((x) => x.code === "sap_b1" && x.ok === true);
  const derived = b1 && now.toISOString().slice(0, 10) <= B1_10_END ? [{ kind: "b1_eom" as const, at: B1_10_END, text: "" }] : [];
  return [...[...c.signals].sort((a, b) => b.at.localeCompare(a.at)), ...derived];
}

/** Text as a quote is compared: case, spaces, quote marks and dashes folded. */
const fold = (s: string) => s.normalize("NFKC").toLowerCase()
  .replace(/[‘’´`]/g, "'").replace(/[“”«»]/g, "\"").replace(/[‐-―]/g, "-")
  .replace(/\s+/g, " ").trim();
const urlKey = (u: string) => u.replace(/#.*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();

/** The page a quote was read off: the cited URL's text when it holds the quote, else any page fetched
 *  in the run that does (its URL then replaces the cited one); null when no fetched page has it — the
 *  server then stores the key as unknown. A quote shorter than 8 characters proves nothing. */
export function pageOfQuote(quote: string, url: string, pages: ReadonlyMap<string, string>): string | null {
  const q = fold(quote);
  if (q.length < 8 || q.length > 1000) return null;
  const cited = [...pages].find(([u]) => urlKey(u) === urlKey(url));
  if (cited && fold(cited[1]).includes(q)) return cited[0];
  for (const [u, text] of pages) if (fold(text).includes(q)) return u;
  return null;
}

export type RunStatus = "running" | "done" | "failed";
export const RUN_SOURCES = ["theirstack", "web"] as const;
export type RunSource = (typeof RUN_SOURCES)[number];
/** What a run looks for. `provinces`: BORME's (its summary's titles, e.g. "GIPUZKOA"), scanned for acts
 *  of the companies found; none = no BORME scan. */
export type RunFilters = {
  sources: RunSource[];
  country: string;
  provinces: string[];
  minEmployees?: number;
  maxEmployees?: number;
  /** companies to propose at most */
  max: number;
  /** research each company in the run (its own site, one light-model call); absent: none, a person
   *  researches the ones worth it from its page */
  research?: boolean;
};
