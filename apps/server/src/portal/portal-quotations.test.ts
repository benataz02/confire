import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { db, configModel, configuration, quotation, quotationEvent, request, uiUserState } from "@confire/db";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";
import type { B1EntitySchema, B1Field } from "@confire/b1";
import { portalRouter } from "./orpc/router.ts";
import { requestsRouter } from "../requests/router.ts";
import { router } from "../orpc/router.ts";
import { figuresOf } from "./orpc/home.ts";
import { savePortalSettings } from "./settings.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { t } from "../platform/i18n/index.ts";
import {
  call, insertSeat, makeConfiguration, makePortalSeat, makePortalUser, makeQuotation, makeRequest, makeTenant, makeUser, seedCache, setTestLicense,
  tenantHeaders, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The portal's requests and quotations (requests spec 2026-12-08, quotations spec §5.7, configure-lines spec §5.8): the
// company's requests, fenced by their locked CardCode, and every SAP quotation of its CardCode, fenced by a live SAP
// read; requesting DocumentLines from ordered-before items and published models' configured lines, a submit checked
// at the trust boundary, and the answer to a quotation posted from the customer's request, once quoted.

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const messageOf = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);
const Q = { query: { select: [], filter: [], orderby: [] } };
const f = (name: string, kind: B1Field["kind"] = "string"): B1Field => ({ name, kind, edmType: kind === "number" ? "Edm.Int32" : "Edm.String" });
const SCHEMA: B1EntitySchema = {
  name: "Quotations", label: "Quotations", keys: ["DocEntry"],
  fields: [
    f("DocEntry", "number"), f("DocNum", "number"), f("DocDate", "date"), f("DocumentStatus", "enum"), f("DocTotal", "number"),
    f("DocCurrency"), f("DocDueDate", "date"), f("NumAtCard"), f("Comments"), f("CardCode"), f("SalesPersonCode", "number"),
    { ...f("DocumentLines", "collection"), fields: [f("ItemCode"), f("ItemDescription"), f("Quantity", "number"), f("UnitPrice", "number"), f("LineTotal", "number")] },
  ],
};
const sapDoc = (DocEntry: number, CardCode: string, more: Record<string, unknown> = {}) => ({
  DocEntry, DocNum: DocEntry + 1000, DocDate: "2026-11-01", CardCode, CardName: "Kunde", DocTotal: 240, DocCurrency: "EUR",
  DocumentStatus: "bost_Open", Comments: "Margin is thin, push the steel", NumAtCard: "PO-1",
  DocumentLines: [{ LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200, UnitPrice: 1.2, LineTotal: 240 }], ...more,
});
const ITEM = (ItemCode: string) => ({ ItemCode, ItemDescription: ItemCode, Quantity: 10 });

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });
beforeEach(() => { for (const k of ["Quotations", "Orders", "Items", "SQLQueries"]) delete agent.store[k]; });

async function world(o: { pricing?: "indicative" | "request"; role?: "buyer" | "viewer" | "owner" } = {}) {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  const admin = await makeUser("owner", t.tenantId);
  const client = await makePortalUser();
  const company = await makePortalSeat(t.tenantId, client.userId, o.role ?? "buyer");
  const other = await makePortalUser();
  const stranger = await makePortalSeat(t.tenantId, other.userId, "owner", "Andere GmbH");
  const [model] = await db.insert(configModel)
    .values({ tenantId: t.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL, portal: true, portalPricing: o.pricing ?? "indicative" })
    .returning();
  const ctx = (cookie: string) => ({ context: { headers: tenantHeaders(t.slug, cookie) } });
  return {
    ...t, company, stranger, model: model!, card: company.cardCode,
    staff: ctx(admin.cookie), portal: ctx(client.cookie), strangerCtx: ctx(other.cookie), clientId: client.userId,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** The company's orders, as the ordered-before query reads them. */
const ordered = (card: string, ...codes: string[]) => {
  (agent.store.Orders ??= []).push({
    DocEntry: agent.store.Orders.length + 1, CardCode: card, DocDate: new Date().toISOString().slice(0, 10), Cancelled: "tNO",
    DocumentLines: codes.map((c) => ({ ItemCode: c, ItemDescription: c, Quantity: 5 })),
  });
};

/** A new draft request of the company, named: none is saved or sent without its reference. */
const newRequest = (w: World) => call(portalRouter.requests.create, { header: { NumAtCard: "PO-1" }, lines: [] }, w.portal);

/** A draft request of the company with `lines`, read back for its `updatedAt`. */
async function draftWith(w: World, lines: Record<string, unknown>[]) {
  const { id } = await newRequest(w);
  const v = await call(portalRouter.requests.get, { id }, w.portal);
  const { updatedAt } = await call(portalRouter.requests.patch, { id, lines: lines as never, expectUpdatedAt: new Date(v.updatedAt!) }, w.portal);
  return { id, updatedAt };
}
/** Configure on a request's form, then its Save: a draft's new line of the world's model added to the request's lines,
 *  which links it. */
async function configureNew(w: World, id: string, expectUpdatedAt: Date) {
  const { configId, line } = await call(portalRouter.blocks.create, { modelId: w.model.id }, w.portal);
  const stored = (await call(portalRouter.requests.get, { id }, w.portal)).lines.filter((l) => l.LineType !== "dlt_Alternative")
    .map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => PORTAL_LINE_FIELDS.has(k))));
  const lines = [...stored, { ...line, U_CF_Config: configId }] as never;
  const { updatedAt } = await call(portalRouter.requests.patch, { id, lines, expectUpdatedAt }, w.portal);
  return { configId, updatedAt };
}
const updatedAtOf = async (w: World, id: string) => new Date((await call(portalRouter.requests.get, { id }, w.portal)).updatedAt);

const sides = (tenantId: string) => db.select().from(quotation).where(eq(quotation.tenantId, tenantId));
const requests = (tenantId: string) => db.select().from(request).where(eq(request.tenantId, tenantId));
const events = async (id: string) => (await db.select().from(quotationEvent)
  .where(or(eq(quotationEvent.quotationId, id), eq(quotationEvent.requestId, id)))
  .orderBy(asc(quotationEvent.at))).map((e) => e.kind === "moved" ? `→${(e.payload as { to: string }).to}` : e.kind);

describe("the fence", () => {
  test("another company's SAP quotation is not found", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.stranger.cardCode)];
    expect(await codeOf(call(portalRouter.quotations.get, { docEntry: 41 }, w.portal))).toBe("NOT_FOUND");
    // A request of the company posted as it is no different: SAP says whose the quotation is.
    await makeRequest(w.tenantId, { cardCode: w.card, status: "quoted", b1DocEntry: 41 });
    expect(await codeOf(call(portalRouter.quotations.get, { docEntry: 41 }, w.portal))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.print, { docEntry: 41 }, w.portal))).toBe("NOT_FOUND");
  });

  test("another company's request and a draft stay where they belong", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    expect(await codeOf(call(portalRouter.requests.get, { id }, w.strangerCtx))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.requests.remove, { id }, w.strangerCtx))).toBe("NOT_FOUND");
    // Staff never see a customer's unsent request.
    expect(await codeOf(call(requestsRouter.get, { id }, w.staff))).toBe("NOT_FOUND");
    expect((await call(requestsRouter.rows, Q, w.staff)).rows).toEqual([]);
    expect((await call(portalRouter.requests.rows, Q, w.strangerCtx)).rows).toEqual([]);
    expect((await call(portalRouter.requests.rows, Q, w.portal)).rows.map((r) => r.Key)).toEqual([id]);
  });

  test("a viewer reads and comments, never writes", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const viewer = await makePortalUser();
    await insertSeat(w.tenantId, w.card, viewer.userId, "viewer");
    const as = { context: { headers: tenantHeaders(w.slug, viewer.cookie) } };
    expect(await codeOf(call(portalRouter.requests.get, { id }, as))).toBe("OK");
    expect(await codeOf(call(portalRouter.requests.create, { header: { NumAtCard: "PO-1" }, lines: [] }, as))).toBe("FORBIDDEN");
    expect(await codeOf(call(portalRouter.requests.submit, { id, expectUpdatedAt: new Date() }, as))).toBe("FORBIDDEN");
    expect(await codeOf(call(portalRouter.requests.answer, { id, to: "accepted" }, as))).toBe("FORBIDDEN");
  });

  test("Documents no longer lists quotations", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card)];
    expect(await Promise.all([
      codeOf(call(portalRouter.docs.rows, { entity: "Quotations" as never, ...Q }, w.portal)),
      codeOf(call(portalRouter.docs.metadata, { entity: "Quotations" as never }, w.portal)),
      codeOf(call(portalRouter.docs.one, { entity: "Quotations" as never, key: 41 }, w.portal)),
    ])).toEqual(["BAD_REQUEST", "BAD_REQUEST", "BAD_REQUEST"]);
    // They live under Quotations, through the same fence.
    expect((await call(portalRouter.quotations.rows, Q, w.portal)).rows.map((r) => r.Key)).toEqual(["41"]);
  });
});

describe("requesting and submitting", () => {
  test("the server builds the header: the seat's company and its BP's sales employee; the customer edits its reference and comments", async () => {
    const w = await world();
    agent.store.BusinessPartners = [{ CardCode: w.card, CardName: "Kunde AG (SAP)", SalesPersonCode: 7 }];
    const { id } = await newRequest(w);
    const v = await call(portalRouter.requests.get, { id }, w.portal);
    expect(v.header).toMatchObject({ CardCode: w.card, CardName: w.company.cardName, SalesPersonCode: 7 });
    expect(v).toMatchObject({ posted: false, status: "draft", canEdit: true, canSubmit: true });
    const at = new Date(v.updatedAt);
    expect(await codeOf(call(portalRouter.requests.patch, { id, header: { CardCode: "C9" } as never, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalRouter.requests.patch, { id, header: { SalesPersonCode: 1 } as never, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    await call(portalRouter.requests.patch, { id, header: { NumAtCard: "PO-8812" }, expectUpdatedAt: at }, w.portal);
    expect((await call(portalRouter.requests.get, { id }, w.portal)).header).toMatchObject({ NumAtCard: "PO-8812", CardCode: w.card });
  });

  test("submit refuses an item the company never ordered", async () => {
    const w = await world();
    ordered(w.card, "BI-120");
    const d = await draftWith(w, [ITEM("BI-120"), ITEM("XZ-9")]);
    const e = await messageOf(call(portalRouter.requests.submit, { id: d.id, expectUpdatedAt: d.updatedAt }, w.portal));
    expect(e).toContain("XZ-9");
    expect(e).not.toContain("BI-120");
    expect((await requests(w.tenantId))[0]!.status).toBe("draft");
  });

  test("submit refuses another company's item", async () => {
    const w = await world();
    ordered(w.stranger.cardCode, "XZ-9");
    const d = await draftWith(w, [ITEM("XZ-9")]);
    expect(await messageOf(call(portalRouter.requests.submit, { id: d.id, expectUpdatedAt: d.updatedAt }, w.portal))).toContain("XZ-9");
    // The list the customer picks from is its own company's.
    expect(await call(portalRouter.orderedBefore, undefined, w.portal)).toEqual([]);
    expect((await call(portalRouter.orderedBefore, undefined, w.strangerCtx)).map((i) => i.ItemCode)).toEqual(["XZ-9"]);
  });

  test("a request shows the customer all it wrote, before and after it is sent", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const v = await call(portalRouter.requests.get, { id }, w.portal);
    const { updatedAt } = await call(portalRouter.requests.patch, {
      id, header: { Comments: "Deliver by March" }, lines: [ITEM("BI-120")], expectUpdatedAt: new Date(v.updatedAt),
    }, w.portal);
    expect((await call(portalRouter.requests.get, { id }, w.portal)).header.Comments).toBe("Deliver by March");
    ordered(w.card, "BI-120");
    await call(portalRouter.requests.submit, { id, expectUpdatedAt: updatedAt }, w.portal);
    // Sent, not the customer's to edit: still its own comments (Settings → Portal does not show Comments).
    expect((await call(portalRouter.requests.get, { id }, w.portal)).header.Comments).toBe("Deliver by March");
  });

  test("a customer's save keeps its configured line and refuses what it may not write", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const r = await configureNew(w, id, await updatedAtOf(w, id));
    const C = r.configId;
    const tagged = { ItemCode: "CFG", Quantity: 3, U_CF_Config: C };
    for (const bad of [{ ...tagged, UnitPrice: 1 }, { ...tagged, U_CF_CalcPrice: 1 }, { ...tagged, U_CF_ItemCode: "MINE" }, { ...tagged, TaxCode: "X" }])
      expect(await codeOf(call(portalRouter.requests.patch, { id, lines: [bad] as never, expectUpdatedAt: r.updatedAt }, w.portal))).toBe("BAD_REQUEST");
    await db.update(configuration).set({ candidates: [{ assignment: {}, perBatch: [] }], calculatedAt: new Date() }).where(eq(configuration.id, C));
    await call(portalRouter.requests.patch, { id, lines: [tagged], expectUpdatedAt: r.updatedAt }, w.portal);
    const [row] = await db.select().from(configuration).where(eq(configuration.id, C));
    expect(row!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 3 }]);
    expect([row!.candidates, row!.calculatedAt]).toEqual([[], null]);
  });

  test("a customer cannot name another request's configuration", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const other = await newRequest(w);
    const theirs = await configureNew(w, other.id, await updatedAtOf(w, other.id));
    const { configId: loose } = await makeConfiguration(w.tenantId, w.model.id);
    for (const C of [theirs.configId, loose])
      expect(await codeOf(call(portalRouter.requests.patch, {
        id, lines: [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: C }], expectUpdatedAt: await updatedAtOf(w, id),
      }, w.portal))).toBe("BAD_REQUEST");
    // nor reach staff's through its configuration page
    expect(await codeOf(call(portalRouter.blocks.get, { id: loose }, w.portal))).toBe("NOT_FOUND");
  });

  test("a customer's draft is its seat's alone until its request links it", async () => {
    const w = await world();
    const d = await call(portalRouter.blocks.create, { modelId: w.model.id }, w.portal);
    expect(await codeOf(call(portalRouter.blocks.get, { id: d.configId }, w.portal))).toBe("OK");
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: d.configId, lines: [{ ItemCode: "CFG", Quantity: 4 }] }, w.portal))).toBe("OK");
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: d.configId, lines: [ITEM("BI-120")] }, w.portal))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalRouter.blocks.get, { id: d.configId }, w.strangerCtx))).toBe("NOT_FOUND");
    expect(await codeOf(call(router.configs.get, { id: d.configId }, w.staff))).toBe("NOT_FOUND");
    expect(await codeOf(call(router.configs.calculate, { id: d.configId, set: { material: "alu" } }, w.staff))).toBe("NOT_FOUND");
  });

  test("submit refuses a quote item outside a configuration and an item never ordered", async () => {
    const w = await world();
    ordered(w.card, "BI-120");
    const loose = await draftWith(w, [ITEM("BI-120"), { ItemCode: "CFG", Quantity: 1 }]);
    expect(await messageOf(call(portalRouter.requests.submit, { id: loose.id, expectUpdatedAt: loose.updatedAt }, w.portal))).toContain("CFG");
    const never = await draftWith(w, [ITEM("XZ-9")]);
    expect(await messageOf(call(portalRouter.requests.submit, { id: never.id, expectUpdatedAt: never.updatedAt }, w.portal))).toContain("XZ-9");
  });

  test("an indicative model's lines read priced, another's not", async () => {
    for (const pricing of ["indicative", "request"] as const) {
      const w = await world({ pricing });
      const { id } = await newRequest(w);
      const r = await configureNew(w, id, await updatedAtOf(w, id));
      await call(portalRouter.blocks.calculate, { id: r.configId, set: { material: "steel" } }, w.portal);
      const lines = (await call(portalRouter.requests.get, { id }, w.portal)).lines;
      expect(lines[0]).toMatchObject({ ItemCode: "CFG", U_CF_Config: r.configId });
      if (pricing === "indicative") expect(lines[0]!.UnitPrice).toBeGreaterThan(0);
      else expect(lines[0]!.UnitPrice).toBeUndefined();
      // alternatives for the extra quantities (100, 500) when priced; the calculated price never shows
      expect(lines.length).toBe(pricing === "indicative" ? 3 : 1);
      expect(lines.every((l) => l.U_CF_CalcPrice === undefined)).toBe(true);
    }
  });

  test("a recalculation on the customer's turn moves the request's stamp, so a submit from the old page is refused; staff's does not", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const { configId } = await configureNew(w, id, await updatedAtOf(w, id));
    await call(portalRouter.blocks.calculate, { id: configId, set: { material: "steel" } }, w.portal);
    const page = new Date((await call(portalRouter.requests.get, { id }, w.portal)).updatedAt);
    const stale = () => db.update(configuration).set({ candidates: [], selection: null, calculatedAt: null }).where(eq(configuration.id, configId));
    const stamp = async () => (await db.select({ at: request.updatedAt }).from(request).where(eq(request.id, id)))[0]!.at.getTime();
    await stale();
    await call(portalRouter.blocks.get, { id: configId }, w.portal); // recalculates: the prices may have moved
    expect(await stamp()).not.toBe(page.getTime());
    expect(await codeOf(call(portalRouter.requests.submit, { id, expectUpdatedAt: page }, w.portal))).toBe("CONFLICT");
    await call(portalRouter.requests.submit, { id, expectUpdatedAt: new Date((await call(portalRouter.requests.get, { id }, w.portal)).updatedAt) }, w.portal);
    // Staff's turn: a staff open recalculates without stamping, and the customer may still take it back.
    const sent = await stamp();
    await stale();
    await call(requestsRouter.get, { id }, w.staff);
    await call(router.configs.get, { id: configId }, w.staff);
    expect((await db.select({ at: configuration.calculatedAt }).from(configuration).where(eq(configuration.id, configId)))[0]!.at).not.toBeNull();
    expect(await stamp()).toBe(sent);
    await call(portalRouter.requests.withdraw, { id }, w.portal);
  });

  test("a list query SAP cannot run is the caller's error, not an outage", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card)];
    expect(await codeOf(call(portalRouter.quotations.rows, { query: { ...Q.query, filter: [{ field: "Nope", op: "eq", value: "x" }] } }, w.portal)))
      .toBe("BAD_REQUEST");
  });

  test("submit refuses an empty request and an uncalculated configuration, naming it", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    const at = new Date((await call(portalRouter.requests.get, { id }, w.portal)).updatedAt);
    expect(await codeOf(call(portalRouter.requests.submit, { id, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    const b = await configureNew(w, id, at);
    expect(await messageOf(call(portalRouter.requests.submit, { id, expectUpdatedAt: b.updatedAt }, w.portal))).toContain(TEST_MODEL.name);
  });

  test("the configurator's Edit: a preview writes nothing and keeps the fence; Save stores the edit; a write since is a conflict", async () => {
    const w = await world();
    const d = await draftWith(w, [ITEM("BI-120")]);
    const { configId } = await configureNew(w, d.id, d.updatedAt);
    const stored = await call(portalRouter.blocks.get, { id: configId }, w.portal);
    const preview = await call(portalRouter.blocks.preview, { id: configId, name: "Mine", set: { material: "steel" } }, w.portal);
    expect([preview.block.name, preview.block.entries.material, preview.prices?.length]).toEqual(["Mine", "steel", 3]);
    expect(JSON.stringify(preview)).not.toContain("candidates");
    const still = await call(portalRouter.blocks.get, { id: configId }, w.portal);
    expect([still.block.name, still.block.entries, still.block.updatedAt]).toEqual([stored.block.name, stored.block.entries, stored.block.updatedAt]);
    expect(await codeOf(call(portalRouter.blocks.preview, { id: configId, set: { bogus: 1 } }, w.portal))).toBe("BAD_REQUEST");

    const version = new Date(stored.block.updatedAt).toISOString();
    const saved = await call(portalRouter.blocks.save, { id: configId, version, name: "Mine", set: { material: "steel" } }, w.portal);
    expect([saved.block.name, saved.block.entries.material]).toEqual(["Mine", "steel"]);
    expect(await codeOf(call(portalRouter.blocks.save, { id: configId, version, set: { material: "alu" } }, w.portal))).toBe("CONFLICT");
  });

  test("a configured product: calculate in the portal, submit freezes the indicative prices, staff see it, withdraw hides it again", async () => {
    const w = await world();
    ordered(w.card, "BI-120");
    const d = await draftWith(w, [ITEM("BI-120")]);
    const { configId } = await configureNew(w, d.id, d.updatedAt);
    const pl = await call(portalRouter.blocks.calculate, { id: configId, set: { material: "steel" } }, w.portal);
    expect(pl.block.calculatedAt).not.toBeNull();
    // one line of quantity 1, then the model's other quantities
    expect(pl.prices?.map((p) => p.batchQty)).toEqual([1, 100, 500]);
    expect(JSON.stringify(pl)).not.toContain("candidates");
    expect(JSON.stringify(pl)).not.toContain('"sources"');
    expect(pl.model.definition.routing).toEqual([]);
    // Only the model's parameters, never a read-only one, never the lines; value help over a table the model names only.
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: configId, set: { bogus: 1 } }, w.portal))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: configId, tables: { lines: [{ Quantity: 9 }] } }, w.portal))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalRouter.blocks.queryPage, { modelId: w.model.id, table: "anything" }, w.portal))).toBe("NOT_FOUND");

    const v = await call(portalRouter.requests.get, { id: d.id }, w.portal);
    // A customer reads no price on a plain line; an indicative model's line shows its configuration's.
    expect(v.lines[0]).toEqual(ITEM("BI-120"));
    expect(v.lines[1]).toMatchObject({ ItemCode: "CFG", U_CF_Config: configId });
    expect(v.lines[1]!.UnitPrice).toBeGreaterThan(0);
    await call(portalRouter.requests.submit, { id: d.id, expectUpdatedAt: new Date(v.updatedAt) }, w.portal);
    // Staff read the stored lines, no price: the create form prices them off the configuration.
    const staffLines = (await call(requestsRouter.get, { id: d.id }, w.staff)).lines;
    expect(staffLines).toEqual([ITEM("BI-120"), { ItemCode: "CFG", Quantity: 1, U_CF_Config: configId }]);
    const [submitted] = await db.select().from(quotationEvent).where(and(eq(quotationEvent.requestId, d.id), eq(quotationEvent.kind, "submitted")));
    expect(submitted!.payload).toMatchObject({ prices: { [configId]: [{ batchQty: 1 }, { batchQty: 100 }, { batchQty: 500 }] }, inputs: { [configId]: { entries: { material: "steel" } } } });

    // Sent: staff's now, not the customer's to edit; the configuration shows the figures the customer sent.
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: configId, set: { material: "alu" } }, w.portal))).toBe("CONFLICT");
    const after = await call(portalRouter.blocks.get, { id: configId }, w.portal);
    expect(after).toMatchObject({ canEdit: false });
    expect(after.prices?.map((p) => p.batchQty)).toEqual([1, 100, 500]);
    expect((await call(portalRouter.requests.get, { id: d.id }, w.portal))).toMatchObject({ canWithdraw: true });

    // The timeline: the customer never reads the frozen inputs.
    const tl = await call(portalRouter.requests.timeline.list, { id: d.id }, w.portal);
    expect(JSON.stringify(tl.events.find((e) => e.kind === "submitted")!.payload)).not.toContain("inputs");

    await call(portalRouter.requests.withdraw, { id: d.id }, w.portal);
    expect(await codeOf(call(requestsRouter.get, { id: d.id }, w.staff))).toBe("NOT_FOUND");
    expect(await events(d.id)).toEqual(["created", "submitted", "withdrawn"]);
    // Private again: the customer's own to delete.
    await call(portalRouter.requests.remove, { id: d.id }, w.portal);
    expect(await requests(w.tenantId)).toHaveLength(0);
  });

  test("a configuration's raw problem stays home: staff's words never reach the customer", async () => {
    const w = await world();
    const { id } = await newRequest(w);
    // A model reading a price list nobody has read yet: the calculation cannot price it, and says so to staff alone.
    await db.update(configModel).set({ definition: { ...TEST_MODEL, bom: [{ itemCode: '"BODY"', qty: "1" }], pricing: { ...TEST_MODEL.pricing, priceList: 77 } } })
      .where(eq(configModel.id, w.model.id));
    const { configId } = await configureNew(w, id, await updatedAtOf(w, id));
    const view = await call(portalRouter.blocks.get, { id: configId }, w.portal);
    // Neither staff's words nor the list's number: ids and timestamps aside (a uuid may hold "77" by chance).
    const words = JSON.stringify({ calcError: view.calcError, missing: view.missing })
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "").replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, "");
    expect(words).not.toContain(t("PRICE_LIST_NOT_READ", 77).split("77")[0]!);
  });
});

describe("posted requests and SAP's quotations", () => {
  test("a request posted as a SAP quotation: the customer answers it once, on the request; the quotation is SAP's", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(45, w.card)];
    const { id } = await makeRequest(w.tenantId, { cardCode: w.card, status: "quoted", b1DocEntry: 41 });
    // The list is SAP's for the company; a row posted from one of its requests names it, and its status.
    const page = await call(portalRouter.quotations.rows, Q, w.portal);
    expect(page.rows.map((r) => [r.Key, r.requestId, r.status])).toEqual([["41", id, "quoted"], ["45", null, null]]);
    const v = await call(portalRouter.quotations.get, { docEntry: 41 }, w.portal);
    expect(v).toMatchObject({ requestId: id, posted: true, docEntry: 41 });
    // SAP's prices once posted; Comments stays home unless the supplier shows it.
    expect(v.lines[0]).toMatchObject({ ItemCode: "BI-120", UnitPrice: 1.2, LineTotal: 240 });
    expect(v.header.Comments).toBeUndefined();
    // A staff-made quotation is SAP's alone: nobody answers it here.
    expect((await call(portalRouter.quotations.get, { docEntry: 45 }, w.portal)).requestId).toBeNull();

    expect(await call(portalRouter.requests.get, { id }, w.portal)).toMatchObject({ status: "quoted", docEntry: 41, answers: ["accepted", "declined"] });
    expect(await call(portalRouter.requests.answer, { id, to: "accepted", note: "Go" }, w.portal)).toMatchObject({ status: "accepted", answers: [] });
    expect((await requests(w.tenantId)).find((x) => x.id === id)!.status).toBe("accepted");
    // Accepting is final.
    expect(await messageOf(call(portalRouter.requests.answer, { id, to: "declined" }, w.portal))).toBe(t("QUOTE_ALREADY_ANSWERED"));
    // Another company never answers it.
    expect(await codeOf(call(portalRouter.requests.answer, { id, to: "declined" }, w.strangerCtx))).toBe("NOT_FOUND");
  });

  test("a SAP-made quotation: listed, read, never answered, nothing stored", async () => {
    const w = await world();
    await savePortalSettings(w.tenantId, { docFields: { Quotations: { header: ["Comments"], lines: ["ItemCode", "Quantity"] } } });
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(42, w.stranger.cardCode), sapDoc(43, w.card)];
    const page = await call(portalRouter.quotations.rows, Q, w.portal);
    expect(page.rows.map((r) => [r.Key, r.requestId])).toEqual([["41", null], ["43", null]]);
    const v = await call(portalRouter.quotations.get, { docEntry: 43 }, w.portal);
    expect(v).toMatchObject({ requestId: null, posted: true, header: { Comments: "Margin is thin, push the steel" } });
    // The supplier shows no price: none leaves.
    expect(v.lines[0]).toEqual({ LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 });
    expect(await requests(w.tenantId)).toEqual([]);
  });

  test("a quoted request whose SAP CardCode changed hides its SAP part, not its history", async () => {
    const w = await world();
    const { id } = await makeRequest(w.tenantId, { cardCode: w.card, status: "quoted", b1DocEntry: 40 });
    await call(requestsRouter.timeline.comment, { id, note: "Sent today", internal: false }, w.staff);
    // In the SAP client the quotation was given to another customer.
    agent.store.Quotations = [sapDoc(40, w.stranger.cardCode)];
    expect(await call(portalRouter.requests.get, { id }, w.portal)).toMatchObject({ id, status: "quoted" });
    expect((await call(portalRouter.requests.timeline.list, { id }, w.portal)).events.map((e) => e.note ?? e.kind)).toEqual(["Sent today"]);
    expect(await codeOf(call(portalRouter.requests.documents, { id }, w.portal))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.get, { docEntry: 40 }, w.portal))).toBe("NOT_FOUND");
    // The new customer lists it, with no request: the old customer's is not theirs to see.
    const theirs = await call(portalRouter.quotations.rows, Q, w.strangerCtx);
    expect(theirs.rows.map((r) => [r.Key, r.requestId])).toEqual([["40", null]]);
    expect((await call(portalRouter.quotations.get, { docEntry: 40 }, w.strangerCtx)).requestId).toBeNull();
  });

  test("documents and progress: the request's SAP part, the company's own documents only, fenced", async () => {
    const w = await world();
    const { id } = await makeRequest(w.tenantId, { cardCode: w.card, status: "quoted", b1DocEntry: 521 });
    agent.store.Quotations = [sapDoc(521, w.card)];
    const line = { LineNum: 0, BaseType: 23, BaseEntry: 521, BaseLine: 0 };
    agent.store.Orders = [
      { DocEntry: 620, DocNum: 620, DocDate: "2026-11-03", CardCode: w.card, DocumentLines: [line] },
      { DocEntry: 621, DocNum: 621, DocDate: "2026-11-04", CardCode: w.stranger.cardCode, DocumentLines: [line] },
    ];
    expect(await codeOf(call(portalRouter.requests.progress, { id }, w.strangerCtx))).toBe("NOT_FOUND");
    expect(await call(portalRouter.requests.progress, { id }, w.portal)).toEqual({ changed: true });
    expect(await call(portalRouter.requests.progress, { id }, w.portal)).toEqual({ changed: false });
    expect((await requests(w.tenantId))[0]!.status).toBe("ordered");
    const docs = await call(portalRouter.requests.documents, { id }, w.portal);
    expect(docs.quotations.map((q) => [q.quotation.docEntry, q.chain.map((d) => d.docEntry)])).toEqual([[521, [620]]]);
    expect(await codeOf(call(portalRouter.requests.documents, { id }, w.strangerCtx))).toBe("NOT_FOUND");
  });

  test("progress with the agent down answers, the status stays", async () => {
    const w = await world();
    const { id } = await makeRequest(w.tenantId, { cardCode: w.card, status: "quoted", b1DocEntry: 530 });
    await db.execute(sql`update sap_connection set agent_url = 'http://127.0.0.1:9' where tenant_id = ${w.tenantId}`);
    expect((await call(portalRouter.requests.get, { id }, w.portal)).status).toBe("quoted");
    expect(["SERVICE_UNAVAILABLE", "BAD_GATEWAY"]).toContain(await codeOf(call(portalRouter.requests.progress, { id }, w.portal)));
    expect((await requests(w.tenantId))[0]!.status).toBe("quoted");
  });

  test("home: the company's requests and quotations, quotations only as SAP proves them; pins", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(42, w.stranger.cardCode)];
    const mine = await makeQuotation(w.tenantId, { b1DocEntry: 41, cardCode: w.card, fromPortal: true });
    await makeQuotation(w.tenantId, { b1DocEntry: 42, cardCode: w.card });
    const declined = await makeRequest(w.tenantId, { cardCode: w.card, status: "declined" });
    const { id: draft } = await newRequest(w);
    const home = await call(portalRouter.home.overview, undefined, w.portal);
    expect(home.inquiries.map((i) => [i.id, i.stepView.key, i.answer])).toEqual([[mine.id, "quoted", true], [draft, "draft", false]]);
    expect(home.inquiries[0]).toMatchObject({ docEntry: 41, docNum: 1041, total: 240, currency: "EUR" });
    expect(home.figures).toEqual({ needAnswer: 1, sent: 0, withSupplier: 0, inDelivery: 0 });
    // A finished one shows when pinned; another company's cannot be pinned.
    await call(portalRouter.home.pin, { id: declined.id, pinned: true }, w.portal);
    expect((await call(portalRouter.home.overview, undefined, w.portal)).inquiries[0]).toMatchObject({ id: declined.id, pinned: true, stepView: { key: "declined" } });
    expect(await codeOf(call(portalRouter.home.pin, { id: draft, pinned: true }, w.strangerCtx))).toBe("NOT_FOUND");
  });
});

describe("home", () => {
  test("overview: open requests and quotations with their status or step and figures, fenced, finished ones only when pinned", async () => {
    const w = await world();
    const mine = { fromPortal: true, cardCode: w.card };
    const q = async (name: string, o: Parameters<typeof makeQuotation>[1]) => [name, (await makeQuotation(w.tenantId, o)).id] as const;
    const r = async (name: string, o: Parameters<typeof makeRequest>[1]) => [name, (await makeRequest(w.tenantId, o)).id] as const;
    agent.store.Quotations = [701, 702, 703, 704].map((d) => sapDoc(d, w.card));
    const ids = Object.fromEntries(await Promise.all([
      r("draft", { cardCode: w.card, status: "draft" }), r("sent", { cardCode: w.card }), r("declined", { cardCode: w.card, status: "declined" }),
      q("answer", { ...mine, b1DocEntry: 701 }), q("accepted", { cardCode: w.card, b1DocEntry: 702, step: "accepted" }),
      q("ordered", { cardCode: w.card, b1DocEntry: 703, step: "ordered" }), q("invoiced", { cardCode: w.card, b1DocEntry: 704, step: "invoiced" }),
      r("elsewhere", { cardCode: w.stranger.cardCode }),
    ]));
    await db.update(quotation).set({ sapStepAt: "2026-11-01" }).where(eq(quotation.id, ids.ordered!));
    const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)![0];

    const o = await call(portalRouter.home.overview, undefined, w.portal);
    expect(o.figures).toEqual({ needAnswer: 1, sent: 1, withSupplier: 1, inDelivery: 1 });
    expect(o.inquiries.map((r) => name(r.id)).sort()).toEqual(["accepted", "answer", "draft", "ordered", "sent"]);
    expect(name(o.inquiries[0]!.id)).toBe("answer");
    expect(o.inquiries.find((r) => r.id === ids.answer)).toMatchObject({ stepView: { key: "quoted" }, answer: true, total: 240, pinned: false });
    // Each tile opens the list on the same filters it counts.
    const listed = async (filter: { field: string; op: "eq" | "in"; value: string | string[] }[]) =>
      (await call(portalRouter.quotations.rows, { query: { ...Q.query, filter } }, w.portal)).rows.map((r) => name(String(r.QuotationId))).sort();
    expect(await listed([{ field: "Step", op: "eq", value: "quoted" }, { field: "FromPortal", op: "eq", value: "yes" }])).toEqual(["answer"]);
    expect((await call(portalRouter.requests.rows, { query: { ...Q.query, filter: [{ field: "Status", op: "eq", value: "submitted" }] } }, w.portal))
      .rows.map((x) => name(x.Key))).toEqual(["sent"]);
    expect(await listed([{ field: "Step", op: "in", value: ["accepted", "reclamation"] }])).toEqual(["accepted"]);
    expect(await listed([{ field: "Step", op: "in", value: ["ordered", "in_production", "delivered"] }])).toEqual(["ordered"]);
    expect(o.inquiries.find((r) => r.id === ids.ordered)!.at).toStartWith("2026-11-01");

    // A pin is the user's own and keeps a finished quotation on top.
    await call(portalRouter.home.pin, { id: ids.invoiced!, pinned: true }, w.portal);
    const pinned = await call(portalRouter.home.overview, undefined, w.portal);
    expect(pinned.inquiries[0]).toMatchObject({ id: ids.invoiced, pinned: true, stepView: { key: "invoiced" } });
    expect(pinned.figures).toEqual(o.figures);
    await call(portalRouter.home.pin, { id: ids.invoiced!, pinned: false }, w.portal);
    expect((await call(portalRouter.home.overview, undefined, w.portal)).inquiries.map((r) => r.id)).not.toContain(ids.invoiced);
    expect(await codeOf(call(portalRouter.home.pin, { id: ids.elsewhere!, pinned: true }, w.portal))).toBe("NOT_FOUND");

    // A down agent costs the quotations, never the requests.
    await db.execute(sql`update sap_connection set agent_url = 'http://127.0.0.1:9' where tenant_id = ${w.tenantId}`);
    const down = await call(portalRouter.home.overview, undefined, w.portal);
    expect(down).toMatchObject({ sapUnavailable: true });
    expect(down.inquiries.map((r) => name(r.id)).sort()).toEqual(["draft", "sent"]);
  });

  test("overview: a pins row holding garbage or a deleted quotation is ignored", async () => {
    const w = await world();
    await db.insert(uiUserState).values({ tenantId: w.tenantId, userId: w.clientId, key: "portal:homePins", value: ["not-a-uuid", 5, crypto.randomUUID()] });
    expect((await call(portalRouter.home.overview, undefined, w.portal)).inquiries).toEqual([]);
  });

  test("progress: the furthest SAP document moves the company's posted quotations, with the customer's bell, in the agent's company only", async () => {
    const w = await world();
    const here = await makeQuotation(w.tenantId, { cardCode: w.card, b1DocEntry: 501 });
    const there = await makeQuotation(w.tenantId, { cardCode: w.card, b1DocEntry: 502, b1Company: "OTHER" });
    agent.store.Quotations = [501, 502].map((d) => sapDoc(d, w.card));
    const line = (BaseEntry: number) => ({ LineNum: 0, BaseType: 23, BaseEntry, BaseLine: 0 });
    agent.store.Orders = [
      { DocEntry: 610, DocNum: 610, DocDate: "2026-11-01", CardCode: w.card, DocumentLines: [line(501)] },
      { DocEntry: 611, DocNum: 611, DocDate: "2026-11-01", CardCode: w.card, DocumentLines: [line(502)] },
    ];
    expect(await call(portalRouter.home.progress, undefined, w.portal)).toEqual({ changed: true });
    const step = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
    expect(await step(here.id)).toMatchObject({ step: "ordered", sapStepAt: "2026-11-01" });
    expect((await step(there.id)).step).toBe("quoted");
    const moved = await db.select().from(quotationEvent).where(and(eq(quotationEvent.quotationId, here.id), eq(quotationEvent.kind, "moved")));
    expect(moved).toMatchObject([{ actorUserId: null, payload: { to: "ordered", from: "quoted", by: "sap", entity: "Orders", docEntry: 610 } }]);
    await notificationsSettled();
    expect(await call(portalRouter.notifications.list, undefined, w.portal)).toMatchObject([{ type: "quotation.client.order" }]);
    expect(await call(portalRouter.home.progress, undefined, w.portal)).toEqual({ changed: false });
  });


});

describe("licenses", () => {
  test("configured products need the Configurator; requests do not", async () => {
    const w = await world();
    await setTestLicense(w.tenantId, { configuratorSince: null });
    const { id } = await newRequest(w);
    expect(await codeOf(call(portalRouter.requests.get, { id }, w.portal))).toBe("OK");
    expect(await codeOf(configureNew(w, id, await updatedAtOf(w, id)))).toBe("FORBIDDEN");
    expect(await codeOf(call(portalRouter.models.list, undefined, w.portal))).toBe("FORBIDDEN");
  });

  test("configure offers published models only", async () => {
    const w = await world();
    await db.update(configModel).set({ portal: false }).where(eq(configModel.id, w.model.id));
    expect(await call(portalRouter.models.list, undefined, w.portal)).toEqual([]);
    const { id } = await newRequest(w);
    expect(await codeOf(configureNew(w, id, await updatedAtOf(w, id)))).toBe("NOT_FOUND");
  });
});

describe("the home's figures", () => {
  test("by step: the customer's to answer, the supplier's, on their way; the requests sent", () => {
    const r = (Step: string, fromPortal = true) => ({ Step, fromPortal });
    expect(figuresOf([
      r("quoted"), r("quoted", false), r("accepted"), r("reclamation"), r("ordered"), r("delivered"), r("invoiced"), r("declined"),
    ], 2)).toEqual({ needAnswer: 1, sent: 2, withSupplier: 2, inDelivery: 2 });
  });
});
