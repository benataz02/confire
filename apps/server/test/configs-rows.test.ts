import { expect, test } from "bun:test";
import { db, configModel, configuration, configurationEvent, pipeline, portalCompany, sapConnection } from "@confire/db";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, tenantHeaders, TEST_MODEL, onPipeline } from "./harness.ts";

const NO_QUERY = { select: [], filter: [], orderby: [] };

// The list's Document column: the DocNum of the latest fixed step's SAP document, else of the current
// quotation (the latest move into `quoted` that read one), and only in the connected company.
test("configs.rows carries the customer code and the last document of the connected company", async () => {
  const t = await makeTenant();
  await db.insert(sapConnection).values({ tenantId: t.tenantId, agentUrl: "http://x", secret: "s", companyDb: "SBODEMO" });
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const quote = (b1Company: string, name = b1Company, step: "quoted" | "ordered" = "quoted") => ({
    tenantId: t.tenantId, modelId: model!.id, name, createdBy: admin.userId, step,
    customer: { cardCode: "C1", cardName: "Kunde" }, b1DocEntry: 7, b1Company,
  });
  const [here, there, ordered] = await db.insert(configuration).values(await onPipeline([quote("SBODEMO"), quote("OTHER"), quote("SBODEMO", "ORDERED", "ordered")])).returning();
  const quoted = (configId: string, docNum: number | null, at: string) => ({
    tenantId: t.tenantId, configurationId: configId, kind: "moved" as const, actorSide: "internal" as const, at: new Date(at),
    payload: { to: "quoted", from: "draft", by: "staff" as const, docEntry: 7, docNum, value: 1, mode: "created" as const, inputs: { entries: {}, batches: [], tables: {} } },
  });
  await db.insert(configurationEvent).values([
    quoted(here!.id, 1001, "2026-01-01"), quoted(here!.id, null, "2026-01-02"), quoted(there!.id, 2002, "2026-01-01"),
    quoted(ordered!.id, 1003, "2026-01-01"),
    { tenantId: t.tenantId, configurationId: ordered!.id, kind: "moved", actorSide: "internal", at: new Date("2026-01-03"),
      payload: { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 40, docNum: 5004, docDate: "2026-01-03", company: "SBODEMO" } },
  ]);

  const { rows } = await call(router.configs.rows, { query: NO_QUERY, top: 10 }, staff);
  const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
  expect(byName.SBODEMO).toMatchObject({ cardCode: "C1", docEntity: "Quotations", docEntry: 7, docNum: 1001 });
  expect(byName.OTHER).toMatchObject({ cardCode: "C1", docEntity: null, docEntry: null, docNum: null });
  expect(byName.ORDERED).toMatchObject({ docEntity: "Orders", docEntry: 40, docNum: 5004 });

  const filtered = await call(router.configs.rows, { query: { ...NO_QUERY, filter: [{ field: "docNum", op: "eq", value: 1001 }] }, top: 10 }, staff);
  expect(filtered.rows.map((r) => r.name)).toEqual(["SBODEMO"]);
});

// The list's Picked column: candidates picked, or a lone candidate (nothing to pick); filterable.
test("configs.rows says whether a configuration's candidates are picked", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const cand = { assignment: {}, perBatch: [{ batchQty: 100, outputs: {} as never }] };
  const row = (name: string, candidates: (typeof cand)[], selection: { candidateIdx: number; batchQty: number }[] | null) =>
    ({ tenantId: t.tenantId, modelId: model!.id, name, createdBy: admin.userId, candidates, selection });
  await db.insert(configuration).values(await onPipeline([
    row("none", [], null), row("lone", [cand], null), row("open", [cand, cand], null), row("chosen", [cand, cand], [{ candidateIdx: 1, batchQty: 100 }]),
  ]));
  const { rows } = await call(router.configs.rows, { query: NO_QUERY, top: 10 }, staff);
  expect(Object.fromEntries(rows.map((r) => [r.name, r.picked]))).toEqual({ none: "no", lone: "yes", open: "no", chosen: "yes" });
  const picked = await call(router.configs.rows, { query: { ...NO_QUERY, filter: [{ field: "picked", op: "eq", value: "yes" }] }, top: 10 }, staff);
  expect(picked.rows.map((r) => r.name).sort()).toEqual(["chosen", "lone"]);
});

// Step keys differ per pipeline, so views filter on what each row's pipeline says of its step: Open is
// the step's outcome, Stalled its stallDays — across two pipelines, in SQL.
test("configs.rows: outcome, turn and stalled resolve from each row's own pipeline", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  // A second pipeline whose "Negotiation" is open and stalls after 2 days, and whose "Won" is won.
  const [deals] = await db.insert(pipeline).values({ tenantId: t.tenantId, kind: "config", name: "Big deals", steps: [
    { key: "s_nego01", label: "Negotiation", turn: "staff", stallDays: 2 }, { key: "quoted", fixed: "quoted" },
    { key: "s_won001", label: "Won", turn: "staff", outcome: "won" },
  ] }).returning();
  const old = new Date(Date.now() - 5 * 86_400_000);
  const base = { tenantId: t.tenantId, modelId: model!.id, createdBy: admin.userId };
  await db.insert(configuration).values([
    ...(await onPipeline([{ ...base, name: "draft" }, { ...base, name: "lost", step: "lost" }])),
    { ...base, name: "nego-old", pipelineId: deals!.id, step: "s_nego01", stepAt: old },
    { ...base, name: "nego-new", pipelineId: deals!.id, step: "s_nego01" },
    { ...base, name: "won", pipelineId: deals!.id, step: "s_won001", stepAt: old },
  ]);
  const names = async (filter: { field: string; op: "eq"; value: string }[]) =>
    (await call(router.configs.rows, { query: { ...NO_QUERY, filter }, top: 20 }, staff)).rows.map((r) => r.name).sort();
  expect(await names([{ field: "outcome", op: "eq", value: "open" }])).toEqual(["draft", "nego-new", "nego-old"]);
  expect(await names([{ field: "stalled", op: "eq", value: "yes" }])).toEqual(["nego-old"]);
  expect(await names([{ field: "outcome", op: "eq", value: "won" }])).toEqual(["won"]);
  expect(await names([{ field: "turn", op: "eq", value: "client" }])).toEqual([]);
  // The home tiles' filters: each pipeline's own first step, and staff's open custom moves.
  expect(await names([{ field: "first", op: "eq", value: "yes" }])).toEqual(["draft", "nego-new", "nego-old"]);
  expect(await names([{ field: "ours", op: "eq", value: "yes" }])).toEqual(["draft", "nego-new", "nego-old"]);
  const { rows } = await call(router.configs.rows, { query: NO_QUERY, top: 20 }, staff);
  const old5 = rows.find((r) => r.name === "nego-old")!;
  expect(old5.stepView).toEqual({ key: "s_nego01", label: "Negotiation", state: "None", color: 10, stalled: true });
  expect(old5.inStep).toBe(5);
  expect(rows.find((r) => r.name === "lost")!.stepView.state).toBe("Negative");
});

test("requests.rows: `held` says whether someone holds it, for the home's new-requests tile", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  await db.insert(portalCompany).values({ tenantId: t.tenantId, cardCode: "C1", cardName: "Kunde", cardType: "cCustomer" });
  const base = { tenantId: t.tenantId, modelId: model!.id, createdBy: admin.userId, portalCardCode: "C1", step: "submitted" };
  await db.insert(configuration).values(await onPipeline([{ ...base, name: "free" }, { ...base, name: "held", assigneeId: admin.userId }]));
  const names = async (value: string) => (await call(router.requests.rows, {
    query: { ...NO_QUERY, filter: [{ field: "held", op: "eq", value }, { field: "ours", op: "eq", value: "yes" }] }, top: 20,
  }, staff)).rows.map((r) => r.name);
  expect(await names("no")).toEqual(["free"]);
  expect(await names("yes")).toEqual(["held"]);
});
