import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configuration, portalCompany, request } from "@confire/db";
import { createRequest, deleteRequest, patchRequest } from "./requests.ts";
import { createDraft, loadModel, writableConfig } from "../configurator/config-project.ts";
import { submit, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { makeConfiguration, makeQuotation, makeRequest, makeTenant, makeUser, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A portal customer's request (spec 2026-12-08-requests-design.md; configure-lines spec §5.2, §5.8): DocumentLines
// with the portal's fields, its configurations' copies kept in step.

const requestRow = async (id: string) => (await db.select().from(request).where(eq(request.id, id)))[0]!;
const configsOf = (id: string) => db.select().from(configuration).where(eq(configuration.requestId, id));
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const testModel = async (tenantId: string, portal = true) =>
  (await db.insert(configModel).values({ tenantId, name: "Cable", definition: TEST_MODEL, portal }).returning({ id: configModel.id }))[0]!.id;
const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
const ITEM = { ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 };
const today = () => new Date().toISOString().slice(0, 10);

/** A customer's new request, named: no request is saved or sent without its reference. */
const NAMED = { header: { NumAtCard: "PO-1" }, lines: [] };
const newRequest = (tenantId: string) => createRequest(tenantId, client, NAMED);
/** The request form's Configure: a draft of the model, over `lines` or one new line. */
const draft = async (tenantId: string, modelId: string, lines?: { ItemCode: string; Quantity: number }[], actor = client) =>
  createDraft(tenantId, actor, await loadModel(tenantId, modelId), lines);

afterAll(() => notificationsSettled());

describe("requests", () => {
  test("a request is the seat's company's, with the customer's sales employee from SAP; SAP down leaves it unset", async () => {
    const { tenantId } = await makeTenant();
    await db.insert(portalCompany).values({ tenantId, cardCode: "C1", cardName: "Acme", cardType: "cCustomer" });
    const agent = startMockAgent({ BusinessPartners: [{ CardCode: "C1", CardName: "Acme SAP", SalesPersonCode: 4 }] });
    await connectTenant(tenantId, agent);
    const { id } = await newRequest(tenantId);
    expect(await requestRow(id)).toMatchObject({ status: "private", cardCode: "C1", cardName: "Acme", salesPersonCode: 4 });
    expect((await requestRow(id)).header.DocDate).toBe(today());
    agent.stop();
    const down = await requestRow((await newRequest(tenantId)).id);
    expect([down.cardCode, down.cardName, down.salesPersonCode]).toEqual(["C1", "Acme", null]);
  });

  test("staff make no request and edit none", async () => {
    const { tenantId } = await makeTenant();
    const staff: Actor = { userId: (await makeUser("member", tenantId)).userId, side: "internal" };
    expect(await codeOf(createRequest(tenantId, staff, NAMED))).toBe("FORBIDDEN");
    const { id } = await makeRequest(tenantId, { cardCode: "C1" });
    expect(await codeOf(patchRequest(tenantId, id, staff, { lines: [ITEM], expectUpdatedAt: (await requestRow(id)).updatedAt }))).toBe("FORBIDDEN");
  });

  test("a hung agent costs New request a few seconds, never the agent's whole timeout", async () => {
    const { tenantId } = await makeTenant();
    await db.insert(portalCompany).values({ tenantId, cardCode: "C1", cardName: "Acme", cardType: "cCustomer" });
    // Answers nothing, ever: a tunnel up with the agent behind it stuck.
    const hung = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
    await connectTenant(tenantId, { url: hung.url.origin, company: { db: "SBODEMO" } } as MockAgent);
    const started = Date.now();
    const r = await requestRow((await newRequest(tenantId)).id);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect([r.cardName, r.salesPersonCode]).toEqual(["Acme", null]);
    hung.stop(true);
  }, 15_000);

  test("a customer writes the portal's line fields only: no price, no customer change", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const at = (await requestRow(id)).updatedAt;
    expect(await codeOf(patchRequest(tenantId, id, client, { header: { CardCode: "C2" }, expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    for (const bad of [{ ...ITEM, UnitPrice: 1 }, { ...ITEM, U_CF_CalcPrice: 1 }, { ...ITEM, Quantity: 0 }, { ...ITEM, ItemCode: "" }, { ...ITEM, TaxCode: "X" }])
      expect(await codeOf(patchRequest(tenantId, id, client, { lines: [bad], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    await patchRequest(tenantId, id, client, { header: { NumAtCard: "PO-8812" }, lines: [{ ...ITEM, Lengh1: 12 }], expectUpdatedAt: at });
    expect(await requestRow(id)).toMatchObject({ header: { CardCode: "C1", NumAtCard: "PO-8812" }, lines: [{ ...ITEM, Lengh1: 12 }] });
  });

  test("a request is stored by its first Save, named, with its lines; a save without a reference is refused", async () => {
    const { tenantId } = await makeTenant();
    expect(await codeOf(createRequest(tenantId, client, { header: { NumAtCard: " " }, lines: [ITEM] }))).toBe("BAD_REQUEST");
    // No configuration is a new request's yet: Configure comes after its first Save.
    const tagged = { ...ITEM, U_CF_Config: crypto.randomUUID() };
    expect(await codeOf(createRequest(tenantId, client, { header: { NumAtCard: "PO-1" }, lines: [tagged] }))).toBe("BAD_REQUEST");
    const { id } = await createRequest(tenantId, client, { header: { NumAtCard: "PO-1", Comments: "Urgent" }, lines: [ITEM] });
    expect(await requestRow(id)).toMatchObject({ status: "private", header: { CardCode: "C1", NumAtCard: "PO-1", Comments: "Urgent" }, lines: [ITEM] });
    const at = (await requestRow(id)).updatedAt;
    expect(await codeOf(patchRequest(tenantId, id, client, { header: { NumAtCard: " " }, expectUpdatedAt: at }))).toBe("BAD_REQUEST");
  });

  test("a stale patch is a conflict", async () => {
    const { tenantId } = await makeTenant();
    const { id } = await newRequest(tenantId);
    const at = (await requestRow(id)).updatedAt;
    await patchRequest(tenantId, id, client, { header: { Comments: "one" }, expectUpdatedAt: at });
    expect(await codeOf(patchRequest(tenantId, id, client, { header: { Comments: "two" }, expectUpdatedAt: at }))).toBe("CONFLICT");
    expect((await requestRow(id)).header.Comments).toBe("one");
  });

  test("Configure makes a draft, the request's Save links it; its quantity edited empties the calculation", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await newRequest(tenantId);
    const d = await draft(tenantId, modelId);
    expect(d.line).toEqual({ ItemCode: "CFG", Quantity: 1 });
    const line = { ...d.line, U_CF_Config: d.configId };
    const { updatedAt } = await patchRequest(tenantId, id, client, { lines: [line], expectUpdatedAt: (await requestRow(id)).updatedAt });
    const [c] = await configsOf(id);
    expect([c!.id, c!.cardCode, c!.tables.lines]).toEqual([d.configId, null, [{ ItemCode: "CFG", Quantity: 1 }]]);
    await db.update(configuration).set({ candidates: [{ assignment: {}, perBatch: [] }], calculatedAt: new Date() }).where(eq(configuration.id, c!.id));

    const u = await patchRequest(tenantId, id, client, { lines: [{ ...line, Quantity: 3 }, ITEM], expectUpdatedAt: updatedAt });
    const [after] = await configsOf(id);
    expect(after!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 3 }]);
    expect([after!.candidates, after!.calculatedAt]).toEqual([[], null]);

    // the line gone, its configuration goes with it
    await patchRequest(tenantId, id, client, { lines: [ITEM], expectUpdatedAt: u.updatedAt });
    expect(await configsOf(id)).toEqual([]);
  });

  test("a new request's first Save links the drafts its lines name", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    // Lines of the model's item configured together: two lines price by multipliers, seeded from the model's defaults.
    const lines = [{ ItemCode: "CFG", Quantity: 2 }, { ItemCode: "cfg", Quantity: 1 }];
    expect(await codeOf(draft(tenantId, modelId, [lines[0]!, ITEM]))).toBe("BAD_REQUEST");
    const d = await draft(tenantId, modelId, lines);
    const { id } = await createRequest(tenantId, client, {
      header: { NumAtCard: "PO-1" }, lines: [{ ...lines[0]!, U_CF_Config: d.configId }, ITEM, { ...lines[1]!, U_CF_Config: d.configId }],
    });
    const [c] = await configsOf(id);
    expect([c!.id, c!.batches, c!.tables.lines]).toEqual([d.configId, [100, 500], lines]);
  });

  test("a customer names only its own drafts and its request's configurations, each on its item", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await newRequest(tenantId);
    const other = await makeQuotation(tenantId, { b1DocEntry: 7 });
    const { configId: foreign } = await makeConfiguration(tenantId, modelId, { quotationId: other.id });
    const { configId: staffs } = await makeConfiguration(tenantId, modelId);
    const colleague = await draft(tenantId, modelId, undefined, { ...client, userId: "c2" });
    const stranger = await draft(tenantId, modelId, undefined, { userId: "c3", side: "external", cardCode: "C2" });
    const at = (await requestRow(id)).updatedAt;
    for (const c of [foreign, staffs, colleague.configId, stranger.configId])
      expect(await codeOf(patchRequest(tenantId, id, client, { lines: [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: c }], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    const d = await draft(tenantId, modelId);
    expect(await codeOf(patchRequest(tenantId, id, client, { lines: [{ ...ITEM, U_CF_Config: d.configId }], expectUpdatedAt: at }))).toBe("BAD_REQUEST");
    // A draft is its seat's alone: staff and a colleague never write it.
    const staff: Actor = { userId: (await makeUser("member", tenantId)).userId, side: "internal" };
    expect(await codeOf(writableConfig(tenantId, d.configId, staff))).toBe("NOT_FOUND");
    expect(await codeOf(writableConfig(tenantId, d.configId, { ...client, userId: "c2" }))).toBe("NOT_FOUND");
    expect(await codeOf(writableConfig(tenantId, d.configId, client))).toBe("OK");
  });

  test("whose turn it is: the customer nothing once submitted, and no delete", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const { id } = await newRequest(tenantId);
    await submit(tenantId, id, client, { expectUpdatedAt: (await requestRow(id)).updatedAt });
    const d = await draft(tenantId, modelId);
    const lines = [{ ...d.line, U_CF_Config: d.configId }];
    expect(await codeOf(patchRequest(tenantId, id, client, { lines, expectUpdatedAt: (await requestRow(id)).updatedAt }))).toBe("CONFLICT");
    expect(await codeOf(deleteRequest(tenantId, id, client))).toBe("CONFLICT");
  });

  test("a private request goes with its configurations", async () => {
    const { tenantId } = await makeTenant();
    const modelId = await testModel(tenantId);
    const d = await draft(tenantId, modelId);
    const { id } = await createRequest(tenantId, client, { header: { NumAtCard: "PO-1" }, lines: [{ ...d.line, U_CF_Config: d.configId }] });
    await deleteRequest(tenantId, id, client);
    expect(await db.select().from(configuration).where(eq(configuration.id, d.configId))).toEqual([]);
  });
});
