import { expect, test } from "bun:test";
import { db, configModel, configProject, configProjectEvent, sapConnection } from "@confire/db";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, tenantHeaders, TEST_MODEL } from "./harness.ts";

const NO_QUERY = { select: [], filter: [], orderby: [] };

// The list's Document column: the DocNum of the SAP step's document its status names, else of the
// current quotation (the latest `quoted` event that read one), and only in the connected company.
test("configs.rows carries the customer code and the last document of the connected company", async () => {
  const t = await makeTenant();
  await db.insert(sapConnection).values({ tenantId: t.tenantId, agentUrl: "http://x", secret: "s", companyDb: "SBODEMO" });
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const quote = (b1Company: string, name = b1Company, status: "quoted" | "ordered" = "quoted") => ({
    tenantId: t.tenantId, modelId: model!.id, name, createdBy: admin.userId, status,
    customer: { cardCode: "C1", cardName: "Kunde" }, b1DocEntry: 7, b1Company,
  });
  const [here, there, ordered] = await db.insert(configProject)
    .values([quote("SBODEMO"), quote("OTHER"), quote("SBODEMO", "ORDERED", "ordered")]).returning();
  const quoted = (projectId: string, docNum: number | null, at: string) => ({
    tenantId: t.tenantId, projectId, kind: "quoted" as const, actorSide: "internal" as const, at: new Date(at),
    payload: { docEntry: 7, docNum, value: 1, mode: "created" as const, inputs: { entries: {}, batches: [], tables: {} } },
  });
  await db.insert(configProjectEvent).values([
    quoted(here!.id, 1001, "2026-01-01"), quoted(here!.id, null, "2026-01-02"), quoted(there!.id, 2002, "2026-01-01"),
    quoted(ordered!.id, 1003, "2026-01-01"),
    { tenantId: t.tenantId, projectId: ordered!.id, kind: "ordered", actorSide: "internal", at: new Date("2026-01-03"),
      payload: { entity: "Orders", docEntry: 40, docNum: 5004, docDate: "2026-01-03", company: "SBODEMO" } },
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
  await db.insert(configProject).values([
    row("none", [], null), row("lone", [cand], null), row("open", [cand, cand], null), row("chosen", [cand, cand], [{ candidateIdx: 1, batchQty: 100 }]),
  ]);
  const { rows } = await call(router.configs.rows, { query: NO_QUERY, top: 10 }, staff);
  expect(Object.fromEntries(rows.map((r) => [r.name, r.picked]))).toEqual({ none: "no", lone: "yes", open: "no", chosen: "yes" });
  const picked = await call(router.configs.rows, { query: { ...NO_QUERY, filter: [{ field: "picked", op: "eq", value: "yes" }] }, top: 10 }, staff);
  expect(picked.rows.map((r) => r.name).sort()).toEqual(["chosen", "lone"]);
});
