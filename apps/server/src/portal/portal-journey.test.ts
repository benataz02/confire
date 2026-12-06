import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  configModel, configuration, db, journeyOf, lifecycleOf, sapConnection, type Next,
} from "@confire/db";
import { figuresOf, nextSql } from "./journey.ts";
import { router } from "../orpc/router.ts";
import { call, makeTenant, makeUser, placed, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The portal home's one rule (spec 2026-11-06-portal-home; lifecycle spec 2026-11-29): journeyOf (pure, tested
// in @confire/db) says where a request stands and whose move it is; here, its SQL twin and the figures.

test("figures: the banner's three to-dos", () => {
  expect(figuresOf(["answer", "changes", "review", "review", "progress", "finish", "done", "lost"] as Next[]))
    .toEqual({ needAnswer: 2, withSupplier: 2, inDelivery: 1 });
});

test("nextSql: journeyOf in Postgres, for every step of the request lifecycle, private or not", async () => {
  const t = await makeTenant();
  const [m] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const lc = lifecycleOf(true, { beas: false });
  const rows = lc.steps.flatMap((s) => [false, true].map((clientPrivate) => ({ step: s.key, clientPrivate })));
  const ids = await db.insert(configuration).values(placed(rows.map((r, i) => ({
    tenantId: t.tenantId, modelId: m!.id, name: String(i), createdBy: "u", portalCardCode: "C1", ...r,
  })))).returning({ id: configuration.id, name: configuration.name });
  const next = nextSql();
  const got = await db.select({ name: configuration.name, next }).from(configuration).where(eq(configuration.tenantId, t.tenantId));
  const byName = new Map(got.map((g) => [g.name, g.next]));
  expect(ids.map((r) => byName.get(r.name))).toEqual(rows.map((r) => journeyOf(lc, { ...r, entered: null }).next));
});

// The walk itself (and its reclamation overlay) is tested in lifecycle/walk.test.ts.
describe("agentStatus and Beas", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent({}); });
  afterAll(() => agent.stop());

  async function world(beas = true) {
    const t = await makeTenant();
    await connectTenant(t.tenantId, agent);
    agent.health.beas = beas;
    const admin = await makeUser("admin", t.tenantId);
    await call(router.sap.agentStatus, undefined, { context: { headers: tenantHeaders(t.slug, admin.cookie) } });
    return t;
  }

  test("agentStatus stores whether the agent serves Beas", async () => {
    const on = await world(true);
    expect((await db.select().from(sapConnection).where(eq(sapConnection.tenantId, on.tenantId)))[0]!.beas).toBe(true);
    const off = await world(false);
    expect((await db.select().from(sapConnection).where(eq(sapConnection.tenantId, off.tenantId)))[0]!.beas).toBe(false);
  });
});
