import { expect, test } from "bun:test";
import {
  addWorkingDays, channelRule, DEFAULT_SETTINGS, fitOf, intentOf, pageOfQuote, type Fact, isStalled, newStepKey, nextStepOf, pipelineProblems, removedInUse, SEEDED_STEPS, type DealStep,
} from "./crm.ts";

const codes = (steps: DealStep[]) => pipelineProblems(steps).map((p) => `${p.step ?? "*"}:${p.code}`);

test("the seeded pipeline is valid", () => {
  expect(pipelineProblems(SEEDED_STEPS)).toEqual([]);
});

test("pipelineProblems names every problem at once", () => {
  expect(codes([
    { key: "won", outcome: "won" },
    { key: "s2", label: "" },
    { key: "s2", label: "x".repeat(61), stallDays: 0 },
  ])).toEqual([
    "s2:CRM_PIPELINE_LABEL",
    "s2:CRM_PIPELINE_DUP_KEY",
    "s2:CRM_PIPELINE_LABEL",
    "s2:CRM_PIPELINE_STALL",
    "won:CRM_PIPELINE_FIRST_OPEN",
    "*:CRM_PIPELINE_NEED_LOST",
  ]);
  expect(codes([])).toEqual(["*:CRM_PIPELINE_EMPTY", "*:CRM_PIPELINE_NEED_WON", "*:CRM_PIPELINE_NEED_LOST"]);
  // A step that is not seeded needs its own name; a fraction of a day is no stall threshold.
  expect(codes([{ key: "s1" }, { key: "won", outcome: "won", stallDays: 1.5 }, { key: "lost", outcome: "lost" }]))
    .toEqual(["s1:CRM_PIPELINE_LABEL", "won:CRM_PIPELINE_STALL"]);
});

test("newStepKey never repeats a key", () => {
  expect(newStepKey([{ key: "s2" }, { key: "s3" }])).toBe("s4");
  expect(newStepKey([{ key: "s1" }])).toBe("s2");
});

test("the in-use check refuses removing a step deals sit on, nothing else", () => {
  const prev: DealStep[] = [{ key: "a", label: "A" }, { key: "b", label: "B" }, { key: "c", label: "C" }];
  expect(removedInUse(prev, [prev[0]!], { b: 2, c: 0 })).toEqual(["b"]);
  expect(removedInUse(prev, [...prev].reverse(), { a: 1, b: 1, c: 1 })).toEqual([]);
});

test("stalled: past the step's stallDays, open steps only", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const at = new Date("2026-10-01T10:00:00Z"); // 61 days before
  expect(isStalled({ key: "x", stallDays: 50 }, at, now)).toBe(true);
  expect(isStalled({ key: "x", stallDays: 70 }, at, now)).toBe(false);
  expect(isStalled({ key: "x" }, at, now)).toBe(false);
  expect(isStalled({ key: "won", outcome: "won", stallDays: 1 }, at, now)).toBe(false);
});

const person = (o: Partial<Parameters<typeof channelRule>[2] & object> = {}) =>
  ({ channels: {}, objectedAt: null, exclusionCheckedAt: null, ...o });
const consent = { state: "allowed" as const, basis: "consent" as const, evidence: "call", at: "2026-11-29", by: "u" };

test("channelRule: email by country", () => {
  expect(channelRule("ES", "email", person()).allowed).toBe(false);
  expect(channelRule("DE", "email", person()).allowed).toBe(false);
  expect(channelRule(null, "email", person()).allowed).toBe(false); // strict by default
  expect(channelRule("ES", "email", person({ channels: { email: consent } })).allowed).toBe(true);
  // Legitimate interest cannot override LSSI art. 21.
  expect(channelRule("ES", "email", person({ channels: { email: { ...consent, basis: "legitimate_interest" } } })).allowed).toBe(false);
  expect(channelRule("FR", "email", person())).toEqual({ allowed: true, why: "CRM_RULE_FR", footer: true });
});

test("channelRule: phones need the number's own exclusion check", () => {
  expect(channelRule("ES", "phone", person()).allowed).toBe(false);
  expect(channelRule("ES", "phone", person({ exclusionCheckedAt: new Date() })).allowed).toBe(true);
  expect(channelRule("ES", "switchboard", null, { exclusionCheckedAt: null }).allowed).toBe(false);
  expect(channelRule("ES", "switchboard", null, { exclusionCheckedAt: new Date() }).allowed).toBe(true);
  // The person's check does not open the switchboard, nor the other way round.
  expect(channelRule("ES", "switchboard", person({ exclusionCheckedAt: new Date() }), { exclusionCheckedAt: null }).allowed).toBe(false);
});

test("channelRule: an objection closes everything; LinkedIn is human; WhatsApp needs consent", () => {
  const objected = person({ objectedAt: new Date(), exclusionCheckedAt: new Date(), channels: { email: consent, whatsapp: consent } });
  for (const c of ["email", "phone", "whatsapp", "linkedin"] as const) expect(channelRule("FR", c, objected).allowed).toBe(false);
  expect(channelRule("ES", "email", person({ channels: { email: { ...consent, state: "objected" } } })).allowed).toBe(false);
  expect(channelRule("ES", "linkedin", person())).toMatchObject({ allowed: true, human: true });
  expect(channelRule("ES", "whatsapp", person({ channels: { whatsapp: { ...consent, basis: "customer" } } })).allowed).toBe(false);
  expect(channelRule("ES", "whatsapp", person({ channels: { whatsapp: consent } })).allowed).toBe(true);
});

test("the desk's outcome sets the next step", () => {
  const fri = new Date(2026, 11, 4, 10); // a Friday
  expect(addWorkingDays(fri, 2)).toEqual(new Date(2026, 11, 8, 10)); // Tuesday
  expect(nextStepOf("no_answer", fri)).toEqual({ kind: "task", task: "call", dueAt: new Date(2026, 11, 8, 10) });
  expect(nextStepOf("wrong_person", fri)).toEqual({ kind: "task", task: "call", dueAt: new Date(2026, 11, 7, 10) });
  const at = new Date(2026, 11, 15, 9);
  expect(nextStepOf("call_back", fri, at)).toEqual({ kind: "task", task: "call", dueAt: at });
  expect(nextStepOf("not_interested", fri)).toEqual({ kind: "park", until: new Date(2027, 5, 4, 10) });
  expect(nextStepOf("meeting_booked", fri, at)).toEqual({ kind: "deal", meetingAt: at });
});

const web = (value: string): Fact => ({ value, source: { url: "https://x.es", quote: "q", fetchedAt: "", model: "m" } });

test("fit: each rule and rubric answer a reason, unknown kept apart from no", () => {
  const fit = fitOf({
    country: "es", region: "Gipuzkoa", employees: "50-249", cnae: "2562", signals: [],
    facts: { configure_to_order: web("yes"), quote_form: web("no"), products: web("Steel brackets") },
  }, DEFAULT_SETTINGS);
  const by = Object.fromEntries(fit.reasons.map((r) => [r.key ?? r.code, r.ok]));
  // No region rule in the defaults: no region reason.
  expect(by).toEqual({ country: true, employees: true, cnae: true, sap_b1: null, configure_to_order: true, quote_form: false, hiring_estimators: null });
  expect(fit.reasons.find((r) => r.key === "configure_to_order")?.fact).toBe("configure_to_order");
  expect([fit.score, fit.of]).toEqual([4, 7]);
  // TheirStack's job posts are B1 evidence on their own.
  const ts = fitOf({ country: null, region: null, employees: null, cnae: null, facts: {}, signals: [{ kind: "theirstack", at: "2026-11-01", text: "" }] }, DEFAULT_SETTINGS);
  expect(ts.reasons.find((r) => r.code === "sap_b1")?.ok).toBe(true);
  expect(ts.reasons.find((r) => r.code === "country")?.ok).toBeNull();
});

test("intent: newest first, B1 10.0's end of maintenance for a B1 user until it passes", () => {
  const fit = { score: 1, of: 1, reasons: [{ code: "sap_b1" as const, ok: true }] };
  const signals = [{ kind: "borme" as const, at: "2026-10-01", text: "a" }, { kind: "inbound" as const, at: "2026-11-01", text: "b" }];
  expect(intentOf({ fit, signals }, new Date("2026-11-30")).map((s) => s.kind)).toEqual(["inbound", "borme", "b1_eom"]);
  expect(intentOf({ fit, signals }, new Date("2029-01-02")).map((s) => s.kind)).toEqual(["inbound", "borme"]);
  expect(intentOf({ fit: null, signals: [] })).toEqual([]);
});

test("a quote counts only when a fetched page holds it", () => {
  const pages = new Map([
    ["https://www.arrieta.es/empresa/", "Fabricamos  calderería a medida según plano del cliente.\nISO 9001"],
    ["https://jobs.example/arrieta", "Buscamos Técnico/a de Ofertas con experiencia en SAP Business One"],
  ]);
  // spaces, case and a trailing slash folded
  expect(pageOfQuote("fabricamos calderería a medida", "https://arrieta.es/empresa", pages)).toBe("https://www.arrieta.es/empresa/");
  // cited on the wrong page: the page that holds it
  expect(pageOfQuote("experiencia en SAP Business One", "https://www.arrieta.es/empresa/", pages)).toBe("https://jobs.example/arrieta");
  // a paraphrase, or too short to prove anything
  expect(pageOfQuote("they make boilers to drawing", "https://www.arrieta.es/empresa/", pages)).toBeNull();
  expect(pageOfQuote("ISO", "https://www.arrieta.es/empresa/", pages)).toBeNull();
  expect(pageOfQuote("fabricamos calderería a medida", "https://arrieta.es", new Map())).toBeNull();
});
