import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configMasterdata, configModel, quotation, sapCache, sapConnection } from "@confire/db";
import { fill, put } from "./sap-cache.ts";
import { adoptCompany, tenantConnector, viaB1 } from "./b1.ts";
import { router } from "../orpc/router.ts";
import { call, makeTenant, makeUser, seedCache, tenantHeaders, TEST_ITEMS, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A company switch made on the SAP server (spec 2026-10-21 §6.2): the agent refuses a call built for
// another company before it touches SAP, Confire adopts the agent's company once and drops the old
// one's caches, and a quotation stays tied to the company it was posted in.

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(() => agent.stop());

/** The Quotations schema a write checks, cached per company: the mock agent's metadata has none. */
const SCHEMA = {
  name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
  fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }],
};

const conn = async (tenantId: string) =>
  (await db.select().from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1))[0]!;

describe("following a company switch", () => {
  test("a 409 adopts the agent's company once and clears the old company's caches", async () => {
    agent.company.db = "SBODEMO";
    const t = await makeTenant();
    await connectTenant(t.tenantId, agent);
    await seedCache(t.tenantId, "currency", "", "EUR");
    await put(t.tenantId, "schema", [{ key: "Items", data: { name: "Items", keys: [], fields: [], navigations: [] } }], { company: "SBODEMO" });
    const [md] = await db.insert(configMasterdata).values({
      tenantId: t.tenantId, name: "items", kind: "query",
      query: { target: "b1", query: { entitySet: "Items" }, columns: ["ItemCode"] },
    }).returning();
    await fill(t.tenantId, "masterdata", md!.id, "SBODEMO", (async function* () { yield [{ ItemCode: "A" }]; })());
    await put(t.tenantId, "entity_list", [{ key: "", data: [] }], { company: "SBODEMO" });

    agent.company.db = "OTHER";
    const { b1 } = await tenantConnector(t.tenantId);
    // Three calls in flight when the switch lands: every one is refused, none reached the store.
    const before = agent.calls.length;
    const results = await Promise.allSettled([1, 2, 3].map(() => viaB1(() => b1.readEntitySet("Items"))));
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect((results[0] as PromiseRejectedResult).reason).toMatchObject({ code: "CONFLICT", message: "SAP company changed to OTHER — try again." });
    expect(agent.calls.length).toBe(before);

    expect(await conn(t.tenantId)).toMatchObject({ companyDb: "OTHER" });
    expect(await db.select().from(sapCache).where(eq(sapCache.tenantId, t.tenantId))).toEqual([]);

    // The next call is built for the new company and goes through.
    await (await tenantConnector(t.tenantId)).b1.readEntitySet("Items");
    // Adopting is once, however many callers race for it.
    expect((await Promise.all([1, 2, 3].map(() => adoptCompany(t.tenantId, "THIRD")))).filter(Boolean)).toHaveLength(1);
  });

  test("a quotation stays in its company: elsewhere it is refused; back home it patches", async () => {
    agent.company.db = "SBODEMO";
    const t = await makeTenant();
    await connectTenant(t.tenantId, agent);
    // A known currency, so drafting makes no SAP call of its own.
    await seedCache(t.tenantId, "currency", "", "EUR");
    const admin = await makeUser("admin", t.tenantId);
    const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL }).returning();
    const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
    const switchTo = async (company: string) => {
      agent.company.db = company;
      expect(await call(router.sap.agentStatus, undefined, staff)).toMatchObject({ connected: true, companyDb: company });
      // A switch drops the old company's caches.
      await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
    };
    await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);
    const commandId = async () => (await call(router.quotations.get, { id }, staff)).commandId!;
    const reopen = () => call(router.quotations.move, { id, to: "draft" }, staff);
    const row = async () => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;

    const { id, configId } = await call(router.quotations.create, { cardCode: "C1", block: { modelId: model!.id, name: "Kabel" } }, staff);
    await call(router.configs.calculate, { id: configId!, set: { material: "steel" }, tables: TEST_ITEMS }, staff);
    const first = await call(router.quotations.post, { id, commandId: await commandId() }, staff);
    expect(await row()).toMatchObject({ b1DocEntry: first.docEntry, b1Company: "SBODEMO", step: "quoted" });
    await reopen();

    // Elsewhere: its DocEntry names another document there, so the form, an update and the SAP chain refuse it.
    const home = await commandId();
    await switchTo("OTHER");
    expect(await code(call(router.quotations.get, { id }, staff))).toBe("CONFLICT");
    expect(await code(call(router.quotations.update, { id, commandId: home }, staff))).toBe("CONFLICT");
    expect((await call(router.quotations.timeline.documents, { id }, staff)).quotations).toEqual([]);

    // Home again: the same quotation is patched in place.
    await switchTo("SBODEMO");
    expect(await call(router.quotations.update, { id, commandId: await commandId() }, staff)).toMatchObject({ mode: "updated", docEntry: first.docEntry });
    await reopen();

    // A switch while an update is on its way: refused before any PATCH, the quotation still home's.
    const stale = await commandId();
    agent.company.db = "OTHER";
    const updates = agent.calls.filter((c) => c.route === "/update").length;
    expect(await code(call(router.quotations.update, { id, commandId: stale }, staff))).toBe("CONFLICT");
    expect(agent.calls.filter((c) => c.route === "/update").length).toBe(updates);
    expect(await row()).toMatchObject({ b1DocEntry: first.docEntry, b1Company: "SBODEMO", step: "draft" });
  });
});
