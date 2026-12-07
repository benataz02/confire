import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, assistantReport, configModel, DEFAULT_PRESETS, quotation, sapCache, sapConnection } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { router } from "../orpc/router.ts";
import { auth } from "../platform/auth.ts";
import { serve } from "../platform/serve.ts";
import { Hono } from "hono";
import { storeResult } from "./store.ts";
import { appendMessages, blankThread, listThreads, ownThread, releaseLease, takeLease, threadFor } from "../assistant/threads.ts";
import type { ReportResult } from "./types.ts";
import { call, makeQuotation, makeTenant, makeUser, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Reports' storage and router (reports spec §4, §6.1, §7): a report and its chat, the chat's own
// `set`, the live run, the home tiles and their company, delete under the chat's lease.

const EDMX = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices><Schema Namespace="SAPB1" xmlns="http://docs.oasis-open.org/odata/ns/edm">
  <EntityType Name="Document"><Key><PropertyRef Name="DocEntry"/></Key>
    <Property Name="DocEntry" Type="Edm.Int32"/><Property Name="DocNum" Type="Edm.Int32"/>
    <Property Name="DocDate" Type="Edm.DateTime"/><Property Name="CardCode" Type="Edm.String"/>
    <Property Name="DocTotal" Type="Edm.Double"/>
  </EntityType>
  <EntityContainer Name="ServiceLayer"><EntitySet Name="Quotations" EntityType="SAPB1.Document"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const DEF = {
  title: "Open quotations", subtitle: "All of them", assumptions: [],
  datasets: { q: { from: [{ source: "b1", entity: "Quotations" }] } },
  widgets: [{ kind: "kpi", title: "Value", value: { dataset: "q", agg: "sum", field: "DocTotal", label: "v", format: "money" } }],
};

describe.skipIf(!process.env.DATABASE_URL)("reports", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent(); agent.metadata.xml = EDMX; });
  afterAll(() => agent.stop());

  async function world() {
    agent.store["Quotations#apply"] = [{ sum_DocTotal: 1234 }];
    const { tenantId, slug } = await makeTenant();
    const u = await makeUser("member", tenantId);
    await connectTenant(tenantId, agent);
    const headers = tenantHeaders(slug, u.cookie);
    const staff = { context: { headers } };
    // A report is its chat's first report_set: a general chat becomes the report's.
    const general = await blankThread(tenantId, u.userId);
    const chat = { context: { headers, assistantThreadId: general.id } };
    await call(router.reports.set, { definition: DEF }, chat);
    const r = { id: (await ownThread(tenantId, u.userId, general.id)).reportId!, threadId: general.id };
    return { tenantId, slug, u, headers, staff, chat, r };
  }
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));
  const message = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);

  // The panel's delete confirm says the report goes too, then goes home (Joule spec §5.4).
  test("deleting a report's chat deletes its report", async () => {
    const w = await world();
    await call(router.assistant.deleteThread, { id: w.r.threadId }, w.staff);
    expect(await code(call(router.reports.get, { id: w.r.id }, w.staff))).toBe("NOT_FOUND");
  });

  test("a general chat's first set makes it a report's; later sets change that report", async () => {
    const w = await world();
    expect(w.r.id).toBeTruthy();
    await call(router.reports.set, { definition: { ...DEF, title: "Again" } }, w.chat);
    expect((await ownThread(w.tenantId, w.u.userId, w.r.threadId)).reportId).toBe(w.r.id);
    expect(await db.select().from(assistantReport).where(eq(assistantReport.userId, w.u.userId))).toHaveLength(1);
    // the report's chat is no longer a blank or a general chat
    expect((await blankThread(w.tenantId, w.u.userId)).id).not.toBe(w.r.threadId);
    expect((await threadFor(w.tenantId, w.u.userId, null)).id).not.toBe(w.r.threadId);
    // a refused definition leaves a general chat general: no empty report behind it
    const other = await blankThread(w.tenantId, w.u.userId);
    const bad = { ...DEF, widgets: [{ kind: "kpi", title: "x", value: { dataset: "q", agg: "sum", field: "DocTotl", label: "v" } }] };
    expect(await code(call(router.reports.set, { definition: bad }, { context: { headers: w.headers, assistantThreadId: other.id } }))).toBe("BAD_REQUEST");
    expect((await ownThread(w.tenantId, w.u.userId, other.id)).reportId).toBeNull();
  });

  test("a configuration's chat builds no report", async () => {
    const w = await world();
    const [m] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning({ id: configModel.id });
    const general = await blankThread(w.tenantId, w.u.userId);
    await call(router.assistant.start, { threadId: general.id, modelId: m!.id, name: "x" }, w.staff);
    expect(await code(call(router.reports.set, { definition: DEF }, { context: { headers: w.headers, assistantThreadId: general.id } }))).toBe("FORBIDDEN");
    expect((await ownThread(w.tenantId, w.u.userId, general.id)).reportId).toBeNull();
  });

  test("set is the chat's only: it stores the definition and its run and answers a summary", async () => {
    const w = await world();
    expect(await code(call(router.reports.set, { definition: DEF }, w.staff))).toBe("FORBIDDEN");
    const out = await call(router.reports.set, { definition: DEF }, w.chat);
    expect(out.widgets).toEqual([{ kpi: "Value", value: 1234, compare: null }]);
    expect(JSON.stringify(out)).not.toContain("\"rows\":[");
    const got = await call(router.reports.get, { id: w.r.id }, w.staff);
    expect(got.title).toBe("Open quotations");
    expect(got.definition?.title).toBe("Open quotations");
    expect((got.lastResult as ReportResult).widgets).toHaveLength(1);
  });

  test("an invalid definition is BAD_REQUEST naming the problem", async () => {
    const w = await world();
    const bad = { ...DEF, widgets: [{ kind: "kpi", title: "x", value: { dataset: "q", agg: "sum", field: "DocTotl", label: "v" } }] };
    const e = await call(router.reports.set, { definition: bad }, w.chat).catch((x: { code: string; message: string }) => x);
    expect((e as { code: string }).code).toBe("BAD_REQUEST");
    expect((e as { message: string }).message).toContain("DocTotl is not a field of dataset q (did you mean DocTotal?)");
  });

  test("run reads live and stores it; another user's report is NOT_FOUND", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    agent.store["Quotations#apply"] = [{ sum_DocTotal: 99 }];
    const live = await call(router.reports.run, { id: w.r.id }, w.staff);
    expect(live.widgets[0]).toMatchObject({ kind: "kpi", value: 99 });
    const colleague = await makeUser("member", w.tenantId);
    expect(await code(call(router.reports.get, { id: w.r.id }, { context: { headers: tenantHeaders(w.slug, colleague.cookie) } }))).toBe("NOT_FOUND");
  });

  test("tiles: saved only, headline from the first KPI, hidden after a company switch", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    expect(await call(router.reports.tiles, {}, w.staff)).toEqual([]);
    await call(router.reports.save, { id: w.r.id, saved: true }, w.staff);
    const [tile] = await call(router.reports.tiles, {}, w.staff);
    expect(tile).toMatchObject({ id: w.r.id, title: "Open quotations", subtitle: "All of them", value: 1234, format: "money" });
    await db.update(sapConnection).set({ companyDb: "OTHER" }).where(eq(sapConnection.tenantId, w.tenantId));
    const [after] = await call(router.reports.tiles, {}, w.staff);
    expect(after!.value).toBeNull();
  });

  test("delete mid-run is THREAD_BUSY; after, the report and its chat are gone", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    const entryOf = () => db.select().from(sapCache)
      .where(and(eq(sapCache.tenantId, w.tenantId), eq(sapCache.kind, "report"), eq(sapCache.key, w.r.id)));
    expect(await entryOf()).toHaveLength(1);
    const lease = await takeLease(w.r.threadId);
    expect(await code(call(router.reports.delete, { id: w.r.id }, w.staff))).toBe("THREAD_BUSY");
    await releaseLease(w.r.threadId, lease);
    await call(router.reports.delete, { id: w.r.id }, w.staff);
    expect(await code(ownThread(w.tenantId, w.u.userId, w.r.threadId))).toBe("NOT_FOUND");
    expect(await db.select().from(assistantReport).where(eq(assistantReport.id, w.r.id))).toEqual([]);
    expect(await entryOf()).toEqual([]);
  });

  test("the chat list names a report's chat by its report", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    await appendMessages(w.r.threadId, [{ role: "user", content: "open quotations" }]);
    const row = (await listThreads(w.tenantId, w.u.userId)).find((t) => t.id === w.r.threadId)!;
    expect(row).toMatchObject({ reportId: w.r.id, reportTitle: "Open quotations", configId: null });
  });

  test("a Confire report reads this workspace's quotations as the board lists them, a client's unsent draft never", async () => {
    const w = await world();
    const q = async (o: Parameters<typeof makeQuotation>[1], docTotal: string) => {
      const { id } = await makeQuotation(w.tenantId, o);
      await db.update(quotation).set({ docTotal }).where(eq(quotation.id, id));
    };
    await q({ b1DocEntry: 1, salesPersonCode: 3 }, "100");
    await q({ b1DocEntry: 2, salesPersonCode: 4 }, "50");
    await q({ fromPortal: true, clientPrivate: true, cardCode: "C1" }, "1000");
    await q({ b1DocEntry: 3, b1Company: "OTHERDB" }, "7"); // posted in another SAP company: its DocEntry means nothing here
    await makeQuotation((await makeTenant()).tenantId, { b1DocEntry: 1 }); // another workspace's
    const def = { ...DEF, datasets: { c: { from: [{ source: "confire", entity: "Quotations" }] } },
      widgets: [{ kind: "kpi", title: "Quoted", value: { dataset: "c", agg: "sum", field: "DocTotal", label: "q" } },
        { kind: "kpi", title: "All", value: { dataset: "c", agg: "count", label: "n" } }] };
    const out = await call(router.reports.set, { definition: def }, w.chat);
    expect(out.widgets).toEqual([{ kpi: "Quoted", value: 150, compare: null }, { kpi: "All", value: 2, compare: null }]);
    // Blocks are no source: the old dataset is refused by name.
    const old = { ...def, datasets: { c: { from: [{ source: "confire", entity: "Configurations" }] } } };
    expect(await message(call(router.reports.set, { definition: old }, w.chat))).toContain("Configurations is not a Confire source");

    // Confire's Quotations mirror SAP's: a user without Read on them sees neither a live run nor a stored one.
    await call(router.reports.save, { id: w.r.id, saved: true }, w.staff);
    expect((await call(router.reports.tiles, undefined, w.staff)).map((x) => x.id)).toContain(w.r.id);
    expect((await call(router.reports.get, { id: w.r.id }, w.staff)).lastResult).not.toBeNull();
    await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });
    expect((await call(router.reports.get, { id: w.r.id }, w.staff)).lastResult).toBeNull();
    expect((await call(router.reports.tiles, undefined, w.staff)).map((x) => x.id)).not.toContain(w.r.id);
    expect(await code(call(router.reports.run, { id: w.r.id }, w.staff))).toBe("FORBIDDEN");
    expect(await message(call(router.reports.set, { definition: def }, w.chat))).toContain("Confire's Quotations are not open to you");
  });

  test("a live run gets two minutes before Bun's idle timeout; other calls the agent's 75 s", async () => {
    const app = serve({ auth, router, title: "t", routes: new Hono(), spaDist: "/nonexistent", port: 0, origin: "http://localhost" });
    const seen: number[] = [];
    const env = { timeout: (_r: Request, s: number) => { seen.push(s); } };
    await app.fetch(new Request("http://localhost/rpc/reports/run", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env as never);
    await app.fetch(new Request("http://localhost/rpc/reports/tiles", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env as never);
    expect(seen).toEqual([120, 75]);
  });

  test("a run of an older definition never overwrites the newer one's result", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    const old = await call(router.reports.get, { id: w.r.id }, w.staff);
    agent.store["Quotations#apply"] = [{ sum_DocTotal: 7 }];
    await call(router.reports.set, { definition: { ...DEF, title: "Only Spain" } }, w.chat);
    await storeResult(w.tenantId, w.r.id, old.lastResult!, old.definition!);
    const now = await call(router.reports.get, { id: w.r.id }, w.staff);
    expect(now.lastResult!.widgets[0]).toMatchObject({ value: 7 });
  });

  test("a report's chat never becomes a configuration's", async () => {
    const w = await world();
    const [m] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "Cable", definition: TEST_MODEL }).returning({ id: configModel.id });
    expect(await code(call(router.assistant.start, { threadId: w.r.threadId, modelId: m!.id, name: "x" }, w.staff))).not.toBe("ok");
    expect((await ownThread(w.tenantId, w.u.userId, w.r.threadId)).configId).toBeNull();
  });

  test("a rename stands when the chat changes the report", async () => {
    const w = await world();
    await call(router.reports.set, { definition: DEF }, w.chat);
    await call(router.reports.rename, { id: w.r.id, title: "My quotes" }, w.staff);
    await call(router.reports.set, { definition: { ...DEF, subtitle: "Spain" } }, w.chat);
    expect((await call(router.reports.get, { id: w.r.id }, w.staff)).title).toBe("My quotes");
  });

  test("a tile carries no good/bad colour: whether down is bad depends on the measure", async () => {
    const w = await world();
    const def = { ...DEF, widgets: [{ kind: "kpi", title: "v", value: { dataset: "q", agg: "sum", field: "DocTotal", label: "v" }, compare: { dataset: "q", agg: "sum", field: "DocTotal", label: "c" } }] };
    await call(router.reports.set, { definition: def }, w.chat);
    await call(router.reports.save, { id: w.r.id, saved: true }, w.staff);
    const [tile] = await call(router.reports.tiles, {}, w.staff);
    expect(tile).not.toHaveProperty("state");
  });
});
