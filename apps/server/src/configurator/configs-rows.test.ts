import { expect, test } from "bun:test";
import { db, configModel, configuration, configurationEvent, portalCompany, sapConnection } from "@confire/db";
import { router } from "../orpc/router.ts";
import { call, makeTenant, makeUser, tenantHeaders, TEST_MODEL, placed } from "../../test/harness.ts";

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
  const [here, there, ordered] = await db.insert(configuration).values(placed([quote("SBODEMO"), quote("OTHER"), quote("SBODEMO", "ORDERED", "ordered")])).returning();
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
  await db.insert(configuration).values(placed([
    row("none", [], null), row("lone", [cand], null), row("open", [cand, cand], null), row("chosen", [cand, cand], [{ candidateIdx: 1, batchQty: 100 }]),
  ]));
  const { rows } = await call(router.configs.rows, { query: NO_QUERY, top: 10 }, staff);
  expect(Object.fromEntries(rows.map((r) => [r.name, r.picked]))).toEqual({ none: "no", lone: "yes", open: "no", chosen: "yes" });
  const picked = await call(router.configs.rows, { query: { ...NO_QUERY, filter: [{ field: "picked", op: "eq", value: "yes" }] }, top: 10 }, staff);
  expect(picked.rows.map((r) => r.name).sort()).toEqual(["chosen", "lone"]);
});

// Views filter on what each row's lifecycle says of its step — Open is the step's outcome, `turn` whose
// move it is — in SQL, per lifecycle (a request's `quoted` is the client's, an internal one's staff's).
test("configs.rows and requests.rows: outcome and turn resolve per lifecycle in SQL", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  await db.insert(portalCompany).values({ tenantId: t.tenantId, cardCode: "C1", cardName: "Kunde", cardType: "cCustomer" });
  const base = { tenantId: t.tenantId, modelId: model!.id, createdBy: admin.userId };
  const req = { ...base, portalCardCode: "C1" };
  await db.insert(configuration).values(placed([
    { ...base, name: "draft" }, { ...base, name: "lost", step: "lost" }, { ...base, name: "quoted", step: "quoted" },
    { ...req, name: "r-submitted", step: "submitted" }, { ...req, name: "r-quoted", step: "quoted" },
  ]));
  const names = async (list: "configs" | "requests", filter: { field: string; op: "eq"; value: string }[]) =>
    (await call(router[list].rows, { query: { ...NO_QUERY, filter }, top: 20 }, staff)).rows.map((r) => r.name).sort();
  expect(await names("configs", [{ field: "outcome", op: "eq", value: "open" }])).toEqual(["draft", "quoted"]);
  expect(await names("configs", [{ field: "outcome", op: "eq", value: "lost" }])).toEqual(["lost"]);
  expect(await names("configs", [{ field: "turn", op: "eq", value: "client" }])).toEqual([]);
  expect(await names("requests", [{ field: "turn", op: "eq", value: "client" }])).toEqual(["r-quoted"]);
  expect(await names("requests", [{ field: "turn", op: "eq", value: "staff" }])).toEqual(["r-submitted"]);
  // The home tiles' filters: the first step, and staff's open custom moves.
  expect(await names("configs", [{ field: "first", op: "eq", value: "yes" }])).toEqual(["draft"]);
  expect(await names("configs", [{ field: "ours", op: "eq", value: "yes" }])).toEqual(["draft"]);
  const { rows, beas } = await call(router.configs.rows, { query: NO_QUERY, top: 20 }, staff);
  expect(beas).toBe(false);
  expect(rows.find((r) => r.name === "lost")!.stepView).toEqual({ key: "lost", state: "Negative", color: 15 });
  expect(rows.find((r) => r.name === "draft")!.inStep).toBe(0);
});

test("requests.rows: `held` says whether someone holds it, for the home's new-requests tile", async () => {
  const t = await makeTenant();
  const admin = await makeUser("admin", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  await db.insert(portalCompany).values({ tenantId: t.tenantId, cardCode: "C1", cardName: "Kunde", cardType: "cCustomer" });
  const base = { tenantId: t.tenantId, modelId: model!.id, createdBy: admin.userId, portalCardCode: "C1", step: "submitted" };
  await db.insert(configuration).values(placed([{ ...base, name: "free" }, { ...base, name: "held", assigneeId: admin.userId }]));
  const names = async (value: string) => (await call(router.requests.rows, {
    query: { ...NO_QUERY, filter: [{ field: "held", op: "eq", value }, { field: "ours", op: "eq", value: "yes" }] }, top: 20,
  }, staff)).rows.map((r) => r.name);
  expect(await names("no")).toEqual(["free"]);
  expect(await names("yes")).toEqual(["held"]);
});
