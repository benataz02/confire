import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { configModel, configuration, db, pipeline, sapConnection, SEEDED_PIPELINES, type PipelineStep } from "@confire/db";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, onPipeline, tenantHeaders, TEST_MODEL } from "./harness.ts";

// Settings → Pipelines (spec §5.2): pipelines.ts is the only writer; every problem in one refusal, and a
// pipeline configurations sit on keeps what they stand on.

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; data?: { problems?: { field: string; code: string }[] } }) =>
  ({ code: e.code, problems: (e.data?.problems ?? []).map((x) => `${x.field}|${x.code}`) }));

async function world() {
  const t = await makeTenant();
  // A workspace with SAP: its configuration pipelines must hold `quoted`.
  await db.insert(sapConnection).values({ tenantId: t.tenantId, agentUrl: "http://x", secret: "s" });
  const admin = await makeUser("admin", t.tenantId);
  const member = await makeUser("member", t.tenantId);
  const as = (cookie: string) => ({ context: { headers: tenantHeaders(t.slug, cookie) } });
  const [m] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const list = () => call(router.pipelines.list, undefined, as(member.cookie));
  const quotes = async () => (await list()).find((p) => p.defaultFor === "internal")!;
  return { ...t, admin: as(admin.cookie), member: as(member.cookie), model: m!, list, quotes };
}

describe("pipelines", () => {
  test("every workspace has Requests and Quotes, with counts per step", async () => {
    const w = await world();
    const all = await w.list();
    expect(all.map((p) => [p.name, p.defaultFor])).toEqual([["Quotes", "internal"], ["Requests", "portal"]]);
    await db.insert(configuration).values(await onPipeline([
      { tenantId: w.tenantId, modelId: w.model.id, name: "a", createdBy: "u" },
      { tenantId: w.tenantId, modelId: w.model.id, name: "b", createdBy: "u", step: "quoted" },
    ]));
    expect((await w.quotes()).counts).toEqual({ draft: 1, quoted: 1 });
  });

  test("save: a new step anywhere, a label, a stall; admins only", async () => {
    const w = await world();
    const q = await w.quotes();
    const steps: PipelineStep[] = [q.steps[0]!, { key: "s_nego01", label: "Negotiation", turn: "staff", stallDays: 5 }, ...q.steps.slice(1)];
    expect((await refusal(call(router.pipelines.save, { id: q.id, name: q.name, defaultFor: "internal", steps }, w.member)))?.code).toBe("FORBIDDEN");
    const saved = await call(router.pipelines.save, { id: q.id, name: "Quotes", defaultFor: "internal", steps }, w.admin);
    expect(saved.steps.map((s) => s.key).slice(0, 3)).toEqual(["draft", "s_nego01", "quoted"]);
  });

  test("every problem at once, nothing written", async () => {
    const w = await world();
    const q = await w.quotes();
    const r = await refusal(call(router.pipelines.save, {
      id: q.id, name: "Quotes", defaultFor: "internal",
      steps: [{ key: "quoted", fixed: "quoted" }, { key: "x", turn: "staff", label: "" }],
    }, w.admin));
    expect(r?.code).toBe("BAD_REQUEST");
    expect(r?.problems).toEqual(expect.arrayContaining(["other|PIPELINE_FIRST_CUSTOM", "x:label|PIPELINE_LABEL_LENGTH"]));
    expect((await w.quotes()).steps).toEqual(SEEDED_PIPELINES.quotes.steps);
  });

  test("in use: a step configurations sit on is not removed, re-turned, moved across a fixed step; the first stays", async () => {
    const w = await world();
    const req = (await w.list()).find((p) => p.defaultFor === "portal")!;
    await db.insert(configuration).values(await onPipeline([
      { tenantId: w.tenantId, modelId: w.model.id, name: "r", createdBy: "u", portalCardCode: "C1", step: "in_review" },
      { tenantId: w.tenantId, modelId: w.model.id, name: "d", createdBy: "u", portalCardCode: "C1" },
    ]));
    const save = (steps: PipelineStep[]) => refusal(call(router.pipelines.save, { id: req.id, name: req.name, defaultFor: "portal", steps }, w.admin));
    const without = req.steps.filter((s) => s.key !== "in_review");
    expect((await save(without))?.problems).toEqual(["in_review:key|PIPELINE_IN_USE_REMOVED"]);
    const returned = req.steps.map((s) => (s.key === "in_review" ? { ...s, turn: "client" as const } : s));
    expect((await save(returned))?.problems).toEqual(["in_review:turn|PIPELINE_IN_USE_TURN"]);
    const i = req.steps.findIndex((s) => s.key === "in_review");
    const across = [...req.steps.slice(0, i), ...req.steps.slice(i + 1, i + 2), req.steps[i]!, ...req.steps.slice(i + 2)];
    expect((await save(across))?.problems).toEqual(["in_review:key|PIPELINE_IN_USE_ACROSS"]);
    const newFirst = [{ key: "s_first1", turn: "client" as const, label: "Brief" }, ...req.steps];
    expect((await save(newFirst))?.problems).toEqual(["draft:key|PIPELINE_IN_USE_FIRST"]);
    // A label, a stall and a new step elsewhere apply at once.
    const fine = req.steps.map((s) => (s.key === "in_review" ? { ...s, label: "Checking", stallDays: 3 } : s));
    expect(await save(fine)).toBeNull();
  });

  test("defaults move atomically; a pipeline in use or a default is not deleted", async () => {
    const w = await world();
    const q = await w.quotes();
    const created = await call(router.pipelines.save, { name: "Big deals", defaultFor: "internal", steps: SEEDED_PIPELINES.quotes.steps }, w.admin);
    const all = await w.list();
    expect(all.find((p) => p.id === created.id)!.defaultFor).toBe("internal");
    expect(all.find((p) => p.id === q.id)!.defaultFor).toBeNull();
    expect((await refusal(call(router.pipelines.remove, { id: created.id }, w.admin)))?.code).toBe("CONFLICT");
    await call(router.pipelines.save, { id: q.id, name: "Quotes", defaultFor: "internal", steps: q.steps }, w.admin);
    await db.insert(configuration).values({ tenantId: w.tenantId, modelId: w.model.id, name: "x", createdBy: "u", pipelineId: created.id, step: "draft" });
    expect((await refusal(call(router.pipelines.remove, { id: created.id }, w.admin)))?.code).toBe("CONFLICT");
    await db.delete(configuration).where(eq(configuration.pipelineId, created.id));
    await call(router.pipelines.remove, { id: created.id }, w.admin);
    expect((await db.select().from(pipeline).where(and(eq(pipeline.tenantId, w.tenantId), eq(pipeline.id, created.id))))).toHaveLength(0);
  });

  test("the portal default must start with a client step; another tenant's pipeline is not found", async () => {
    const w = await world();
    const q = await w.quotes();
    expect((await refusal(call(router.pipelines.save, { id: q.id, name: "Quotes", defaultFor: "portal", steps: q.steps }, w.admin)))?.problems)
      .toContain("other|PIPELINE_PORTAL_CLIENT_FIRST");
    const other = await world();
    expect((await refusal(call(router.pipelines.get, { id: q.id }, other.admin)))?.code).toBe("NOT_FOUND");
  });
});

test("a workspace not paired with SAP yet still saves its seeded pipelines (no SAP = phase 2's sapOptional, not a missing agent)", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const as = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const quotes = (await call(router.pipelines.list, undefined, as)).find((p) => p.defaultFor === "internal")!;
  const saved = await call(router.pipelines.save, { id: quotes.id, name: "Quotes", defaultFor: "internal", steps: quotes.steps }, as);
  expect(saved.steps).toEqual(quotes.steps);
  expect((await call(router.pipelines.get, { id: quotes.id }, as)).sap).toBe(true);
});
