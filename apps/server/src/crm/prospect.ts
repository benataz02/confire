import { ORPCError } from "@orpc/server";
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { aiUsage, company, crmSettings, db, person, prospectRun } from "@confire/db";
import {
  EMPLOYEE_BANDS, fitOf, type CrmSettingsDoc, type Icp, type RubricItem, type RunFilters, type Signal,
} from "@confire/db/crm";
import {
  applyResearch, domainOf, lastRejections, proposeCompanies, recordLookup, settingsOf, addSignals, type Candidate,
} from "./crm.ts";
import {
  mergeResearch, NO_RESEARCH, pageText, readSite, searchWeb, siteLinks, webCandidates, type CompanyBrief, type Rejection,
} from "./research.ts";
import { assertAssistant, type Meter } from "../assistant/usage.ts";
import { decryptSecret, encryptSecret } from "../platform/crypto.ts";
import { background } from "../notifications/notify.ts";
import { t } from "../platform/i18n/index.ts";

// AI prospecting (spec 2026-11-23 §5.4): the workspace's CRM settings, list-building runs, and the
// on-demand direct-phone lookup. The only writer of prospect_run and crm_settings; companies and people
// are written through crm.ts. Runs start by hand and work in `background` (no job runner); nothing here
// contacts a prospect. Sources: TheirStack (companies whose job posts name SAP Business One), Claude's web
// search, and BORME (registry acts, as intent signals of the companies found).

// --- the network ------------------------------------------------------------------------------------

let testNet: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
/** Tests only: answer every outside request (TheirStack, BORME, FullEnrich, companies' sites) with this. */
export function useTestNet(f: typeof testNet): void { testNet = f; }

/** Every outside request of the CRM's sources. Under `bun test` without a fake it refuses, so no test
 *  reaches a real endpoint. */
async function net(url: string, init?: RequestInit): Promise<Response> {
  if (testNet) return testNet(url, init);
  if (process.env.NODE_ENV === "test") throw new Error(`tests never reach ${new URL(url).host}`);
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
}

// --- settings ---------------------------------------------------------------------------------------

const KEY = /^[a-z0-9_]{1,40}$/;

export type SettingsInput = {
  icp: Icp; rubric: RubricItem[]; budgetUsd: number;
  /** absent: keep; null: remove; text: the new key */
  keys?: { theirstack?: string | null; fullenrich?: string | null };
};

/** What the settings page shows: everything but the keys, which it only knows are set. */
export async function settingsView(tenantId: string) {
  const { keys, ...doc } = await settingsOf(tenantId);
  return {
    ...doc,
    keys: { theirstack: !!keys.theirstack, fullenrich: !!keys.fullenrich },
    // The server's own TheirStack key (THEIRSTACK_API_KEY) stands in for a workspace without one.
    serverTheirstack: !!process.env.THEIRSTACK_API_KEY,
  };
}

/** Saved whole; every company's fit follows the new rules at once. */
export async function saveSettings(tenantId: string, input: SettingsInput): Promise<void> {
  const keys = new Set<string>();
  for (const q of input.rubric) {
    if (!KEY.test(q.key) || keys.has(q.key) || !q.question.trim()) throw new ORPCError("BAD_REQUEST", { message: t("CRM_RUBRIC_BAD", q.key) });
    keys.add(q.key);
  }
  const cur = await settingsOf(tenantId);
  const next: CrmSettingsDoc = {
    icp: {
      countries: input.icp.countries.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
      regions: input.icp.regions.map((r) => r.trim()).filter(Boolean),
      employees: input.icp.employees.filter((b) => (EMPLOYEE_BANDS as readonly string[]).includes(b)),
      cnae: input.icp.cnae.map((c) => c.replace(/\D/g, "")).filter(Boolean),
    },
    rubric: input.rubric.map((q) => ({ key: q.key, question: q.question.trim(), ...(q.kind === "text" ? { kind: "text" as const } : {}) })),
    budgetUsd: input.budgetUsd,
    keys: { ...cur.keys },
  };
  for (const k of ["theirstack", "fullenrich"] as const) {
    const v = input.keys?.[k];
    if (v === null) delete next.keys[k];
    else if (v?.trim()) next.keys[k] = encryptSecret(v.trim());
  }
  await db.insert(crmSettings).values({ tenantId, doc: next })
    .onConflictDoUpdate({ target: crmSettings.tenantId, set: { doc: next, updatedAt: new Date() } });
  // ponytail: one pass over every company in JS; a SQL rewrite of fit if a workspace holds tens of thousands.
  const rows = await db.select().from(company).where(eq(company.tenantId, tenantId));
  for (const c of rows) await db.update(company).set({ fit: fitOf(c, next) }).where(eq(company.id, c.id));
}

const keyOf = (s: CrmSettingsDoc, k: "theirstack" | "fullenrich"): string | null => {
  const stored = s.keys[k];
  if (stored) return decryptSecret(stored);
  // ponytail: the server's TheirStack key serves the one CRM workspace; tenants bring their own (its terms).
  return k === "theirstack" ? process.env.THEIRSTACK_API_KEY || null : null;
};

/** This month's research spend against the workspace's CRM budget (the assistant's cap applies too). */
async function assertBudget(tenantId: string, s: CrmSettingsDoc): Promise<void> {
  const [r] = await db.select({ cost: sql<string>`coalesce(sum(${aiUsage.cost}), 0)` }).from(aiUsage)
    .where(and(eq(aiUsage.tenantId, tenantId), eq(aiUsage.kind, "research"), gte(aiUsage.at, sql`date_trunc('month', now())`)));
  if (Number(r?.cost ?? 0) >= s.budgetUsd) throw new ORPCError("ASSISTANT_LIMIT", { message: t("CRM_BUDGET_SPENT") });
}

// --- runs -------------------------------------------------------------------------------------------

/** A run still `running` after this long died with its process. */
const STALE_MS = 60 * 60_000;
/** A TheirStack company costs 3 credits; $49 buys 1,500 (Nov 2026): about $0.10. */
const THEIRSTACK_USD = 0.1;

export async function listRuns(tenantId: string) {
  const rows = await db.select().from(prospectRun).where(eq(prospectRun.tenantId, tenantId)).orderBy(desc(prospectRun.createdAt)).limit(50);
  const now = Date.now();
  return rows.map((r) => ({
    ...r, costUsd: Number(r.costUsd),
    status: r.status === "running" && now - r.createdAt.getTime() > STALE_MS ? "failed" as const : r.status,
  }));
}

/** Companies → Find companies: refused before anything is spent when a source cannot run (no TheirStack
 *  key; the assistant off, out of key or over its cap; the CRM budget spent) or a run is under way. */
export async function startRun(tenantId: string, userId: string, input: { brief: string; filters: RunFilters }): Promise<{ id: string }> {
  const s = await settingsOf(tenantId);
  const f = input.filters;
  if (!f.sources.length) throw new ORPCError("BAD_REQUEST", { message: t("CRM_RUN_NO_SOURCE") });
  if (f.sources.includes("theirstack") && !keyOf(s, "theirstack")) throw new ORPCError("BAD_REQUEST", { message: t("CRM_NO_THEIRSTACK_KEY") });
  // Claude runs only for the web source or research in the run; TheirStack alone spends no model call.
  if (f.research || f.sources.includes("web")) {
    await assertAssistant(tenantId);
    await assertBudget(tenantId, s);
  }
  const [busy] = await db.select({ id: prospectRun.id }).from(prospectRun)
    .where(and(eq(prospectRun.tenantId, tenantId), eq(prospectRun.status, "running"), gte(prospectRun.createdAt, new Date(Date.now() - STALE_MS)))).limit(1);
  if (busy) throw new ORPCError("CONFLICT", { message: t("CRM_RUN_BUSY") });
  const [run] = await db.insert(prospectRun).values({ tenantId, brief: input.brief.trim(), filters: f, createdBy: userId }).returning();
  background(() => work(run!.id, tenantId, userId, input.brief, f, s));
  return { id: run!.id };
}

// --- research ---------------------------------------------------------------------------------------

/** About-, contact-, jobs- and products-like pages read besides the home page. */
const SITE_LINKS = 4;
// ponytail: the first 15,000 characters (~4k tokens) of each page; a page's tail is rarely what the
// rubric asks, and the cap keeps a company's read under a cent. Raise it if facts come back thin.
const PAGE_CHARS = 15_000;

async function getPage(url: string): Promise<{ url: string; html: string } | null> {
  try {
    const res = await net(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; ConfireBot/1.0)", Accept: "text/html" } });
    if (!res.ok || /pdf|image|octet-stream|zip/.test(res.headers.get("content-type") ?? "")) return null;
    return { url: res.url || url, html: await res.text() };
  } catch {
    return null; // unreachable, blocked or slow: the site simply gives less
  }
}

/** The company's own site as text, by URL: its home page and the pages it links to that the rubric
 *  needs. Empty when there is no site or it does not answer. */
async function sitePages(c: CompanyBrief): Promise<Map<string, string>> {
  const pages = new Map<string, string>();
  const start = c.website || (c.domain ? `https://${c.domain}` : null);
  const home = start ? await getPage(start) : null;
  if (!home) return pages;
  const add = (p: { url: string; html: string } | null) => {
    const text = p ? pageText(p.html).slice(0, PAGE_CHARS) : "";
    if (text) pages.set(p!.url, text);
  };
  add(home);
  for (const p of await Promise.all(siteLinks(home.html, home.url, SITE_LINKS).map(getPage))) add(p);
  return pages;
}

/** One company researched and written: its own site read in one call; `deep` (a person asked) goes on to
 *  web search for the questions the site left unknown. A run's company whose site cannot be read is
 *  left as it is. */
async function researchInto(tenantId: string, id: string, s: CrmSettingsDoc, rejections: Rejection[], m: Meter, runId: string | null, deep: boolean): Promise<void> {
  const [c] = await db.select().from(company).where(and(eq(company.id, id), eq(company.tenantId, tenantId))).limit(1);
  if (!c) throw new ORPCError("NOT_FOUND");
  const pages = await sitePages(c);
  let r = pages.size ? await readSite(c, pages, s.rubric, rejections, m) : null;
  if (deep) {
    const open = s.rubric.filter((q) => !r?.facts[q.key]);
    if (!r || open.length) r = mergeResearch(r ?? NO_RESEARCH, await searchWeb(c, open.length ? open : s.rubric, rejections, m));
  }
  if (r) await applyResearch(tenantId, id, r, s, runId);
}

/** Research from the company's page: its site, then the web for what the site leaves unknown; metered
 *  and capped like a run's. */
export async function researchOne(tenantId: string, userId: string, id: string): Promise<void> {
  const s = await settingsOf(tenantId);
  await assertAssistant(tenantId);
  await assertBudget(tenantId, s);
  await researchInto(tenantId, id, s, await lastRejections(tenantId), meterFor(tenantId, userId), null, true);
}

const meterFor = (tenantId: string, userId: string, onCost?: (usd: number) => void): Meter =>
  ({ tenantId, userId, threadId: null, configId: null, kind: "research", tools: ["crm_research"], ...(onCost ? { onCost } : {}) });

const isLimit = (e: unknown) => ["ASSISTANT_LIMIT", "ASSISTANT_OFF", "ASSISTANT_UNAVAILABLE"].includes((e as { code?: string })?.code ?? "");

async function work(runId: string, tenantId: string, userId: string, brief: string, f: RunFilters, s: CrmSettingsDoc): Promise<void> {
  let cost = 0;
  const m = meterFor(tenantId, userId, (usd) => { cost += usd; });
  const done = (patch: Partial<typeof prospectRun.$inferInsert>) =>
    db.update(prospectRun).set({ costUsd: cost.toFixed(4), finishedAt: new Date(), ...patch }).where(eq(prospectRun.id, runId));
  try {
    const known = (await db.select({ d: company.domain }).from(company).where(and(eq(company.tenantId, tenantId), isNotNull(company.domain)))).map((r) => r.d!);
    const rejections = await lastRejections(tenantId);
    const found: Candidate[] = [];
    if (f.sources.includes("theirstack")) {
      const ts = await theirstackCompanies(keyOf(s, "theirstack")!, f, known);
      cost += ts.length * THEIRSTACK_USD;
      found.push(...ts);
    }
    if (f.sources.includes("web") && found.length < f.max) {
      const web = await webCandidates({ brief, country: f.country, max: f.max - found.length, known: [...known, ...found.map((c) => c.domain ?? "")], rejections }, m);
      found.push(...web.map((w) => ({ name: w.name, domain: w.domain, country: w.country || f.country, region: w.region || null })));
    }
    const ids = await proposeCompanies(tenantId, runId, found.slice(0, f.max), s);
    await db.update(prospectRun).set({ found: ids.length }).where(eq(prospectRun.id, runId));

    if (f.provinces.length && ids.length) {
      const named = await db.select({ id: company.id, name: company.name }).from(company).where(eq(company.runId, runId));
      await addSignals(tenantId, await bormeSignals(f.provinces, named), s);
    }

    // Research in the run only when asked; otherwise a person researches the ones worth it from To review.
    let failed = 0;
    for (const id of f.research ? ids : []) {
      try {
        await assertAssistant(tenantId);
        await assertBudget(tenantId, s);
        await researchInto(tenantId, id, s, rejections, m, runId, false);
      } catch (e) {
        // Out of budget or switched off: the rest stay proposed, unresearched, and the run says why.
        if (isLimit(e)) { await done({ status: "done", error: (e as Error).message }); return; }
        console.error("[prospect] research", id, e);
        failed++;
      }
    }
    await done({ status: "done", error: failed ? t("CRM_RUN_SOME_FAILED", failed) : null });
  } catch (e) {
    console.error("[prospect] run", runId, e);
    await done({ status: "failed", error: (e as Error).message.slice(0, 500) });
  }
}

/** An outside API's own words for a refused request, after its status ("402: Not enough credits"):
 *  the message in its JSON error when there is one, else the body itself. */
export async function refusal(res: Response): Promise<string> {
  const body = (await res.text().catch(() => "")).trim();
  let msg: unknown;
  try {
    const b = JSON.parse(body);
    msg = [b?.error?.description, b?.error?.title, b?.error?.message, b?.error, b?.detail?.[0]?.msg, b?.detail, b?.message]
      .find((m) => typeof m === "string" && m.trim());
  } catch { /* not JSON: the body is the message */ }
  const text = (typeof msg === "string" ? msg : body).replace(/\s+/g, " ").slice(0, 300);
  return text ? `${res.status}: ${text}` : String(res.status);
}

// --- TheirStack ---------------------------------------------------------------------------------------

const bandOf = (n: number | null | undefined): string | null =>
  n == null ? null : n < 10 ? "1-9" : n < 50 ? "10-49" : n < 250 ? "50-249" : n < 1000 ? "250-999" : "1000+";

const TS_PAGE = 25;

type TsCompany = {
  name: string; domain: string | null; url: string | null; country_code: string | null; city: string | null; employee_count: number | null;
  technologies_found?: { technology?: { slug?: string }; jobs?: number; last_date_found?: string | null }[];
};

/** Companies whose job posts name SAP Business One, in the run's country and size, none the workspace
 *  knows (credits are charged per company returned). */
async function theirstackCompanies(key: string, f: RunFilters, known: string[]): Promise<Candidate[]> {
  const data: TsCompany[] = [];
  // The free plan refuses a page over 25 (403 E-020, verified Nov 2026); pages of 25 work on every plan.
  for (let page = 0; data.length < f.max; page++) {
    const limit = Math.min(TS_PAGE, f.max - data.length);
    const res = await net("https://api.theirstack.com/v1/companies/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        company_technology_slug_or: ["sap-business-one"],
        company_country_code_or: [f.country],
        ...(f.minEmployees ? { min_employee_count: f.minEmployees } : {}),
        ...(f.maxEmployees ? { max_employee_count: f.maxEmployees } : {}),
        ...(known.length ? { company_domain_not: known.slice(0, 1000) } : {}),
        limit, page,
      }),
    });
    if (!res.ok) throw new Error(t("CRM_THEIRSTACK_FAILED", await refusal(res)));
    const batch = (await res.json() as { data: TsCompany[] }).data;
    data.push(...batch);
    if (batch.length < limit) break;
  }
  const today = new Date().toISOString().slice(0, 10);
  return data.map((c) => {
    const b1 = c.technologies_found?.find((x) => x.technology?.slug === "sap-business-one");
    const signal: Signal = { kind: "theirstack", at: b1?.last_date_found?.slice(0, 10) || today, text: `SAP Business One in ${b1?.jobs ?? "its"} job posts` };
    return { name: c.name, domain: domainOf(c.domain ?? c.url), website: c.url, country: c.country_code, region: c.city, employees: bandOf(c.employee_count), signals: [signal] };
  });
}

// --- BORME ----------------------------------------------------------------------------------------------

/** A company's name as the registry and a website both write it: upper case, no accents or punctuation,
 *  no legal form. */
export function companyKey(name: string): string {
  return name.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/( (S ?L ?U?|S ?A ?U?|S ?L ?L|S COOP|SOCIEDAD (LIMITADA|ANONIMA)( UNIPERSONAL| LABORAL)?|SOCIEDAD COOPERATIVA))+$/, "").trim();
}

const unescape = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");

/** One province's acts of a day (BORME section A as XML): `NNN - NAME.` then its acts. Pure. */
export function parseBorme(xml: string): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const re = /<p class="articulo">\s*\d+\s*-\s*([\s\S]*?)<\/p>\s*<p class="parrafo">([\s\S]*?)<\/p>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push({ name: unescape(m[1]!).replace(/\.\s*$/, "").trim(), text: unescape(m[2]!).replace(/\s+/g, " ").trim() });
  return out;
}

const fold = (s: string) => s.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "");
const BORME_DAYS = 30;
const BOE = /^https:\/\/www\.boe\.es\//;

/** The last 30 days of BORME in the run's provinces, matched by name to the companies found: each act a
 *  dated signal. ponytail: exact name match after folding; a registry id (NIF) when a source gives one. */
export async function bormeSignals(provinces: string[], companies: { id: string; name: string }[], now = new Date()): Promise<Map<string, Signal[]>> {
  const byKey = new Map(companies.map((c) => [companyKey(c.name), c.id]));
  const wanted = provinces.map(fold);
  const out = new Map<string, Signal[]>();
  for (let i = 1; i <= BORME_DAYS; i++) {
    const d = new Date(now.getTime() - i * 86_400_000);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const day = d.toISOString().slice(0, 10);
    const res = await net(`https://www.boe.es/datosabiertos/api/borme/sumario/${day.replace(/-/g, "")}`, { headers: { Accept: "application/json" } });
    if (!res.ok) continue; // no issue that day
    const body = await res.json() as { data?: { sumario?: { diario?: { seccion?: { codigo: string; item?: { titulo: string; url_xml?: string; url_html?: string }[] }[] }[] } } };
    const items = (body.data?.sumario?.diario ?? []).flatMap((x) => x.seccion ?? []).filter((x) => x.codigo === "A").flatMap((x) => x.item ?? [])
      // Only BOE's own pages: the URL comes from its answer, and this server fetches it.
      .filter((it) => it.url_xml && BOE.test(it.url_xml) && wanted.some((p) => fold(it.titulo).includes(p)));
    for (const it of items) {
      const xml = await net(it.url_xml!);
      if (!xml.ok) continue;
      for (const act of parseBorme(await xml.text())) {
        const id = byKey.get(companyKey(act.name));
        if (!id) continue;
        out.set(id, [...(out.get(id) ?? []), { kind: "borme", at: day, text: act.text.slice(0, 300), url: it.url_html ?? it.url_xml! }]);
      }
    }
  }
  return out;
}

// --- a direct phone, on request (§5.4) -------------------------------------------------------------------

const FULLENRICH = "https://app.fullenrich.com/api/v2/contact/enrich/bulk";
/** A lookup still pending after this long is retried (its poll died with its process). */
const LOOKUP_STALE_MS = 10 * 60_000;

/** Find direct phone: the named person's number from the workspace's own FullEnrich key, polled in
 *  `background` until found or given up; the state and its cost on the person's source. A number found
 *  is unchecked against the exclusion list, so the phone rule refuses it until a person ticks it.
 *  ponytail: FullEnrich, the candidate the paid two-provider test starts from (§8); its winner's adapter
 *  replaces this one if another wins. */
export async function findPhone(tenantId: string, personId: string, poll = { everyMs: 10_000, tries: 30 }): Promise<void> {
  const key = keyOf(await settingsOf(tenantId), "fullenrich");
  if (!key) throw new ORPCError("BAD_REQUEST", { message: t("CRM_NO_ENRICH_KEY") });
  const [p] = await db.select({ name: person.name, linkedinUrl: person.linkedinUrl, source: person.source, objectedAt: person.objectedAt, company: company.name, domain: company.domain })
    .from(person).innerJoin(company, eq(company.id, person.companyId))
    .where(and(eq(person.id, personId), eq(person.tenantId, tenantId))).limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  if (p.objectedAt) throw new ORPCError("BAD_REQUEST", { message: t("CRM_OBJECTED") });
  const l = p.source.lookup;
  if (l?.status === "pending" && Date.now() - new Date(l.at).getTime() < LOOKUP_STALE_MS) throw new ORPCError("CONFLICT", { message: t("CRM_LOOKUP_PENDING") });
  const [first, ...rest] = p.name.trim().split(/\s+/);
  const res = await net(FULLENRICH, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: `confire ${personId}`,
      data: [{
        first_name: first, last_name: rest.join(" ") || first, company_name: p.company,
        ...(p.domain ? { domain: p.domain } : {}), ...(p.linkedinUrl ? { linkedin_url: p.linkedinUrl } : {}),
        enrich_fields: ["contact.phones"],
      }],
    }),
  });
  if (!res.ok) throw new ORPCError("BAD_GATEWAY", { message: t("CRM_ENRICH_FAILED", await refusal(res)) });
  const { enrichment_id: id } = await res.json() as { enrichment_id: string };
  await recordLookup(tenantId, personId, { provider: "fullenrich", id, status: "pending", at: new Date().toISOString() });
  background(async () => {
    for (let i = 0; i < poll.tries; i++) {
      await new Promise((r) => setTimeout(r, poll.everyMs));
      const r = await net(`${FULLENRICH}/${id}`, { headers: { Authorization: `Bearer ${key}` } });
      if (!r.ok) continue;
      const b = await r.json() as { status: string; cost?: { credits?: number }; data?: { contact_info?: { most_probable_phone?: { number?: string } } }[] };
      if (b.status === "IN_PROGRESS" || b.status === "CREATED") continue;
      const phone = b.data?.[0]?.contact_info?.most_probable_phone?.number;
      const status = b.status === "FINISHED" ? (phone ? "found" : "none") : "failed";
      await recordLookup(tenantId, personId, { provider: "fullenrich", id, status, at: new Date().toISOString(), credits: b.cost?.credits ?? 0 }, phone);
      return;
    }
    await recordLookup(tenantId, personId, { provider: "fullenrich", id, status: "failed", at: new Date().toISOString() });
  });
}

