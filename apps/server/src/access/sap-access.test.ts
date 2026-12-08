import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, DEFAULT_PRESETS, member, OWNER_ACCESS, sapAccessUser, sapConnection, type SapLevel } from "@confire/db";
import { userProcedure, requireSap } from "../orpc/base.ts";
import { router } from "../orpc/router.ts";
import { blankThread, ownThread } from "../assistant/threads.ts";
import { accessOf, assertSap, clearExceptions, exceptionsOf, isCustomerHelp, presetsOf, storeExceptions, storePreset } from "./sap-access.ts";
import { call, makeTenant, makeUser, seedCache, tenantHeaders } from "../../test/harness.ts";
import { ENTITY_GROUPS } from "@confire/b1";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";
import { sapRead } from "../assistant/tools.ts";
import { DEFAULT_PAGE } from "../sap/b1.ts";

async function staff(role: "member" | "admin" | "owner") {
  const { tenantId, slug } = await makeTenant();
  const u = await makeUser(role, tenantId);
  const [m] = await db.select().from(member).where(and(eq(member.organizationId, tenantId), eq(member.userId, u.userId)));
  return { tenantId, slug, cookie: u.cookie, memberId: m!.id };
}

describe("sap-access store", () => {
  test("no rows: the default preset; owner: everything, no query", async () => {
    const { tenantId, memberId } = await staff("member");
    expect(await accessOf(tenantId, memberId, "member")).toEqual({ fallback: DEFAULT_PRESETS.member.fallback, levels: DEFAULT_PRESETS.member.levels });
    expect(await accessOf(tenantId, memberId, "admin")).toEqual(DEFAULT_PRESETS.admin);
    expect(await accessOf("x", "no-such-member", "owner")).toEqual(OWNER_ACCESS);
    expect(await presetsOf(tenantId)).toEqual(DEFAULT_PRESETS);
  });

  test("an exception beats the role's preset", async () => {
    const { tenantId, memberId } = await staff("member");
    await storePreset(tenantId, "member", { fallback: "read", levels: { Orders: "none" } });
    expect((await accessOf(tenantId, memberId, "member")).levels.Orders).toBe("none");
    expect((await presetsOf(tenantId)).member.levels).toEqual({ Orders: "none" });
    await storeExceptions(tenantId, memberId, { Orders: "read" });
    expect((await accessOf(tenantId, memberId, "member")).levels.Orders).toBe("read");
    expect((await exceptionsOf(tenantId)).get(memberId)).toEqual({ Orders: "read" });
    // an upsert, not a second row
    await storePreset(tenantId, "member", { fallback: "none", levels: {} });
    expect((await presetsOf(tenantId)).member).toEqual({ fallback: "none", levels: {} });
  });

  test("{} deletes the row; clearExceptions deletes many; the member's deletion cascades", async () => {
    const { tenantId, memberId } = await staff("member");
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await storeExceptions(tenantId, memberId, {});
    expect((await exceptionsOf(tenantId)).size).toBe(0);
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await clearExceptions(tenantId, [memberId]);
    expect((await exceptionsOf(tenantId)).size).toBe(0);
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await db.delete(member).where(eq(member.id, memberId));
    expect(await db.select().from(sapAccessUser).where(eq(sapAccessUser.memberId, memberId))).toHaveLength(0);
  });
});

describe("assertSap", () => {
  const access = (a: Record<string, "none" | "read" | "write">) => ({ sapAccess: async () => ({ fallback: "read" as const, levels: a }) });

  test("names every refused set at once; passes when all are allowed", async () => {
    const c = access({ Users: "none", Orders: "read", Items: "write" });
    await assertSap(c, "read", "Orders", "Items");
    await assertSap(c, "write", "Items");
    const refused = await assertSap(c, "write", "Orders", "Users", "Items", "Activities").catch((e) => e);
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toContain("Orders, Users, Activities");
    expect(refused.message).not.toContain("Items");
  });

  test("asks for the access once", async () => {
    let n = 0;
    await assertSap({ sapAccess: async () => (n++, { fallback: "write" as const, levels: {} }) }, "read", "A", "B");
    expect(n).toBe(1);
  });
});

// The v2 typed-input middleware: this compiling is the check that `adaptInput` takes the entity off the input.
const probe = userProcedure
  .input(z.object({ entity: z.string() }))
  .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
  .handler(() => "ok");

describe("requireSap on a procedure", () => {
  test("a member with Users none is refused, a Quotations read passes; owner passes everything", async () => {
    const m = await staff("member");
    const h = tenantHeaders(m.slug, m.cookie);
    expect(await call(probe, { entity: "Quotations" }, { context: { headers: h } })).toBe("ok");
    const e = await call(probe, { entity: "Users" }, { context: { headers: h } }).catch((x) => x);
    expect(e.code).toBe("FORBIDDEN");
    const o = await staff("owner");
    expect(await call(probe, { entity: "Users" }, { context: { headers: tenantHeaders(o.slug, o.cookie) } })).toBe("ok");
  });
});

describe("hardening", () => {
  test("accessOf fails closed: no member row is FORBIDDEN, never the default preset", async () => {
    const { tenantId } = await staff("member");
    const e = await accessOf(tenantId, "no-such-member", "member").catch((x) => x);
    expect(e.code).toBe("FORBIDDEN");
  });

  test("requireSap on the MCP path: the token's user, no cookie", async () => {
    const m = await staff("member");
    const [row] = await db.select({ userId: member.userId }).from(member).where(eq(member.id, m.memberId));
    const mcp = { context: { headers: tenantHeaders(m.slug), mcpUserId: row!.userId } };
    expect(await call(probe, { entity: "Quotations" }, mcp)).toBe("ok");
    expect((await call(probe, { entity: "Users" }, mcp).catch((x) => x)).code).toBe("FORBIDDEN");
  });
});

// The customer value help's own queries, as packages/ui/src/cfl sends them for `cfl.customers()`.
// The dialog (CflDialog.tsx): select = the default layout's visible columns (sorted) ∪ the key ∪ the
// declared columns; filter = fixedFilters ∪ the bar's; a search names the config's searchFields.
const HELP_DIALOG = {
  select: ["CardCode", "CardName", "City"],
  filter: [{ field: "CardType", op: "eq" as const, value: "cCustomer" }],
  orderby: [],
};
// The probe and label lookup (existence.ts probeRequest) and the type-ahead (CflField.tsx).
const HELP_PROBE = { ...HELP_DIALOG, filter: [...HELP_DIALOG.filter, { field: "CardCode", op: "eq" as const, value: "C1" }] };
const HELP_TYPEAHEAD = { ...HELP_DIALOG, search: "AC", searchFields: ["CardCode", "CardName"], searchMode: "startswith" as const };

describe("isCustomerHelp", () => {
  test("the help's dialog, probe and type-ahead pass; anything wider does not", () => {
    for (const q of [HELP_DIALOG, HELP_PROBE, HELP_TYPEAHEAD, { ...HELP_DIALOG, search: "AC", searchFields: ["CardName"] }])
      expect(isCustomerHelp("BusinessPartners", q)).toBe(true);
    const no = [
      { ...HELP_DIALOG, select: ["CardCode", "Balance"] },
      { ...HELP_DIALOG, select: [] }, // [] is every field
      { ...HELP_DIALOG, filter: [] },
      { ...HELP_DIALOG, filter: [{ field: "CardType", op: "eq" as const, value: "cSupplier" }] },
      { ...HELP_DIALOG, filter: [...HELP_DIALOG.filter, { field: "Balance", op: "gt" as const, value: 1000 }] },
      { ...HELP_DIALOG, orderby: [{ field: "Balance", dir: "desc" as const }] },
      { ...HELP_DIALOG, search: "x" }, // no searchFields = every string field
      { ...HELP_DIALOG, search: "x", searchFields: ["EmailAddress"] },
    ];
    for (const q of no) expect(isCustomerHelp("BusinessPartners", q)).toBe(false);
    expect(isCustomerHelp("Orders", HELP_DIALOG)).toBe(false);
  });
});

// A Service Layer with the sets these calls read.
const EDMX = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices><Schema Namespace="SAPB1" xmlns="http://docs.oasis-open.org/odata/ns/edm">
  <EntityType Name="Document"><Key><PropertyRef Name="DocEntry"/></Key>
    <Property Name="DocEntry" Type="Edm.Int32"/><Property Name="DocNum" Type="Edm.Int32"/>
    <Property Name="CardCode" Type="Edm.String"/><Property Name="Comments" Type="Edm.String"/>
    <Property Name="DocTotal" Type="Edm.Double"/>
  </EntityType>
  <EntityType Name="BusinessPartner"><Key><PropertyRef Name="CardCode"/></Key>
    <Property Name="CardCode" Type="Edm.String"/><Property Name="CardName" Type="Edm.String"/>
    <Property Name="City" Type="Edm.String"/><Property Name="CardType" Type="Edm.String"/>
    <Property Name="Balance" Type="Edm.Double"/>
  </EntityType>
  <EntityContainer Name="ServiceLayer">
    <EntitySet Name="Orders" EntityType="SAPB1.Document"/>
    <EntitySet Name="Quotations" EntityType="SAPB1.Document"/>
    <EntitySet Name="BusinessPartners" EntityType="SAPB1.BusinessPartner"/>
    <EntitySet Name="Activities" EntityType="SAPB1.Document"/>
  </EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const ORDERS_REPORT = {
  title: "Orders", subtitle: "", assumptions: [],
  datasets: { o: { from: [{ source: "b1", entity: "Orders" }] } },
  widgets: [{ kind: "kpi", title: "Value", value: { dataset: "o", agg: "sum", field: "DocTotal", label: "v" } }],
};

describe.skipIf(!process.env.DATABASE_URL)("reads follow the user's access", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent(); agent.metadata.xml = EDMX; });
  afterAll(() => agent.stop());

  /** A connected workspace whose member preset is `levels` (owner: the same rows, never applied),
   *  and one saved report over Orders made before the preset was stored. */
  async function world(role: "member" | "owner", levels: Record<string, SapLevel>) {
    agent.store.Orders = [{ DocEntry: 5, DocNum: 905, CardCode: "C1", DocTotal: 10, "@odata.etag": 'W/"1"' }];
    agent.store.Quotations = [{ DocEntry: 1, DocNum: 801, CardCode: "C1", DocTotal: 7 }];
    agent.store.BusinessPartners = [{ CardCode: "C1", CardName: "ACME", City: "Bilbao", CardType: "cCustomer", Balance: 99 }];
    agent.store["Orders#apply"] = [{ sum_DocTotal: 10 }];
    const { tenantId, slug } = await makeTenant();
    const u = await makeUser(role, tenantId);
    await connectTenant(tenantId, agent);
    const headers = tenantHeaders(slug, u.cookie);
    const thread = await blankThread(tenantId, u.userId);
    await call(router.reports.set, { definition: ORDERS_REPORT }, { context: { headers, assistantThreadId: thread.id } });
    const reportId = (await ownThread(tenantId, u.userId, thread.id)).reportId!;
    await call(router.reports.save, { id: reportId, saved: true }, { context: { headers } });
    await storePreset(tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, ...levels } });
    return { tenantId, slug, reportId, staff: { context: { headers } } };
  }
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));

  async function readsOrders(w: Awaited<ReturnType<typeof world>>) {
    const q = { select: [], filter: [], orderby: [] };
    return [
      await code(call(router.entities.rows, { entity: "Orders", query: q }, w.staff)),
      await code(call(router.entities.one, { entity: "Orders", key: 5 }, w.staff)),
      await code(call(router.entities.neighbor, { entity: "Orders", dir: "first" }, w.staff)),
      await code(call(router.entities.metadata, { entity: "Orders" }, w.staff)),
      await code(call(router.b1.read, { entity: "Orders", query: {} }, w.staff)),
      await code(call(router.b1.schema, { entity: "Orders" }, w.staff)),
      await code(call(router.reports.run, { id: w.reportId }, w.staff)),
    ];
  }

  test("Orders none: every read refused, find and copyTo leave it out, its tile and count are gone", async () => {
    const w = await world("member", { Orders: "none" });
    expect(await readsOrders(w)).toEqual(Array(7).fill("FORBIDDEN"));
    const found = await call(router.b1.find, { category: "sales" }, w.staff);
    expect(found.entities.map((e) => e.name)).not.toContain("Orders");
    expect(found.entities.find((e) => e.name === "Quotations")?.copyTo).not.toContain("Orders");
    expect(await call(router.reports.tiles, {}, w.staff)).toEqual([]);
    expect((await call(router.reports.get, { id: w.reportId }, w.staff)).lastResult).toBeNull();
    const counts = await call(router.home.openCounts, {}, w.staff);
    expect(counts).not.toHaveProperty("Orders");
    expect(counts).toHaveProperty("Quotations");
  });

  test("the owner, same rows: every read passes, the tile and the count are there", async () => {
    const w = await world("owner", { Orders: "none" });
    expect(await readsOrders(w)).toEqual(Array(7).fill("ok"));
    const found = await call(router.b1.find, { category: "sales" }, w.staff);
    expect(found.entities.find((e) => e.name === "Orders")).toMatchObject({ writable: true });
    expect(found.entities.find((e) => e.name === "Quotations")?.copyTo).toContain("Orders");
    expect(await call(router.reports.tiles, {}, w.staff)).toHaveLength(1);
    expect((await call(router.reports.get, { id: w.reportId }, w.staff)).lastResult).not.toBeNull();
    expect(await call(router.home.openCounts, {}, w.staff)).toHaveProperty("Orders");
  });

  test("Orders read: readable but not writable; Quotations' flows and find's copyTo drop it", async () => {
    const w = await world("member", { Orders: "read" });
    const meta = await call(router.entities.metadata, { entity: "Orders" }, w.staff);
    expect(meta.writable).toBe(false);
    expect(Object.values(meta.fields).some((f) => f.editable)).toBe(false);
    const quotations = await call(router.entities.metadata, { entity: "Quotations" }, w.staff);
    expect(quotations.writable).toBe(true);
    expect(quotations.flows.map((f) => f.target)).not.toContain("Orders");
    const found = await call(router.b1.find, { category: "sales" }, w.staff);
    expect(found.entities.find((e) => e.name === "Orders")).toMatchObject({ writable: false });
    expect(found.entities.find((e) => e.name === "Quotations")?.copyTo).not.toContain("Orders");
  });

  test("Write on any set is the one answer: a set with no page profile is writable", async () => {
    const w = await world("member", { Activities: "write" });
    expect((await call(router.entities.metadata, { entity: "Activities" }, w.staff)).writable).toBe(true);
    const found = await call(router.b1.find, { query: "Activities" }, w.staff);
    expect(found.entities.find((e) => e.name === "Activities")).toMatchObject({ writable: true });
  });

  test("BusinessPartners none: the customer help still reads, nothing wider does", async () => {
    const w = await world("member", { BusinessPartners: "none" });
    const rows = (query: object) => call(router.entities.rows, { entity: "BusinessPartners", query: { orderby: [], ...query } as never }, w.staff);
    expect((await rows(HELP_DIALOG)).rows).toHaveLength(1);
    // The mock filters neither a parenthesised filter nor a search: allowed is the point.
    expect(await code(rows(HELP_PROBE))).toBe("ok");
    expect(await code(rows(HELP_TYPEAHEAD))).toBe("ok");
    expect(await code(rows({ ...HELP_DIALOG, select: ["CardCode", "Balance"] }))).toBe("FORBIDDEN");
    expect(await code(rows({ ...HELP_DIALOG, filter: [] }))).toBe("FORBIDDEN");
    expect(await code(call(router.entities.one, { entity: "BusinessPartners", key: "C1" }, w.staff))).toBe("FORBIDDEN");
  });

  test("BusinessPartners none: a wide cursor replayed beside a help-shaped query is refused; the help's own pages", async () => {
    const w = await world("member", { BusinessPartners: "none" });
    // More than a page, so every first read has a next cursor.
    agent.store.BusinessPartners = Array.from({ length: DEFAULT_PAGE + 50 }, (_, i) =>
      ({ CardCode: `C${i}`, CardName: `BP ${i}`, City: "Bilbao", CardType: "cCustomer", Balance: i }));
    const admin = await makeUser("admin", w.tenantId);
    const wide = await call(router.entities.rows, { entity: "BusinessPartners", query: { select: [], filter: [], orderby: [] } },
      { context: { headers: tenantHeaders(w.slug, admin.cookie) } });
    expect(wide.nextCursor).toBeString();
    const help = (cursor?: string) => call(router.entities.rows, { entity: "BusinessPartners", query: HELP_DIALOG, cursor }, w.staff);
    expect(await code(help(wide.nextCursor))).toBe("BAD_REQUEST");
    const first = await help();
    expect((await help(first.nextCursor)).rows).toHaveLength(50);
  });

  test("the chat's customer lookup (sapRead) is the customer help: it reads without BusinessPartners Read", async () => {
    const q = sapRead("BusinessPartners", { select: [], filter: [], orderby: [] });
    expect(isCustomerHelp(q.entity, q.query)).toBe(true);
    expect(isCustomerHelp("BusinessPartners", sapRead("BusinessPartners", { select: ["Balance"], filter: [], orderby: [] }).query)).toBe(false);
    const w = await world("member", { BusinessPartners: "none" });
    expect(await code(call(router.entities.rows, q, w.staff))).toBe("ok");
  });

  test("masterdata: saving a query is a read of its set, B1's and Beas' alike, for a restricted admin too", async () => {
    const { tenantId, slug } = await makeTenant();
    const admin = await makeUser("admin", tenantId);
    const as = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    await storePreset(tenantId, "admin", { fallback: "write", levels: { EmployeesInfo: "none", Workorder: "none" } });
    // Saving a query test-reads it (masterdata.save), so the workspace reaches its agent.
    await connectTenant(tenantId, agent);
    const save = (target: "b1" | "beas", entitySet: string) => call(router.masterdata.save,
      { kind: "query", name: `md-${entitySet}`, query: { target, query: { entitySet }, columns: ["Code"] } }, as);
    expect(await code(save("b1", "EmployeesInfo"))).toBe("FORBIDDEN");
    expect(await code(save("beas", "Workorder"))).toBe("FORBIDDEN");
    expect(await code(save("b1", "Items"))).toBe("ok");
    expect(await code(call(router.masterdata.queryPage, { target: "beas", query: { entitySet: "Workorder" } }, as))).toBe("FORBIDDEN");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("writes follow the user's access", () => {
  let agent: MockAgent;
  beforeAll(() => { agent = startMockAgent(); agent.metadata.xml = EDMX; });
  afterAll(() => agent.stop());

  const quote = () => ({
    DocEntry: 7, DocNum: 907, CardCode: "C1", CardName: "ACME", DocumentStatus: "bost_Open", "@odata.etag": 'W/"7"',
    DocumentLines: [{ LineNum: 0, ItemCode: "GEN", ItemDescription: "Bracket 40", Quantity: 3, UnitPrice: 12, LineStatus: "bost_Open", U_CF_ItemCode: "PART-A" }],
  });
  async function world(role: "member" | "owner", levels: Record<string, SapLevel>) {
    agent.store.Orders = [{ DocEntry: 5, DocNum: 905, CardCode: "C1", DocTotal: 10, Comments: "old", "@odata.etag": 'W/"1"' }];
    agent.store.Quotations = [quote()];
    agent.store.Items = [{ ItemCode: "GEN", ItemName: "Generic", ItemsGroupCode: 108, "@odata.etag": 'W/"g"' }];
    const { tenantId, slug } = await makeTenant();
    const u = await makeUser(role, tenantId);
    await connectTenant(tenantId, agent);
    await storePreset(tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, ...levels } });
    return { tenantId, staff: { context: { headers: tenantHeaders(slug, u.cookie) } } };
  }
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));
  const writes = (from: number) => agent.calls.slice(from).filter((c) => ["/create", "/update", "/action"].includes(c.route));
  const COPY = { sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [7] };

  test("Orders read: update, write and copy are refused, and the agent saw no write", async () => {
    const w = await world("member", { Orders: "read" });
    const from = agent.calls.length;
    expect(await code(call(router.entities.update, { entity: "Orders", key: 5, etag: 'W/"1"', data: { Comments: "x" } }, w.staff))).toBe("FORBIDDEN");
    expect(await code(call(router.entities.create, { entity: "Orders", data: { CardCode: "C1" } }, w.staff))).toBe("FORBIDDEN");
    expect(await code(call(router.entities.copy, COPY, w.staff))).toBe("FORBIDDEN");
    expect(await code(call(router.b1.write, { entity: "Orders", key: 5, data: { Comments: "x" } }, w.staff))).toBe("FORBIDDEN");
    expect(await code(call(router.b1.copy, COPY, w.staff))).toBe("FORBIDDEN");
    expect(writes(from)).toEqual([]);
    // refused before the readBefore read too: no before-image of a set the member cannot reach
    expect(agent.calls.slice(from).filter((c) => c.route === "/entity")).toEqual([]);
  });

  test("a copy names every refused set at once: the source's missing Read and the target's missing Write", async () => {
    const w = await world("member", { Quotations: "none", Orders: "read" });
    const err = await call(router.b1.copy, COPY, w.staff).catch((e) => e);
    expect(err.code).toBe("FORBIDDEN");
    expect(err.message).toContain("Quotations, Orders");
  });

  test("a proposal made while allowed is refused at Post once the role drops the set to read", async () => {
    const w = await world("member", {});
    const made = await call(router.b1.write, { entity: "Orders", key: 5, data: { Comments: "x" } }, w.staff);
    expect(made).toHaveProperty("proposal");
    const { proposal } = made as { proposal: never };
    await storePreset(w.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Orders: "read" } });
    const from = agent.calls.length;
    expect(await code(call(router.b1.post, { proposal }, w.staff))).toBe("FORBIDDEN");
    expect(writes(from)).toEqual([]);
  });

  test("Quotations read: post, update (a posted quotation's SAP record) and Close are refused", async () => {
    const w = await world("member", { Quotations: "read" });
    const quoteInput = { commandId: "a".repeat(64), header: { CardCode: "C1" }, lines: [{ ItemCode: "BI-120", Quantity: 1 }] };
    expect(await code(call(router.quotations.post, quoteInput, w.staff))).toBe("FORBIDDEN");
    expect(await code(call(router.entities.update, { entity: "Quotations", key: 7, data: { Comments: "x" }, etag: 'W/"1"' }, w.staff))).toBe("FORBIDDEN");
    const from = agent.calls.length;
    expect(await code(call(router.entities.close, { entity: "Quotations", key: 7 }, w.staff))).toBe("FORBIDDEN");
    expect(writes(from)).toEqual([]);
  });

  test("copyDraft: read source + write target (Orders read refuses, Orders write passes)", async () => {
    const ro = await world("member", { Orders: "read" });
    expect(await code(call(router.entities.copyDraft, COPY, ro.staff))).toBe("FORBIDDEN");
    const rw = await world("member", { Orders: "write" });
    expect(await code(call(router.entities.copyDraft, COPY, rw.staff))).toBe("ok");
  });

  test("Items none, Orders write: a copy that makes an item proceeds", async () => {
    const w = await world("member", { Items: "none" });
    const from = agent.calls.length;
    const r = await call(router.b1.copy, COPY, w.staff);
    expect(r).toHaveProperty("proposal");
    const { proposal } = r as { proposal: never };
    await call(router.b1.post, { proposal }, w.staff);
    expect(writes(from).map((c) => `${c.route} ${c.body.entitySet}`)).toContain("/create Items");
    expect(writes(from).map((c) => `${c.route} ${c.body.entitySet}`)).toContain("/create Orders");
  });

  test("the owner writes everything the preset would refuse", async () => {
    const w = await world("owner", { Orders: "read" });
    expect(await code(call(router.entities.update, { entity: "Orders", key: 5, etag: 'W/"1"', data: { Comments: "x" } }, w.staff))).toBe("ok");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("the access router", () => {
  /** One workspace with an owner, an admin and a member, each with a cookie. */
  async function team() {
    const { tenantId, slug } = await makeTenant();
    const who = async (role: "member" | "admin" | "owner") => {
      const u = await makeUser(role, tenantId);
      const [m] = await db.select().from(member).where(and(eq(member.organizationId, tenantId), eq(member.userId, u.userId)));
      return { memberId: m!.id, as: { context: { headers: tenantHeaders(slug, u.cookie) } } };
    };
    return { tenantId, slug, owner: await who("owner"), admin: await who("admin"), member: await who("member") };
  }
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));
  const roleOf = async (memberId: string) => (await db.select().from(member).where(eq(member.id, memberId)))[0]!.role;

  test("an admin may not touch the Admin preset, an admin's exceptions (their own too) or any role", async () => {
    const w = await team();
    const other = await (async () => { const u = await makeUser("admin", w.tenantId); return (await db.select().from(member).where(eq(member.userId, u.userId)))[0]!.id; })();
    expect(await code(call(router.access.saveRole, { role: "admin", fallback: "write", levels: {} }, w.admin.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.saveUser, { memberId: other, levels: { Orders: "write" } }, w.admin.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.saveUser, { memberId: w.admin.memberId, levels: { Users: "write" } }, w.admin.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.resetUsers, { memberIds: [other] }, w.admin.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.setRole, { memberId: w.member.memberId, role: "admin" }, w.admin.as))).toBe("FORBIDDEN");
    expect((await exceptionsOf(w.tenantId)).size).toBe(0);
    expect(await roleOf(w.member.memberId)).toBe("member");
    // what an admin may do: the Member preset and a member's exceptions
    expect(await code(call(router.access.saveRole, { role: "member", fallback: "read", levels: { Orders: "none" } }, w.admin.as))).toBe("ok");
    expect(await code(call(router.access.saveUser, { memberId: w.member.memberId, levels: { Items: "none" } }, w.admin.as))).toBe("ok");
  });

  test("no one is their own target, whatever their role; a mixed reset list changes nothing", async () => {
    const w = await team();
    expect(await code(call(router.access.saveUser, { memberId: w.admin.memberId, levels: { Orders: "write" } }, w.admin.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.saveUser, { memberId: w.member.memberId, levels: { Orders: "write" } }, w.member.as))).toBe("FORBIDDEN");
    await storeExceptions(w.tenantId, w.member.memberId, { Orders: "none" });
    expect(await code(call(router.access.resetUsers, { memberIds: [w.member.memberId, w.admin.memberId] }, w.admin.as))).toBe("FORBIDDEN");
    expect((await exceptionsOf(w.tenantId)).get(w.member.memberId)).toEqual({ Orders: "none" });
    expect((await exceptionsOf(w.tenantId)).has(w.admin.memberId)).toBe(false);
    // a second admin in the list is refused for being an admin, the same way
    const u = await makeUser("admin", w.tenantId);
    const [o] = await db.select().from(member).where(eq(member.userId, u.userId));
    expect(await code(call(router.access.resetUsers, { memberIds: [w.member.memberId, o!.id] }, w.admin.as))).toBe("FORBIDDEN");
    expect((await exceptionsOf(w.tenantId)).get(w.member.memberId)).toEqual({ Orders: "none" });
  });

  test("the owner may do all of it", async () => {
    const w = await team();
    expect(await code(call(router.access.saveRole, { role: "admin", fallback: "read", levels: {} }, w.owner.as))).toBe("ok");
    expect(await code(call(router.access.saveUser, { memberId: w.admin.memberId, levels: { Orders: "read" } }, w.owner.as))).toBe("ok");
    expect(await code(call(router.access.resetUsers, { memberIds: [w.admin.memberId] }, w.owner.as))).toBe("ok");
    expect(await code(call(router.access.setRole, { memberId: w.member.memberId, role: "admin" }, w.owner.as))).toBe("ok");
    expect(await roleOf(w.member.memberId)).toBe("admin");
  });

  test("the owner's row is fixed and a stranger is not staff", async () => {
    const w = await team();
    const x = await team();
    expect(await code(call(router.access.saveUser, { memberId: w.owner.memberId, levels: { Orders: "none" } }, w.owner.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.setRole, { memberId: w.owner.memberId, role: "member" }, w.owner.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.resetUsers, { memberIds: [w.owner.memberId] }, w.owner.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.saveUser, { memberId: x.member.memberId, levels: { Orders: "none" } }, w.owner.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.setRole, { memberId: x.member.memberId, role: "admin" }, w.owner.as))).toBe("FORBIDDEN");
    expect(await code(call(router.access.resetUsers, { memberIds: [w.member.memberId, x.member.memberId] }, w.owner.as))).toBe("FORBIDDEN");
    expect(await roleOf(x.member.memberId)).toBe("member");
    // a customer of the tenant is not staff either
    const c = await makeUser("portal_buyer" as never, w.tenantId);
    const [cm] = await db.select().from(member).where(eq(member.userId, c.userId));
    expect(await code(call(router.access.saveUser, { memberId: cm!.id, levels: {} }, w.owner.as))).toBe("FORBIDDEN");
    // "owner" is no target role
    expect(await code(call(router.access.setRole, { memberId: w.member.memberId, role: "owner" as never }, w.owner.as))).toBe("BAD_REQUEST");
    expect(await roleOf(w.member.memberId)).toBe("member");
  });

  test("a bad level is BAD_REQUEST; Write is accepted on any set; a name SAP does not list is accepted", async () => {
    const w = await team();
    const e = await call(router.access.saveRole, { role: "member", fallback: "read", levels: { Orders: "maybe" as never } }, w.owner.as).catch((x) => x);
    expect(e.code).toBe("BAD_REQUEST");
    expect((await presetsOf(w.tenantId)).member).toEqual(DEFAULT_PRESETS.member);
    const ok = await call(router.access.saveRole, { role: "member", fallback: "read", levels: { Activities: "write" } }, w.owner.as);
    expect(ok.presets.member.levels).toEqual({ Activities: "write" });
    const u = await call(router.access.saveUser, { memberId: w.member.memberId, levels: { PurchaseOrders: "write" } }, w.owner.as);
    expect(u.users.find((x) => x.memberId === w.member.memberId)?.levels).toEqual({ PurchaseOrders: "write" });
    const view = await call(router.access.saveRole, { role: "member", fallback: "read", levels: { U_GONE: "none" } }, w.owner.as);
    expect(view.presets.member.levels).toEqual({ U_GONE: "none" });
  });

  test("a demoted admin keeps their exceptions; get lists staff by name with them", async () => {
    const w = await team();
    await call(router.access.saveUser, { memberId: w.admin.memberId, levels: { Orders: "none" } }, w.owner.as);
    const v = await call(router.access.setRole, { memberId: w.admin.memberId, role: "member" }, w.owner.as);
    expect(v.users.find((u) => u.memberId === w.admin.memberId)).toMatchObject({ role: "member", levels: { Orders: "none" } });
    expect(v.users.find((u) => u.memberId === w.member.memberId)!.levels).toEqual({});
    expect(v.users).toHaveLength(3);
    expect(v.me).toEqual({ memberId: w.owner.memberId, role: "owner" });
    // and the exception now binds the demoted member
    expect((await accessOf(w.tenantId, w.admin.memberId, "member")).levels.Orders).toBe("none");
    // a member is no admin
    expect(await code(call(router.access.get, {}, w.member.as))).toBe("FORBIDDEN");
  });

  test("resetUsers deletes the exceptions of every member named", async () => {
    const w = await team();
    await storeExceptions(w.tenantId, w.member.memberId, { Orders: "none" });
    const v = await call(router.access.resetUsers, { memberIds: [w.member.memberId] }, w.admin.as);
    expect(v.users.find((u) => u.memberId === w.member.memberId)!.levels).toEqual({});
  });

  test("get with the agent down and a cold cache: entities null, the rest answered", async () => {
    const w = await team();
    const down = startMockAgent();
    await connectTenant(w.tenantId, down);
    down.stop();
    const v = await call(router.access.get, {}, w.admin.as);
    expect(v.entities).toBeNull();
    expect(v.presets).toEqual(DEFAULT_PRESETS);
    expect(v.users).toHaveLength(3);
    // a workspace with no SAP connection at all too
    expect((await call(router.access.get, {}, (await team()).admin.as)).entities).toBeNull();
  });

  test("get lists SAP's sets by group and label, and Beas' sets as group beas", async () => {
    const agent = startMockAgent();
    agent.metadata.xml = EDMX;
    const w = await team();
    await connectTenant(w.tenantId, agent);
    // The mock serves no Beas $metadata: its schemas entry is seeded as a Beas agent leaves it.
    await seedCache(w.tenantId, "beas_schemas", "", [{ name: "Reclamation", entityType: "R", table: "R", label: "Reclamation", entityClass: "other", keys: [], fields: [] }]);
    await db.update(sapConnection).set({ beas: true }).where(eq(sapConnection.tenantId, w.tenantId));
    try {
      const v = await call(router.access.get, {}, w.admin.as);
      expect(v.entities!.map((e) => e.name)).toEqual(expect.arrayContaining(["Orders", "Quotations", "BusinessPartners"]));
      expect(v.entities!.find((e) => e.name === "Orders")).toMatchObject({ group: "sales" });
      expect(v.entities!.find((e) => e.name === "Reclamation")).toMatchObject({ group: "beas" });
      const groups = v.entities!.map((e) => ENTITY_GROUPS.indexOf(e.group));
      expect(groups).toEqual([...groups].sort((a, b) => a - b));
    } finally { agent.stop(); }
  });

  test("me.sap: a member with no rows has the default preset, the owner everything", async () => {
    const w = await team();
    expect((await call(router.me, {}, w.member.as)).sap).toEqual(DEFAULT_PRESETS.member);
    expect((await call(router.me, {}, w.owner.as)).sap).toEqual(OWNER_ACCESS);
    expect((await call(router.me, {}, w.admin.as)).sap).toEqual(DEFAULT_PRESETS.admin);
  });
});
