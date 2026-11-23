import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { activeSteps, configModel, configuration, db, journeyOf, SEEDED_PIPELINES, type Next } from "@confire/db";
import { figuresOf, nextSql } from "../src/portal/journey.ts";
import { tenantPipelines } from "../src/pipeline-sql.ts";
import { makeTenant, onPipeline, TEST_MODEL } from "./harness.ts";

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
