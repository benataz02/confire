import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { fakeText, type FakeResponseStep } from "@tanstack/ai/testing";
import { aiUsage, assistantSettings, company, crmSettings, db, person, prospectRun } from "@confire/db";
import { DEFAULT_SETTINGS } from "@confire/db/crm";
import { router } from "../src/orpc/router.ts";
import { seedPipeline } from "../src/pipelines.ts";
import { useTestAdapter } from "../src/assistant/model.ts";
import { notificationsSettled } from "../src/notify.ts";
import { bormeSignals, companyKey, parseBorme, refusal, useTestNet } from "../src/prospect.ts";
import { pageText, siteLinks, verify, type RawResearch } from "../src/research.ts";
import { call, makeTenant, makeUser, tenantHeaders } from "./harness.ts";

// AI prospecting (spec 2026-11-23 §5.4): runs propose companies deduped by domain, research reads the
// company's own site first and keeps a fact only when a page fetched for it holds its quote, a person
// accepts or rejects every proposal, nothing reaches a real endpoint (useTestNet, a fake model).

let sales: { tenantId: string; slug: string };
let admin: Awaited<ReturnType<typeof makeUser>>;
let member: Awaited<ReturnType<typeof makeUser>>;
const as = (u: { cookie: string }) => ({ context: { headers: tenantHeaders(sales.slug, u.cookie) } });

beforeAll(async () => {
  sales = await makeTenant();
  await seedPipeline(sales.tenantId);
  process.env.SALES_WORKSPACE = sales.slug;
  admin = await makeUser("admin", sales.tenantId);
  member = await makeUser("member", sales.tenantId);
  await db.insert(assistantSettings).values({ tenantId: sales.tenantId, assistant: true });
});
afterAll(() => { delete process.env.SALES_WORKSPACE; });
afterEach(() => { useTestAdapter(null); useTestNet(null); });

// --- pure ---------------------------------------------------------------------------------------------

const BORME_XML = `<texto>
    <p class="articulo">536385 - ABRASIVOS MANHATTAN SA.</p>
    <p class="parrafo">Ceses/Dimisiones. Consejero: REDONDO ABAD IGNACIO JOSE. Nombramientos. Consejero: MIELGO GARCIA ROBERTO.  Datos registrales. S 8 , H VI 1132.</p>
    <p class="articulo">536391 - TRATERGA, SOCIEDAD LIMITADA.</p>
    <p class="parrafo">Nombramientos. Adm. Unico: ENRIQUE GARCIA CLAVERIA &amp; otros.</p>
</texto>`;

test("BORME: acts parsed per company; names keyed without legal form or accents", () => {
  const acts = parseBorme(BORME_XML);
  expect(acts.map((a) => a.name)).toEqual(["ABRASIVOS MANHATTAN SA", "TRATERGA, SOCIEDAD LIMITADA"]);
  expect(acts[1]!.text).toBe("Nombramientos. Adm. Unico: ENRIQUE GARCIA CLAVERIA & otros.");
  expect(companyKey("Abrasivos Manhattan, S.A.")).toBe(companyKey(acts[0]!.name));
  expect(companyKey("Traterga S.L.")).toBe(companyKey(acts[1]!.name));
  expect(companyKey("Calderería Oria S. Coop.")).toBe("CALDERERIA ORIA");
});

test("a site's pages: readable text, and the links worth reading on the same site", () => {
  const html = `<html><head><title>Oria</title><script>var x = "<p>no</p>";</script></head><body>
    <nav><a href="/empresa/">Empresa</a> <a class="x" href="https://www.oria.eus/contacto#form">Contacto</a> <a href="/blog">Blog</a>
    <a href="https://linkedin.com/company/oria">in</a> <a href="/catalogo.pdf">PDF</a> <a href="/empresa">again</a> <a href="mailto:a@oria.eus">mail</a></nav>
    <p>Calderer&iacute;a Oria &amp; hijos, &#8220;a medida&#8221;</p><p>Tel.&nbsp;943 12 34 56</p></body></html>`;
  expect(pageText(html)).toBe("Empresa Contacto Blog in PDF again mail\nCalderería Oria & hijos, “a medida”\nTel. 943 12 34 56");
  expect(siteLinks(html, "https://oria.eus", 4)).toEqual(["https://oria.eus/empresa/", "https://www.oria.eus/contacto"]);
  expect(siteLinks(html, "https://oria.eus", 1)).toEqual(["https://oria.eus/empresa/"]);
});

test("an API's refusal reads in its own words", async () => {
  const r = (body: string, status = 402) => refusal(new Response(body, { status }));
  expect(await r(JSON.stringify({ error: { code: "E-001", description: "Not enough credits" } }))).toBe("402: Not enough credits");
  expect(await r(JSON.stringify({ detail: "Invalid API key" }), 401)).toBe("401: Invalid API key");
  expect(await r(JSON.stringify({ message: "Quota exceeded" }))).toBe("402: Quota exceeded");
  expect(await r("Payment\n required")).toBe("402: Payment required");
  expect(await r("", 500)).toBe("500");
});

test("verify keeps what a fetched page holds, nothing else", () => {
  const pages = new Map([["https://oria.eus/empresa", "Calderería Oria fabrica depósitos a medida bajo plano. Tel. 943 12 34 56. Ane Etxeberria, directora técnica."]]);
  const raw: RawResearch = {
    answers: [
      { key: "configure_to_order", value: "Yes", url: "https://oria.eus/empresa/", quote: "fabrica depósitos a medida bajo plano" },
      { key: "runs_sap_b1", value: "yes", url: "https://oria.eus/empresa", quote: "trabajamos con SAP Business One" }, // not on the page
      { key: "quote_form", value: "maybe", url: "https://oria.eus/empresa", quote: "fabrica depósitos a medida" }, // not yes/no
      { key: "invented_key", value: "yes", url: "https://oria.eus/empresa", quote: "fabrica depósitos a medida" },
      { key: "products", value: "Depósitos a medida", url: "https://oria.eus/empresa", quote: "fabrica depósitos a medida" },
    ],
    people: [
      { name: "Ane Etxeberria", title: "Directora técnica", url: "https://oria.eus/empresa", quote: "Ane Etxeberria, directora técnica" },
      { name: "Jon Doe", title: "CEO", url: "https://oria.eus/empresa", quote: "Calderería Oria fabrica depósitos" }, // quote does not name him
    ],
    switchboard: { number: "+34 943 12 34 56", url: "https://oria.eus/empresa", quote: "Tel. 943 12 34 56" },
    jobs: [{ title: "Técnico de ofertas", posted: "2026-11-20", url: "https://jobs.example/1", quote: "Técnico de ofertas" }], // page not fetched
  };
  const r = verify(raw, pages, DEFAULT_SETTINGS.rubric, new Date("2026-11-30T10:00:00Z"), "m");
  expect(Object.keys(r.facts).sort()).toEqual(["configure_to_order", "products"]);
  expect(r.facts.configure_to_order).toMatchObject({ value: "yes", source: { url: "https://oria.eus/empresa", quote: "fabrica depósitos a medida bajo plano" } });
  expect(r.people.map((p) => p.name)).toEqual(["Ane Etxeberria"]);
  expect(r.switchboard?.number).toBe("+34 943 12 34 56");
  expect(r.signals).toEqual([]);
});

// --- the fakes ------------------------------------------------------------------------------------------

/** A fake model whose calls with tools each "fetch" these pages first, as the Anthropic adapter streams
 *  them. */
function fakeWithPages(pages: [string, string][]) {
  const fake = fakeText();
  const orig = fake.chatStream.bind(fake);
  fake.chatStream = async function* (o) {
    for (const [url, text] of o.tools?.length ? pages : []) {
      const id = crypto.randomUUID();
      yield {
        type: "TOOL_CALL_START", toolCallId: id, toolCallName: "web_fetch", parentMessageId: "m", model: "fake", timestamp: Date.now(), index: 0,
        metadata: { providerExecuted: true, anthropic: { serverToolType: "web_fetch", resultBlockType: "web_fetch_tool_result",
          result: { type: "web_fetch_result", url, content: { type: "document", source: { type: "text", media_type: "text/plain", data: text } } } } },
      } as never;
      yield { type: "TOOL_CALL_END", toolCallId: id, toolCallName: "web_fetch", model: "fake", timestamp: Date.now(), input: { url } } as never;
    }
    yield* orig(o);
  } as typeof fake.chatStream;
  return fake;
}

const json = (v: unknown): FakeResponseStep => ({ text: JSON.stringify(v) });
const research = (r: Partial<RawResearch>) => json({ answers: [], people: [], switchboard: null, jobs: [], ...r });

type Route = (url: string, init?: RequestInit) => Response | undefined;
function net(...routes: Route[]) {
  const seen: { url: string; body: unknown }[] = [];
  useTestNet(async (url, init) => {
    seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    for (const r of routes) { const res = r(url, init); if (res) return res; }
    return new Response("not found", { status: 404 });
  });
  return seen;
}
const ok = (v: unknown) => Response.json(v);
const html = (body: string) => new Response(`<html><body>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });

// --- settings -------------------------------------------------------------------------------------------

test("settings: admins save, keys are stored encrypted and never answered", async () => {
  await expect(call(router.crm.settings.save, { ...DEFAULT_SETTINGS, keys: {} }, as(member))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await call(router.crm.settings.save, { icp: DEFAULT_SETTINGS.icp, rubric: DEFAULT_SETTINGS.rubric, budgetUsd: 20, keys: { theirstack: "ts-secret", fullenrich: "fe-secret" } }, as(admin));
  const view = await call(router.crm.settings.get, undefined, as(member));
  expect(view.keys).toEqual({ theirstack: true, fullenrich: true });
  expect(JSON.stringify(view)).not.toContain("secret");
  const [row] = await db.select().from(crmSettings).where(eq(crmSettings.tenantId, sales.tenantId));
  expect(JSON.stringify(row!.doc)).not.toContain("ts-secret");
  await expect(call(router.crm.settings.save, { icp: DEFAULT_SETTINGS.icp, rubric: [{ key: "Bad Key", question: "?" }], budgetUsd: 20 }, as(admin)))
    .rejects.toMatchObject({ code: "BAD_REQUEST" });
});

// --- a run ----------------------------------------------------------------------------------------------

test("a run: TheirStack's finds proposed (known domains skipped), BORME acts as signals, each researched, the desk untouched until accepted", async () => {
  await call(router.crm.companies.create, { name: "Already Known", domain: "known.es" }, as(member));
  const today = new Date();
  const day = new Date(today.getTime() - 86_400_000 * (today.getDay() === 1 ? 3 : today.getDay() === 0 ? 2 : 1));
  const ymd = day.toISOString().slice(0, 10).replace(/-/g, "");
  const seen = net(
    (url) => url.includes("theirstack.com") ? ok({ data: [
      { name: "Abrasivos Manhattan, S.A.", domain: "manhattan.es", url: "https://manhattan.es", country_code: "ES", city: "Vitoria", employee_count: 80,
        technologies_found: [{ technology: { slug: "sap-business-one" }, jobs: 3, last_date_found: "2026-11-10" }] },
      { name: "Known Again", domain: "known.es", url: "https://known.es", country_code: "ES", city: null, employee_count: 5 },
      { name: "Twice", domain: "manhattan.es", url: null, country_code: "ES", city: null, employee_count: null },
    ] }) : undefined,
    (url) => url.endsWith(`/sumario/${ymd}`) ? ok({ data: { sumario: { diario: [{ seccion: [{ codigo: "A", item: [
      { titulo: "ARABA/ÁLAVA", url_xml: "https://www.boe.es/t/a.xml", url_html: "https://www.boe.es/t/a.html" },
      { titulo: "MADRID", url_xml: "https://www.boe.es/t/m.xml" },
    ] }] }] } } }) : undefined,
    (url) => url === "https://www.boe.es/t/a.xml" ? new Response(BORME_XML) : undefined,
    // The company's own site: its home page links to the page the answer is on.
    (url) => url === "https://manhattan.es" ? html(`<nav><a href="/empresa">Empresa</a></nav><p>Abrasivos Manhattan</p>`) : undefined,
    (url) => url === "https://manhattan.es/empresa" ? html(`<p>Abrasivos Manhattan fabrica muelas a medida seg&uacute;n plano del cliente.</p>`) : undefined,
  );
  const fake = fakeText();
  // The site's read has no tools: one structured call.
  fake.setResponses([research({ answers: [{ key: "configure_to_order", value: "yes", url: "https://manhattan.es/empresa", quote: "muelas a medida según plano" }] })]);
  useTestAdapter(fake);

  const { id } = await call(router.crm.runs.start, {
    brief: "abrasives makers on B1", filters: { sources: ["theirstack"], country: "ES", provinces: ["araba"], max: 10, research: true },
  }, as(member));
  await notificationsSettled();

  const [run] = await db.select().from(prospectRun).where(eq(prospectRun.id, id));
  expect(run).toMatchObject({ status: "done", found: 1, error: null });
  expect(Number(run!.costUsd)).toBeGreaterThan(0);
  // Known domains are excluded at the source (credits are charged per company).
  expect((seen.find((s) => s.url.includes("theirstack"))!.body as { company_domain_not: string[] }).company_domain_not).toContain("known.es");
  // Madrid was not asked for.
  expect(seen.some((s) => s.url === "https://www.boe.es/t/m.xml")).toBe(false);

  const rows = await db.select().from(company).where(and(eq(company.tenantId, sales.tenantId), eq(company.runId, id)));
  expect(rows).toHaveLength(1);
  const c = rows[0]!;
  expect(c).toMatchObject({ state: "proposed", domain: "manhattan.es", employees: "50-249", country: "ES" });
  expect(c.facts.configure_to_order).toMatchObject({ value: "yes", source: { url: "https://manhattan.es/empresa" } });
  expect(c.signals.map((s) => s.kind).sort()).toEqual(["borme", "theirstack"]);
  expect(c.fit?.reasons.find((r) => r.code === "sap_b1")?.ok).toBe(true);
  const usage = await db.select().from(aiUsage).where(and(eq(aiUsage.tenantId, sales.tenantId), eq(aiUsage.kind, "research")));
  expect(usage.length).toBeGreaterThan(0);

  // Proposed: not on the desk until a person accepts it.
  expect((await call(router.crm.desk, undefined, as(member))).some((r) => r.companyId === c.id)).toBe(false);
  await call(router.crm.companies.review, { id: c.id, accept: true }, as(member));
  const desk = await call(router.crm.desk, undefined, as(member));
  // Ranked by fit: it outranks the known company that has none.
  expect(desk.findIndex((r) => r.companyId === c.id)).toBeLessThan(desk.findIndex((r) => r.name === "Already Known"));
});

test("a run without research proposes only: no site read, no model call", async () => {
  const seen = net((url) => url.includes("theirstack.com") ? ok({ data: [
    { name: "Muelles Sin Leer", domain: "sinleer.es", url: "https://sinleer.es", country_code: "ES", city: null, employee_count: 30 },
  ] }) : undefined);
  const fake = fakeText();
  useTestAdapter(fake);
  const before = (await db.select().from(aiUsage).where(eq(aiUsage.tenantId, sales.tenantId))).length;
  const { id } = await call(router.crm.runs.start, { brief: "springs on B1", filters: { sources: ["theirstack"], country: "ES", provinces: [], max: 5 } }, as(member));
  await notificationsSettled();
  const [run] = await db.select().from(prospectRun).where(eq(prospectRun.id, id));
  expect(run).toMatchObject({ status: "done", found: 1, error: null });
  expect(seen.map((s) => new URL(s.url).host)).toEqual(["api.theirstack.com"]);
  expect((await db.select().from(aiUsage).where(eq(aiUsage.tenantId, sales.tenantId))).length).toBe(before);
  const [c] = await db.select().from(company).where(eq(company.runId, id));
  expect(c).toMatchObject({ state: "proposed", facts: {} });
});

test("Research reads the site first and searches the web only for what it left unknown", async () => {
  const { id } = await call(router.crm.companies.create, { name: "Calderería Oria", domain: "oria.eus" }, as(member));
  net(
    (url) => url === "https://oria.eus" ? html(`<a href="/enpresa">Enpresa</a><p>Calderería Oria</p>`) : undefined,
    (url) => url === "https://oria.eus/enpresa" ? html(`<p>Fabricamos depósitos a medida bajo plano.</p><p>Ane Etxeberria, directora técnica</p>`) : undefined,
  );
  const fake = fakeWithPages([["https://jobs.example/oria", "Calderería Oria busca técnico de ofertas con SAP Business One."]]);
  let webAsked = "";
  fake.setResponses([
    // The site's read (one call, no tools), then the web's loop and its answer.
    research({
      answers: [{ key: "configure_to_order", value: "yes", url: "https://oria.eus/enpresa", quote: "depósitos a medida bajo plano" }],
      people: [{ name: "Ane Etxeberria", title: "Directora técnica", url: "https://oria.eus/enpresa", quote: "Ane Etxeberria, directora técnica" }],
    }),
    ({ request }) => { webAsked = JSON.stringify(request); return { text: "" }; },
    research({ answers: [
      { key: "runs_sap_b1", value: "yes", url: "https://jobs.example/oria", quote: "técnico de ofertas con SAP Business One" },
      // The site already answered this one: the site's answer stays.
      { key: "configure_to_order", value: "no", url: "https://jobs.example/oria", quote: "Calderería Oria busca técnico" },
    ] }),
  ]);
  useTestAdapter(fake);
  await call(router.crm.companies.research, { id }, as(member));
  // The web call was asked only the questions the site left open.
  expect(webAsked).toContain("hiring_estimators —");
  expect(webAsked).not.toContain("configure_to_order —");
  const [c] = await db.select().from(company).where(eq(company.id, id));
  expect(c!.facts.configure_to_order).toMatchObject({ value: "yes", source: { url: "https://oria.eus/enpresa" } });
  expect(c!.facts.runs_sap_b1).toMatchObject({ value: "yes", source: { url: "https://jobs.example/oria" } });
  expect((await db.select().from(person).where(eq(person.companyId, id))).map((p) => p.name)).toEqual(["Ane Etxeberria"]);
});

test("research fails closed: a quote no fetched page holds is not kept", async () => {
  const { id } = await call(router.crm.companies.create, { name: "Sin Fuentes", domain: "sinfuentes.es" }, as(member));
  const fake = fakeText();
  fake.setResponses([{ text: "" }, research({ answers: [{ key: "configure_to_order", value: "yes", url: "https://sinfuentes.es", quote: "todo a medida desde 1970" }] })]);
  useTestAdapter(fake);
  await call(router.crm.companies.research, { id }, as(member));
  const [c] = await db.select().from(company).where(eq(company.id, id));
  expect(c!.facts).toEqual({});
});

test("rejected companies stay, teach the next run, and are never proposed again", async () => {
  const [p] = await db.insert(company).values({ tenantId: sales.tenantId, name: "Competidor SL", domain: "competidor.es", state: "proposed" }).returning();
  await expect(call(router.crm.companies.review, { id: p!.id, accept: false, reason: "competitor" }, admin && as(member))).resolves.toEqual({ ok: true });
  const fake = fakeText();
  let prompt = "";
  fake.setResponses([
    { text: "" },
    ({ request }) => { prompt = JSON.stringify(request.messages); return { text: JSON.stringify({ companies: [{ name: "Competidor", domain: "competidor.es", country: "ES", region: "", why: "x" }] }) }; },
  ]);
  useTestAdapter(fake);
  net();
  const { id } = await call(router.crm.runs.start, { brief: "CPQ users", filters: { sources: ["web"], country: "ES", provinces: [], max: 5 } }, as(member));
  await notificationsSettled();
  expect(prompt).toContain("Competidor SL (competidor.es): competitor");
  const [run] = await db.select().from(prospectRun).where(eq(prospectRun.id, id));
  expect(run).toMatchObject({ status: "done", found: 0 });
  const [still] = await db.select().from(company).where(eq(company.id, p!.id));
  expect(still).toMatchObject({ state: "rejected", rejectReason: "competitor" });
});

test("a run is refused before anything is spent when a source cannot run", async () => {
  const other = await makeTenant();
  process.env.SALES_WORKSPACE = other.slug;
  try {
    const u = await makeUser("member", other.tenantId);
    const h = { context: { headers: tenantHeaders(other.slug, u.cookie) } };
    await expect(call(router.crm.runs.start, { brief: "x y z", filters: { sources: ["theirstack"], country: "ES", provinces: [], max: 5 } }, h))
      .rejects.toMatchObject({ code: "BAD_REQUEST" }); // no TheirStack key
    await expect(call(router.crm.runs.start, { brief: "x y z", filters: { sources: ["web"], country: "ES", provinces: [], max: 5 } }, h))
      .rejects.toMatchObject({ code: "ASSISTANT_OFF" });
    expect(await db.select().from(prospectRun).where(eq(prospectRun.tenantId, other.tenantId))).toEqual([]);
  } finally { process.env.SALES_WORKSPACE = sales.slug; }
});

test("BORME scans only the provinces asked, matching by name", async () => {
  const seen = net(
    (url) => url.includes("/sumario/") ? ok({ data: { sumario: { diario: [{ seccion: [{ codigo: "A", item: [{ titulo: "GIPUZKOA", url_xml: "https://www.boe.es/t/g.xml" }] }] }] } } }) : undefined,
    (url) => url === "https://www.boe.es/t/g.xml" ? new Response(BORME_XML) : undefined,
  );
  const out = await bormeSignals(["Gipuzkoa"], [{ id: "a", name: "Traterga S.L." }, { id: "b", name: "Nadie SA" }], new Date("2026-11-30T12:00:00Z"));
  expect([...out.keys()]).toEqual(["a"]);
  expect(out.get("a")!.length).toBeGreaterThan(0);
  expect(seen.every((s) => s.url.includes("boe"))).toBe(true);
});

// --- a direct phone, on request -------------------------------------------------------------------------

test("Find direct phone: the workspace's key, polled until found; the number unchecked", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "Fono SL", domain: "fono.es" }, as(member));
  const { id } = await call(router.crm.people.create, { companyId, name: "Miren Arana", exclusionChecked: true }, as(member));
  let polls = 0;
  const seen = net(
    (url, init) => url.endsWith("/contact/enrich/bulk") && init?.method === "POST" ? ok({ enrichment_id: "e1" }) : undefined,
    (url) => url.endsWith("/contact/enrich/bulk/e1")
      ? ok(++polls < 2 ? { status: "IN_PROGRESS" } : { status: "FINISHED", cost: { credits: 10 }, data: [{ contact_info: { most_probable_phone: { number: "+34 600 11 22 33" } } }] })
      : undefined,
  );
  const { findPhone } = await import("../src/prospect.ts");
  await findPhone(sales.tenantId, id, { everyMs: 1, tries: 5 });
  expect((seen[0]!.body as { data: { first_name: string; last_name: string; domain: string }[] }).data[0]).toMatchObject({ first_name: "Miren", last_name: "Arana", domain: "fono.es" });
  const [pending] = await db.select().from(person).where(eq(person.id, id));
  expect(pending!.source.lookup?.status).toBe("pending");
  await notificationsSettled();
  const [p] = await db.select().from(person).where(eq(person.id, id));
  expect(p!.phone).toBe("+34 600 11 22 33");
  expect(p!.exclusionCheckedAt).toBeNull();
  expect(p!.source.lookup).toMatchObject({ provider: "fullenrich", status: "found", credits: 10 });
});

// --- after a call ---------------------------------------------------------------------------------------

test("Fill from notes proposes, Draft follow-up drafts; both metered, neither writes", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "Notas SL", domain: "notas.es", country: "FR" }, as(member));
  const { id: personId } = await call(router.crm.people.create, { companyId, name: "Claire" }, as(member));
  const { id } = await call(router.crm.activities.create, { companyId, personId, kind: "call", note: "Claire wants a demo next Tuesday 10:00, send info by email" }, as(member));
  const fake = fakeText();
  let draftPrompt = "";
  fake.setResponses([
    json({ next: { kind: "meeting", dueAt: "2026-12-08T10:00", note: "Demo" }, personTitle: null, problem: null, decider: null, timeline: null, emailRequested: true }),
    ({ request }) => { draftPrompt = JSON.stringify(request.messages); return { text: JSON.stringify({ subject: "Demo", body: "Bonjour Claire" }) }; },
  ]);
  useTestAdapter(fake);
  const before = await db.select().from(person).where(eq(person.id, personId));
  expect(await call(router.crm.activities.fillFromNotes, { id }, as(member))).toMatchObject({ emailRequested: true, next: { kind: "meeting" } });
  expect(await call(router.crm.activities.draftFollowUp, { id }, as(member))).toEqual({ subject: "Demo", body: "Bonjour Claire" });
  // France: the draft carries where the address came from.
  expect(draftPrompt).toContain("French");
  expect(draftPrompt).toContain("Footer: yes");
  expect(await db.select().from(person).where(eq(person.id, personId))).toEqual(before);
  expect((await db.select().from(aiUsage).where(and(eq(aiUsage.tenantId, sales.tenantId), eq(aiUsage.kind, "notes")))).length).toBe(2);
});
