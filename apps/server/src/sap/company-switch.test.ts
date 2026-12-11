import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configMasterdata, configModel, sapCache, sapConnection } from "@confire/db";
import { fill, put } from "./sap-cache.ts";
import { adoptCompany, tenantConnector, viaB1 } from "./b1.ts";
import { router } from "../orpc/router.ts";
import { call, makeRequest, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// A company switch made on the SAP server (spec 2026-10-21 §6.2): the agent refuses a call built for
// another company before it touches SAP, Confire adopts the agent's company once and drops the old
// one's caches, and a request's SAP quotation stays tied to the company it was posted in.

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

  test("a posted request's quotation stays in its company: elsewhere no DocEntry and no SAP documents; back home both", async () => {
    agent.company.db = "SBODEMO";
    const t = await makeTenant();
    await connectTenant(t.tenantId, agent);
    const admin = await makeUser("admin", t.tenantId);
    const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
    const switchTo = async (company: string) => {
      agent.company.db = company;
      expect(await call(router.sap.agentStatus, undefined, staff)).toMatchObject({ connected: true, companyDb: company });
    };
    (agent.store.Quotations ??= []).push({ DocEntry: 77, DocNum: 1077, DocDate: "2026-11-01", CardCode: "C1", DocumentStatus: "bost_Open", DocumentLines: [{ LineNum: 0 }] });
    const { id } = await makeRequest(t.tenantId, { cardCode: "C1", status: "quoted", b1DocEntry: 77 });
    expect(await call(router.requests.get, { id }, staff)).toMatchObject({ status: "quoted", docEntry: 77 });

    // Elsewhere: its DocEntry names another document there, so the page names none and reads no SAP chain.
    await switchTo("OTHER");
    expect(await call(router.requests.get, { id }, staff)).toMatchObject({ status: "quoted", docEntry: null });
    expect((await call(router.requests.documents, { id }, staff)).quotations).toEqual([]);

    // Home again: the same quotation reads.
    await switchTo("SBODEMO");
    expect((await call(router.requests.get, { id }, staff)).docEntry).toBe(77);
    expect((await call(router.requests.documents, { id }, staff)).quotations.map((q) => q.quotation.docEntry)).toEqual([77]);
  });
});
