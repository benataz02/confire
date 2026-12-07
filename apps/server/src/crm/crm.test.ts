import { beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { activity, company, db, deal, dealQuotation, DEFAULT_PRESETS, license, person, pipeline, quotation } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { salesTenant } from "@confire/db/license";
import { setLicense } from "../license/license.ts";
import { router } from "../orpc/router.ts";
import { demoRoutes } from "./demo-request.ts";
import { seedPipeline } from "./pipelines.ts";
import { call, makeQuotation, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// The CRM (spec 2026-11-23 §5.3): an add-on (licensing spec 2026-12-03), every table fenced on the tenant,
// deals moved by deals.ts with a move activity each, quotations linked from the CRM side only.

const NO_QUERY = { select: [], filter: [], orderby: [] };
let sales: { tenantId: string; slug: string };
let admin: Awaited<ReturnType<typeof makeUser>>;
let member: Awaited<ReturnType<typeof makeUser>>;
const as = (u: { cookie: string }, slug = sales.slug) => ({ context: { headers: tenantHeaders(slug, u.cookie) } });

beforeAll(async () => {
  sales = await makeTenant();
  await seedPipeline(sales.tenantId); // makeTenant inserts the org directly, past auth.ts' hook
  await setLicense(sales.tenantId, { sales: true }, "test"); // where the site form's leads land
  admin = await makeUser("admin", sales.tenantId);
  member = await makeUser("member", sales.tenantId);
});

test("crmProcedure refuses a workspace without the CRM add-on, and me.license says whether it has it", async () => {
  const other = await makeTenant({ crmSince: null });
  const elsewhere = await makeUser("admin", other.tenantId);
  await expect(call(router.crm.desk, undefined, as(elsewhere, other.slug))).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "crm" } });
  expect((await call(router.me, undefined, as(elsewhere, other.slug))).license.crm).toBe(false);
  expect((await call(router.me, undefined, as(member))).license.crm).toBe(true);
  expect(await call(router.crm.desk, undefined, as(member))).toBeArray();
  // Pipelines are its admins'.
  await expect(call(router.crm.pipelines.save, { name: "X", steps: [], isDefault: false }, as(member))).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("companies dedupe by domain; another tenant's rows are not reachable", async () => {
  const { id } = await call(router.crm.companies.create, { name: "Talleres Arrieta", website: "https://www.Arrieta.es/contacto" }, as(member));
  const [row] = await db.select().from(company).where(eq(company.id, id));
  expect(row!.domain).toBe("arrieta.es");
  await expect(call(router.crm.companies.create, { name: "Arrieta bis", domain: "arrieta.es" }, as(member)))
    .rejects.toMatchObject({ code: "CONFLICT", data: { id } });

  // A row of another tenant, under the sales workspace's session: not found, not changed.
  const other = await makeTenant();
  const [foreign] = await db.insert(company).values({ tenantId: other.tenantId, name: "Foreign" }).returning();
  const [foreignPerson] = await db.insert(person).values({ tenantId: other.tenantId, companyId: foreign!.id, name: "F", source: { kind: "manual", at: "" } }).returning();
  await expect(call(router.crm.companies.get, { id: foreign!.id }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(call(router.crm.companies.update, { id: foreign!.id, name: "Mine now" }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(call(router.crm.people.update, { id: foreignPerson!.id, name: "Mine" }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(call(router.crm.people.create, { companyId: foreign!.id, name: "Spy" }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(call(router.crm.activities.create, { companyId: foreign!.id, kind: "note", note: "x" }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(call(router.crm.deals.create, { companyId: foreign!.id, name: "D" }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  const names = (await call(router.crm.companies.rows, { query: NO_QUERY, top: 100 }, as(member))).rows.map((r) => r.name);
  expect(names).toContain("Talleres Arrieta");
  expect(names).not.toContain("Foreign");
  expect((await call(router.crm.people.rows, { query: NO_QUERY, top: 100 }, as(member))).rows.map((r) => r.name)).not.toContain("F");
});

test("the desk: never-contacted companies, then a logged outcome sets the next step", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "Metalúrgica Oria", domain: "oria.eus" }, as(member));
  const { id: personId } = await call(router.crm.people.create, { companyId, name: "Ane", email: "ane@oria.eus" }, as(member));
  expect((await call(router.crm.desk, undefined, as(member))).find((r) => r.companyId === companyId)?.reason).toBe("new");

  // No answer: a call task in two working days, so off today's desk.
  await call(router.crm.logCall, { companyId, personId, outcome: "no_answer", noticeGiven: true, emailRequested: true }, as(member));
  const tasks = await db.select().from(activity).where(and(eq(activity.companyId, companyId), eq(activity.kind, "call")));
  expect(tasks.filter((a) => a.doneAt === null && a.dueAt !== null)).toHaveLength(1);
  expect((await call(router.crm.desk, undefined, as(member))).some((r) => r.companyId === companyId)).toBe(false);
  const [p] = await db.select().from(person).where(eq(person.id, personId));
  expect(p!.noticeSentAt).not.toBeNull();
  expect(p!.channels.email).toMatchObject({ state: "allowed", basis: "consent" });
  expect(p!.channels.email!.evidence).toStartWith("call:");

  // Not interested parks it for six months; the open call task closes.
  await call(router.crm.logCall, { companyId, personId, outcome: "not_interested" }, as(member));
  const [parked] = await db.select().from(company).where(eq(company.id, companyId));
  expect(parked!.recontactAt!.getTime()).toBeGreaterThan(Date.now() + 150 * 86_400_000);
  const open = await db.select().from(activity).where(and(eq(activity.companyId, companyId), eq(activity.kind, "call")));
  expect(open.filter((a) => a.doneAt === null)).toHaveLength(0);

  // Meeting booked: a deal on the default pipeline's first step, the person on it, the meeting as its task.
  const at = new Date(Date.now() + 3 * 86_400_000);
  const { dealId } = await call(router.crm.logCall, { companyId, personId, outcome: "meeting_booked", at }, as(member));
  const [d] = await db.select().from(deal).where(eq(deal.id, dealId!));
  expect(d).toMatchObject({ step: "demo_booked", personId, companyId });
  const [meeting] = await db.select().from(activity).where(and(eq(activity.dealId, dealId!), eq(activity.kind, "meeting")));
  expect(meeting!.dueAt!.getTime()).toBe(at.getTime());
});

test("moveDeal writes a move activity per move, to any step of its pipeline", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "Calderería Navarra" }, as(member));
  const { id } = await call(router.crm.deals.create, { companyId, name: "Pilot", value: 12000 }, as(member));
  expect(await call(router.crm.deals.move, { id, to: "offer_sent" }, as(member))).toEqual({ moved: true });
  expect(await call(router.crm.deals.move, { id, to: "offer_sent" }, as(member))).toEqual({ moved: false });
  expect(await call(router.crm.deals.move, { id, to: "demo_held" }, as(member))).toEqual({ moved: true }); // back is fine
  await expect(call(router.crm.deals.move, { id, to: "nowhere" }, as(member))).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const moves = await db.select().from(activity).where(and(eq(activity.dealId, id), eq(activity.kind, "move")));
  expect(moves.map((m) => m.payload)).toEqual(expect.arrayContaining([{ from: "demo_booked", to: "offer_sent" }, { from: "offer_sent", to: "demo_held" }]));
  expect(moves).toHaveLength(2);

  // Stalled is computed on read: a step past its stallDays.
  await db.update(deal).set({ stepAt: new Date(Date.now() - 60 * 86_400_000) }).where(eq(deal.id, id));
  const stalled = await call(router.crm.deals.rows, { query: { ...NO_QUERY, filter: [{ field: "stalled", op: "eq", value: "yes" }] }, top: 100 }, as(member));
  expect(stalled.rows.map((r) => r.id)).toContain(id);
});

test("linkQuotation: this tenant's staff-visible ones only, one deal each; deleting either side drops the link", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "Link Co", cardCode: "C-LINK" }, as(member));
  const { id: dealA } = await call(router.crm.deals.create, { companyId, name: "A" }, as(member));
  const { id: dealB } = await call(router.crm.deals.create, { companyId, name: "B" }, as(member));
  const q1 = await makeQuotation(sales.tenantId, { cardCode: "C-LINK" });

  const other = await makeTenant();
  const foreign = await makeQuotation(other.tenantId);
  const unsent = await makeQuotation(sales.tenantId, { fromPortal: true, clientPrivate: true, cardCode: "C-LINK" });
  for (const quotationId of [foreign.id, unsent.id])
    await expect(call(router.crm.deals.link, { id: dealA, quotationId }, as(member))).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await call(router.crm.deals.linkable, { search: "" }, as(member))).map((q) => q.id)).not.toContain(unsent.id);

  await call(router.crm.deals.link, { id: dealA, quotationId: q1.id }, as(member));
  await call(router.crm.deals.link, { id: dealA, quotationId: q1.id }, as(member)); // again: no-op
  await expect(call(router.crm.deals.link, { id: dealB, quotationId: q1.id }, as(member))).rejects.toMatchObject({ code: "CONFLICT" });
  const page = await call(router.crm.deals.get, { id: dealA }, as(member));
  expect(page.quotations).toEqual([expect.objectContaining({ id: q1.id, step: "draft", cardCode: "C-LINK", stepView: expect.objectContaining({ key: "draft" }) })]);
  expect((await call(router.crm.deals.linkable, { search: "C-LINK" }, as(member))).map((q) => q.id)).not.toContain(q1.id);

  await db.delete(quotation).where(eq(quotation.id, q1.id));
  expect(await db.select().from(dealQuotation).where(eq(dealQuotation.dealId, dealA))).toHaveLength(0);
  const q2 = await makeQuotation(sales.tenantId);
  await call(router.crm.deals.link, { id: dealB, quotationId: q2.id }, as(member));
  await call(router.crm.deals.remove, { id: dealB }, as(member));
  expect(await db.select().from(dealQuotation).where(eq(dealQuotation.quotationId, q2.id))).toHaveLength(0);
  expect(await db.select().from(quotation).where(eq(quotation.id, q2.id))).toHaveLength(1); // the app's row stays
});

test("newQuotation: a staff draft for the deal's company, linked, named as the CRM knows it when SAP is silent", async () => {
  const { id: companyId } = await call(router.crm.companies.create, { name: "New Co", cardCode: "C-NEW" }, as(member));
  const { id: dealId } = await call(router.crm.deals.create, { companyId, name: "N" }, as(member));
  const { id } = await call(router.crm.deals.newQuotation, { id: dealId }, as(member));
  const [q] = await db.select().from(quotation).where(eq(quotation.id, id));
  expect(q).toMatchObject({ tenantId: sales.tenantId, step: "draft", fromPortal: false, clientPrivate: false, createdBy: member.userId });
  // No agent paired here: SAP never named the partner, so the CRM's name stands in.
  expect(q!.draft!.header).toMatchObject({ CardCode: "C-NEW", CardName: "New Co" });
  expect(q).toMatchObject({ cardCode: "C-NEW", cardName: "New Co" });
  expect((await call(router.crm.deals.get, { id: dealId }, as(member))).quotations.map((r) => r.id)).toEqual([id]);
});

test("without Read on Quotations a deal lists none, and linking or starting one is refused", async () => {
  const t = await makeTenant();
  await seedPipeline(t.tenantId);
  const boss = await makeUser("admin", t.tenantId);
  const rep = await makeUser("member", t.tenantId);
  const on = (u: { cookie: string }) => as(u, t.slug);
  const { id: companyId } = await call(router.crm.companies.create, { name: "Fenced Co" }, on(boss));
  const { id } = await call(router.crm.deals.create, { companyId, name: "F" }, on(boss));
  const q = await makeQuotation(t.tenantId);
  await call(router.crm.deals.link, { id, quotationId: q.id }, on(boss));
  await storePreset(t.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });

  expect((await call(router.crm.deals.get, { id }, on(boss))).quotations.map((r) => r.id)).toEqual([q.id]);
  const page = await call(router.crm.deals.get, { id }, on(rep));
  expect(page.deal.id).toBe(id); // the deal itself is the CRM's
  expect(page.quotations).toEqual([]);
  const refused = { code: "FORBIDDEN" };
  await expect(call(router.crm.deals.link, { id, quotationId: q.id }, on(rep))).rejects.toMatchObject(refused);
  await expect(call(router.crm.deals.unlink, { id, quotationId: q.id }, on(rep))).rejects.toMatchObject(refused);
  await expect(call(router.crm.deals.linkable, { search: "" }, on(rep))).rejects.toMatchObject(refused);
  await expect(call(router.crm.deals.newQuotation, { id }, on(rep))).rejects.toMatchObject(refused);
  expect(await db.select().from(quotation).where(eq(quotation.tenantId, t.tenantId))).toHaveLength(1);
});

test("pipelines: one refusal naming every problem; a step deals sit on cannot go; the default moves", async () => {
  await expect(call(router.crm.pipelines.save, { name: "Bad", steps: [{ key: "won", outcome: "won" }], isDefault: false }, as(admin)))
    .rejects.toMatchObject({ code: "BAD_REQUEST", data: { problems: expect.arrayContaining([expect.objectContaining({ code: "CRM_PIPELINE_FIRST_OPEN" })]) } });

  const steps = [{ key: "s1", label: "Talk" }, { key: "s2", label: "Sign" }, { key: "won", outcome: "won" as const }, { key: "lost", outcome: "lost" as const }];
  const { id } = await call(router.crm.pipelines.save, { name: "Partners", steps, isDefault: false }, as(admin));
  const { id: companyId } = await call(router.crm.companies.create, { name: "Pipe Co" }, as(member));
  const { id: dealId } = await call(router.crm.deals.create, { companyId, name: "P", pipelineId: id }, as(member));
  await call(router.crm.deals.move, { id: dealId, to: "s2" }, as(member));

  await expect(call(router.crm.pipelines.save, { id, name: "Partners", steps: steps.filter((s) => s.key !== "s2"), isDefault: false }, as(admin)))
    .rejects.toMatchObject({ code: "CONFLICT" });
  // Renaming and reordering apply at once; removing an empty step is fine.
  await call(router.crm.pipelines.save, { id, name: "Partners", steps: [steps[1]!, { ...steps[0]!, label: "Call" }, steps[2]!, steps[3]!].filter((s) => s.key !== "s1"), isDefault: true }, as(admin));
  const all = await db.select().from(pipeline).where(eq(pipeline.tenantId, sales.tenantId));
  expect(all.filter((p) => p.isDefault).map((p) => p.id)).toEqual([id]);
  await expect(call(router.crm.pipelines.remove, { id }, as(admin))).rejects.toMatchObject({ code: "CONFLICT" }); // default, and in use
  // Back to the seeded one as the default, so the other tests' Meeting booked lands there.
  const seeded = all.find((p) => p.id !== id && p.name === "New customers")!;
  await call(router.crm.pipelines.save, { id: seeded.id, name: seeded.name, steps: seeded.steps, isDefault: true }, as(admin));
});

test("a demo request lands in the sales workspace as a company, a person with an email permission and a call task", async () => {
  process.env.DEMO_INBOX = "owner@example.com";
  try {
    const post = (email: string) => demoRoutes().request("/api/demo-request", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.9", referer: "https://confire.ai/?utm_source=li" },
      body: new URLSearchParams({ name: "Iker", email, company: "Forjas Urola", erp: "b1", volume: "10-50", role: "sales", message: "Hola", lang: "es" }).toString(),
    });
    expect((await post("iker@urola.eus")).headers.get("location")).toBe("/es/thanks/");
    await post("Iker@urola.eus"); // the same person again: no second row
    const [c] = await db.select().from(company).where(and(eq(company.tenantId, sales.tenantId), eq(company.domain, "urola.eus")));
    expect(c!.name).toBe("Forjas Urola");
    const people = await db.select().from(person).where(eq(person.companyId, c!.id));
    expect(people).toHaveLength(1);
    expect(people[0]!.source).toMatchObject({ kind: "demo_form", ref: "utm_source=li" });
    expect(people[0]!.channels.email).toMatchObject({ state: "allowed", basis: "consent" });
    const calls = await db.select().from(activity).where(and(eq(activity.companyId, c!.id), eq(activity.kind, "call")));
    expect(calls.every((a) => a.doneAt === null && a.dueAt !== null)).toBe(true);
    expect(calls[0]!.note).toContain("[call]");
    expect((await call(router.crm.desk, undefined, as(member))).find((r) => r.companyId === c!.id)?.reason).toBe("due");
  } finally {
    delete process.env.DEMO_INBOX;
  }
});

test("one sales workspace: switching another on moves the flag, and one without the CRM gets no leads", async () => {
  const other = await makeTenant();
  await setLicense(other.tenantId, { sales: true }, "test");
  expect(await salesTenant()).toBe(other.tenantId);
  expect((await db.select().from(license).where(eq(license.tenantId, sales.tenantId)))[0]!.sales).toBe(false);
  await setLicense(other.tenantId, { crm: false }, "test");
  expect(await salesTenant()).toBeNull();
  await setLicense(sales.tenantId, { sales: true }, "test"); // back, for the tests after
});

test("a sapOptional workspace is never sent to pairing", async () => {
  const w = await makeTenant();
  const owner = await makeUser("owner", w.tenantId);
  const lobby = () => call(router.sap.lobby, undefined, { context: { headers: new Headers({ cookie: owner.cookie }) } });
  expect((await lobby()).workspace?.needsAgent).toBe(true);
  const { setSapOptional } = await import("../sap/sap-optional.ts");
  await setSapOptional(w.tenantId, true);
  expect((await lobby()).workspace?.needsAgent).toBe(false);
  expect((await call(router.me, undefined, as(owner, w.slug))).sapOptional).toBe(true);
  await setSapOptional(w.tenantId, false);
  expect((await lobby()).workspace?.needsAgent).toBe(true);
});
