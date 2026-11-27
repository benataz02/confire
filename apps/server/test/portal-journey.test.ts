import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, asc, eq } from "drizzle-orm";
import {
  activeSteps, configModel, configuration, configurationEvent, db, journeyOf, sapConnection, SEEDED_PIPELINES, type Next,
} from "@confire/db";
import { figuresOf, nextSql } from "../src/portal/journey.ts";
import { tenantPipelines } from "../src/pipeline-sql.ts";
import { advanceSapSteps } from "../src/config-timeline.ts";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, onPipeline, tenantHeaders, TEST_MODEL } from "./harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "./mock-agent.ts";

// The portal home's one rule (spec 2026-11-06-portal-home; pipelines spec §5.4): journeyOf (pure, tested
// in @confire/db) says where a request stands and whose move it is; here, its SQL twin and the figures.

test("figures: the banner's three to-dos", () => {
  expect(figuresOf(["answer", "changes", "review", "review", "progress", "finish", "done", "lost"] as Next[]))
    .toEqual({ needAnswer: 2, withSupplier: 2, inDelivery: 1 });
});

test("nextSql: journeyOf in Postgres, for every step of the portal pipeline, private or not", async () => {
  const t = await makeTenant();
  const [m] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const steps = activeSteps(SEEDED_PIPELINES.requests.steps, { beas: false });
  const rows = steps.flatMap((s) => [false, true].map((clientPrivate) => ({ step: s.key, clientPrivate })));
  const ids = await db.insert(configuration).values(await onPipeline(rows.map((r, i) => ({
    tenantId: t.tenantId, modelId: m!.id, name: String(i), createdBy: "u", portalCardCode: "C1", ...r,
  })))).returning({ id: configuration.id, name: configuration.name });
  const next = nextSql(await tenantPipelines(t.tenantId));
  const got = await db.select({ name: configuration.name, next }).from(configuration).where(eq(configuration.tenantId, t.tenantId));
  const byName = new Map(got.map((g) => [g.name, g.next]));
  expect(ids.map((r) => byName.get(r.name))).toEqual(rows.map((r) => journeyOf(steps, { ...r, portal: true, entered: null }).next));
});

// The fixed steps follow SAP and Beas (pipelines spec §5.2, §5.3): through the real walk, the mock agent's
// B1 and Beas, enterFixed and its events.
describe("advanceSapSteps with Beas: the reclamation overlay", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent({}); });
  afterAll(() => agent.stop());

  async function world(beas = true) {
    const t = await makeTenant();
    await connectTenant(t.tenantId, agent);
    agent.health.beas = beas;
    const admin = await makeUser("admin", t.tenantId);
    await call(router.sap.agentStatus, undefined, { context: { headers: tenantHeaders(t.slug, admin.cookie) } });
    const [m] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
    const q = (name: string, step = "quoted") => ({
      tenantId: t.tenantId, modelId: m!.id, name, createdBy: admin.userId, step, b1DocEntry: 900, b1Company: agent.company.db, quotedAt: new Date(),
    });
    const [a, b] = await db.insert(configuration).values(await onPipeline([q("A"), q("B")])).returning();
    agent.store.Quotations = [{ DocEntry: 900, DocumentLines: [{ LineNum: 0, U_CF_Config: a!.id }, { LineNum: 1, U_CF_Config: b!.id }] }];
    agent.store.Orders = [{ DocEntry: 70, DocNum: 7070, DocDate: "2026-11-01", CardCode: "C1", DocumentLines: [
      { LineNum: 0, BaseType: 23, BaseEntry: 900, BaseLine: 0 }, { LineNum: 1, BaseType: 23, BaseEntry: 900, BaseLine: 1 },
    ] }];
    delete agent.store.Invoices;
    agent.store["beas:WorkorderPos"] = [];
    agent.store["beas:Reclamation"] = [];
    const step = async (id: string) => (await db.select({ step: configuration.step }).from(configuration).where(eq(configuration.id, id)))[0]!.step;
    const moves = async (id: string) => (await db.select().from(configurationEvent)
      .where(and(eq(configurationEvent.configurationId, id), eq(configurationEvent.kind, "moved"))).orderBy(asc(configurationEvent.at)))
      .map((e) => e.payload as { to: string; from: string; by: string });
    const recl = (id: number, line: number, finishDate = "") =>
      ({ id, documentNo: String(id), status: 1, baseObjType: "O", baseDocEntry: 70, baseLineNum: line, cardCode: "C1", reclamationDate: "2026-11-10T00:00Z", finishDate });
    return { ...t, a: a!, b: b!, step, moves, recl, walk: () => advanceSapSteps(t.tenantId, eq(configuration.tenantId, t.tenantId)) };
  }

  test("agentStatus stores whether the agent serves Beas", async () => {
    const on = await world(true);
    expect((await db.select().from(sapConnection).where(eq(sapConnection.tenantId, on.tenantId)))[0]!.beas).toBe(true);
    const off = await world(false);
    expect((await db.select().from(sapConnection).where(eq(sapConnection.tenantId, off.tenantId)))[0]!.beas).toBe(false);
  });

  test("an open reclamation on A's order line: A on reclamation, B quoted beside it only ordered; closed, A drops back", async () => {
    const w = await world();
    agent.store["beas:Reclamation"] = [w.recl(7, 0)];
    await w.walk();
    expect([await w.step(w.a.id), await w.step(w.b.id)]).toEqual(["reclamation", "ordered"]);
    // An invoice raised meanwhile leaves it on reclamation, and is what it drops back to.
    agent.store.Invoices = [{ DocEntry: 80, DocNum: 8080, DocDate: "2026-11-12", CardCode: "C1", DocumentLines: [{ LineNum: 0, BaseType: 17, BaseEntry: 70, BaseLine: 0 }] }];
    await w.walk();
    expect(await w.step(w.a.id)).toBe("reclamation");
    agent.store["beas:Reclamation"] = [w.recl(7, 0, "2026-11-20T00:00Z")];
    await w.walk();
    expect(await w.step(w.a.id)).toBe("invoiced");
    expect((await w.moves(w.a.id)).map((m) => `${m.from}>${m.to}:${m.by}`)).toEqual(["quoted>ordered:sap", "ordered>reclamation:sap", "reclamation>invoiced:sap"]);
  });

  test("without Beas no Beas read, and the reclamation stays off", async () => {
    const w = await world(false);
    agent.store["beas:Reclamation"] = [w.recl(7, 0)];
    const before = agent.calls.filter((c) => c.route.startsWith("/beas")).length;
    await w.walk();
    expect(agent.calls.filter((c) => c.route.startsWith("/beas")).length).toBe(before);
    expect(await w.step(w.a.id)).toBe("ordered");
  });

  test("SAP wins: an order on a configuration marked lost still makes it ordered", async () => {
    const w = await world(false);
    await db.update(configuration).set({ step: "lost" }).where(eq(configuration.id, w.a.id));
    await w.walk();
    expect(await w.step(w.a.id)).toBe("ordered");
  });

  test("a work order on A's order line puts A in production", async () => {
    const w = await world();
    agent.store["beas:WorkorderPos"] = [{ DocEntry: 501, LineNumber: 10, BaseType: "K", BaseDocEntry: 7070, BaseLineNumber2: 0 }];
    agent.store["beas:Workorder"] = [{ DocEntry: 501, DocNum: "001501", DocDate: "2026-11-05T00:00Z", CardCode: "C1", Closed: 0 }];
    await w.walk();
    expect([await w.step(w.a.id), await w.step(w.b.id)]).toEqual(["in_production", "ordered"]);
  });
});
