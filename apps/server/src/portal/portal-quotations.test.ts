import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, configModel, configuration, quotation, quotationEvent, uiUserState } from "@confire/db";
import type { B1EntitySchema, B1Field } from "@confire/b1";
import { portalRouter } from "./orpc/router.ts";
import { quotationsRouter } from "../quotations/router.ts";
import { router } from "../orpc/router.ts";
import { figuresOf } from "./orpc/home.ts";
import { savePortalSettings } from "./settings.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { enterFixed } from "../lifecycle/lifecycle.ts";
import { t } from "../platform/i18n/index.ts";
import {
  call, insertSeat, makeConfiguration, makePortalSeat, makePortalUser, makeQuotation, makeTenant, makeUser, seedCache, setTestLicense,
  tenantHeaders, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// The portal's quotations (quotations spec §5.7, configure-lines spec §5.8): the company's drafts and every SAP
// quotation of its CardCode, one fence — a draft by its locked CardCode, a posted one by a live SAP read —, drafting
// DocumentLines from ordered-before items and published models' configured lines, a submit checked at the trust
// boundary, and the answer to a quotation the customer made, once quoted.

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

/** A private draft of the company with `lines`, read back for its `updatedAt`. */
async function draftWith(w: World, lines: Record<string, unknown>[]) {
  const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
  const v = await call(portalRouter.quotations.get, { id }, w.portal);
  const { updatedAt } = await call(portalRouter.quotations.patch, { id, lines: lines as never, expectUpdatedAt: new Date(v.updatedAt!) }, w.portal);
  return { id, updatedAt };
}
/** Configure on a draft: a new line of the world's model, configured alone. */
const configureNew = async (w: World, id: string, expectUpdatedAt: Date) =>
  call(portalRouter.quotations.configure, { id, expectUpdatedAt, modelId: w.model.id }, w.portal);
const updatedAtOf = async (w: World, id: string) => new Date((await call(portalRouter.quotations.get, { id }, w.portal)).updatedAt!);

const sides = (tenantId: string) => db.select().from(quotation).where(eq(quotation.tenantId, tenantId));
const events = async (id: string) => (await db.select().from(quotationEvent).where(eq(quotationEvent.quotationId, id))
  .orderBy(asc(quotationEvent.at))).map((e) => e.kind === "moved" ? `→${(e.payload as { to: string }).to}` : e.kind);

describe("the fence", () => {
  test("another company's SAP quotation is not found", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.stranger.cardCode)];
    expect(await codeOf(call(portalRouter.quotations.get, { docEntry: 41 }, w.portal))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.timeline.comment, { docEntry: 41, note: "Hello" }, w.portal))).toBe("NOT_FOUND");
    expect(await sides(w.tenantId)).toHaveLength(0);
    // Its side, once staff made one, is no different: SAP says whose it is, never the side's list fields.
    const side = await makeQuotation(w.tenantId, { b1DocEntry: 41, cardCode: w.card });
    expect(await codeOf(call(portalRouter.quotations.get, { id: side.id }, w.portal))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.timeline.list, { id: side.id }, w.portal))).toBe("NOT_FOUND");
    // Posted in another SAP company than the agent serves now: its DocEntry names a stranger's document here.
    agent.store.Quotations.push(sapDoc(44, w.card));
    const elsewhere = await makeQuotation(w.tenantId, { b1DocEntry: 44, b1Company: "OTHER", cardCode: w.card });
    expect(await codeOf(call(portalRouter.quotations.get, { id: elsewhere.id }, w.portal))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.answer, { id: elsewhere.id, accept: true }, w.portal))).toBe("NOT_FOUND");
  });

  test("a staff draft, another company's draft and a private one stay where they belong", async () => {
    const w = await world();
    const staffDraft = await makeQuotation(w.tenantId, { cardCode: w.card });
    expect(await codeOf(call(portalRouter.quotations.get, { id: staffDraft.id }, w.portal))).toBe("NOT_FOUND");
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    expect(await codeOf(call(portalRouter.quotations.get, { id }, w.strangerCtx))).toBe("NOT_FOUND");
    expect(await codeOf(call(portalRouter.quotations.remove, { id }, w.strangerCtx))).toBe("NOT_FOUND");
    // Staff never see a customer's unsent draft.
    expect(await codeOf(call(quotationsRouter.get, { id }, w.staff))).toBe("NOT_FOUND");
    const listed = await call(portalRouter.quotations.rows, Q, w.strangerCtx);
    expect(listed.rows.map((r) => r.QuotationId)).not.toContain(id);
  });

  test("a viewer reads and comments, never writes", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const viewer = await makePortalUser();
    await insertSeat(w.tenantId, w.card, viewer.userId, "viewer");
    const as = { context: { headers: tenantHeaders(w.slug, viewer.cookie) } };
    expect(await codeOf(call(portalRouter.quotations.get, { id }, as))).toBe("OK");
    expect(await codeOf(call(portalRouter.quotations.create, undefined, as))).toBe("FORBIDDEN");
    expect(await codeOf(call(portalRouter.quotations.submit, { id, expectUpdatedAt: new Date() }, as))).toBe("FORBIDDEN");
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

describe("drafting and submitting", () => {
  test("the server builds the header: the seat's company and its BP's sales employee; the customer edits its reference and comments", async () => {
    const w = await world();
    agent.store.BusinessPartners = [{ CardCode: w.card, CardName: "Kunde AG (SAP)", SalesPersonCode: 7 }];
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const v = await call(portalRouter.quotations.get, { id }, w.portal);
    expect(v.header).toMatchObject({ CardCode: w.card, CardName: w.company.cardName, SalesPersonCode: 7 });
    expect(v).toMatchObject({ posted: false, clientPrivate: true, canEdit: true, canSubmit: true });
    const at = new Date(v.updatedAt!);
    expect(await codeOf(call(portalRouter.quotations.patch, { id, header: { CardCode: "C9" } as never, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalRouter.quotations.patch, { id, header: { SalesPersonCode: 1 } as never, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    await call(portalRouter.quotations.patch, { id, header: { NumAtCard: "PO-8812" }, expectUpdatedAt: at }, w.portal);
    expect((await call(portalRouter.quotations.get, { id }, w.portal)).header).toMatchObject({ NumAtCard: "PO-8812", CardCode: w.card });
  });

  test("submit refuses an item the company never ordered", async () => {
    const w = await world();
    ordered(w.card, "BI-120");
    const d = await draftWith(w, [ITEM("BI-120"), ITEM("XZ-9")]);
    const e = await messageOf(call(portalRouter.quotations.submit, { id: d.id, expectUpdatedAt: d.updatedAt }, w.portal));
    expect(e).toContain("XZ-9");
    expect(e).not.toContain("BI-120");
    expect((await sides(w.tenantId))[0]!.clientPrivate).toBe(true);
  });

  test("submit refuses another company's item", async () => {
    const w = await world();
    ordered(w.stranger.cardCode, "XZ-9");
    const d = await draftWith(w, [ITEM("XZ-9")]);
    expect(await messageOf(call(portalRouter.quotations.submit, { id: d.id, expectUpdatedAt: d.updatedAt }, w.portal))).toContain("XZ-9");
    // The list the customer picks from is its own company's.
    expect(await call(portalRouter.orderedBefore, undefined, w.portal)).toEqual([]);
    expect((await call(portalRouter.orderedBefore, undefined, w.strangerCtx)).map((i) => i.ItemCode)).toEqual(["XZ-9"]);
  });

  test("its own draft shows the customer all it wrote; once sent it keeps its own words, staff's stay home unless shown", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const v = await call(portalRouter.quotations.get, { id }, w.portal);
    const { updatedAt } = await call(portalRouter.quotations.patch, {
      id, header: { Comments: "Deliver by March" }, lines: [ITEM("BI-120")], expectUpdatedAt: new Date(v.updatedAt!),
    }, w.portal);
    expect((await call(portalRouter.quotations.get, { id }, w.portal)).header.Comments).toBe("Deliver by March");
    ordered(w.card, "BI-120");
    await call(portalRouter.quotations.submit, { id, expectUpdatedAt: updatedAt }, w.portal);
    // Sent, not the customer's to edit: still its own comments (Settings → Portal does not show Comments).
    expect((await call(portalRouter.quotations.get, { id }, w.portal)).header.Comments).toBe("Deliver by March");
    // Staff's remarks (written as the create form would post them).
    await db.update(quotation).set({ draft: sql`jsonb_set(${quotation.draft}, '{header,Comments}', '"Margin is thin"')` }).where(eq(quotation.id, id));
    // Staff's words in the remarks stay home unless the supplier shows Comments: the customer reads what it sent.
    expect((await call(portalRouter.quotations.get, { id }, w.portal)).header.Comments).toBe("Deliver by March");
    await savePortalSettings(w.tenantId, { docFields: { Quotations: { header: ["Comments"], lines: [] } } });
    expect((await call(portalRouter.quotations.get, { id }, w.portal)).header.Comments).toBe("Margin is thin");
  });

  test("a customer's save keeps its configured line and refuses what it may not write", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const r = await configureNew(w, id, await updatedAtOf(w, id));
    const C = r.configId;
    const tagged = { ItemCode: "CFG", Quantity: 3, U_CF_Config: C };
    for (const bad of [{ ...tagged, UnitPrice: 1 }, { ...tagged, U_CF_CalcPrice: 1 }, { ...tagged, U_CF_ItemCode: "MINE" }, { ...tagged, TaxCode: "X" }])
      expect(await codeOf(call(portalRouter.quotations.patch, { id, lines: [bad] as never, expectUpdatedAt: r.updatedAt }, w.portal))).toBe("BAD_REQUEST");
    await db.update(configuration).set({ candidates: [{ assignment: {}, perBatch: [] }], calculatedAt: new Date() }).where(eq(configuration.id, C));
    await call(portalRouter.quotations.patch, { id, lines: [tagged], expectUpdatedAt: r.updatedAt }, w.portal);
    const [row] = await db.select().from(configuration).where(eq(configuration.id, C));
    expect(row!.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 3 }]);
    expect([row!.candidates, row!.calculatedAt]).toEqual([[], null]);
  });

  test("a customer cannot name another quotation's configuration", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const other = await call(portalRouter.quotations.create, undefined, w.portal);
    const theirs = await configureNew(w, other.id, await updatedAtOf(w, other.id));
    const { configId: loose } = await makeConfiguration(w.tenantId, w.model.id);
    for (const C of [theirs.configId, loose])
      expect(await codeOf(call(portalRouter.quotations.patch, {
        id, lines: [{ ItemCode: "CFG", Quantity: 1, U_CF_Config: C }], expectUpdatedAt: await updatedAtOf(w, id),
      }, w.portal))).toBe("BAD_REQUEST");
    // nor reach one with no quotation through its configuration page
    expect(await codeOf(call(portalRouter.blocks.get, { id: loose }, w.portal))).toBe("NOT_FOUND");
  });

  test("submit refuses a quote item outside a configuration and an item never ordered", async () => {
    const w = await world();
    ordered(w.card, "BI-120");
    const loose = await draftWith(w, [ITEM("BI-120"), { ItemCode: "CFG", Quantity: 1 }]);
    expect(await messageOf(call(portalRouter.quotations.submit, { id: loose.id, expectUpdatedAt: loose.updatedAt }, w.portal))).toContain("CFG");
    const never = await draftWith(w, [ITEM("XZ-9")]);
    expect(await messageOf(call(portalRouter.quotations.submit, { id: never.id, expectUpdatedAt: never.updatedAt }, w.portal))).toContain("XZ-9");
  });

  test("an indicative model's lines read priced, another's not", async () => {
    for (const pricing of ["indicative", "request"] as const) {
      const w = await world({ pricing });
      const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
      const r = await configureNew(w, id, await updatedAtOf(w, id));
      await call(portalRouter.blocks.calculate, { id: r.configId, set: { material: "steel" } }, w.portal);
      const lines = (await call(portalRouter.quotations.get, { id }, w.portal)).lines;
      expect(lines[0]).toMatchObject({ ItemCode: "CFG", U_CF_Config: r.configId });
      if (pricing === "indicative") expect(lines[0]!.UnitPrice).toBeGreaterThan(0);
      else expect(lines[0]!.UnitPrice).toBeUndefined();
      // alternatives for the extra quantities (100, 500) when priced; the calculated price never shows
      expect(lines.length).toBe(pricing === "indicative" ? 3 : 1);
      expect(lines.every((l) => l.U_CF_CalcPrice === undefined)).toBe(true);
    }
  });

  test("a recalculation on the customer's turn moves the draft's stamp, so a submit from the old page is refused; staff's does not", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const { configId } = await configureNew(w, id, await updatedAtOf(w, id));
    await call(portalRouter.blocks.calculate, { id: configId, set: { material: "steel" } }, w.portal);
    const page = new Date((await call(portalRouter.quotations.get, { id }, w.portal)).updatedAt!);
    const stale = () => db.update(configuration).set({ candidates: [], selection: null, calculatedAt: null }).where(eq(configuration.id, configId));
    const stamp = async () => (await db.select({ at: quotation.updatedAt }).from(quotation).where(eq(quotation.id, id)))[0]!.at.getTime();
    await stale();
    await call(portalRouter.blocks.get, { id: configId }, w.portal); // recalculates: the prices may have moved
    expect(await stamp()).not.toBe(page.getTime());
    expect(await codeOf(call(portalRouter.quotations.submit, { id, expectUpdatedAt: page }, w.portal))).toBe("CONFLICT");
    await call(portalRouter.quotations.submit, { id, expectUpdatedAt: new Date((await call(portalRouter.quotations.get, { id }, w.portal)).updatedAt!) }, w.portal);
    // Staff's turn: a staff open recalculates without stamping, and the customer may still take it back.
    const sent = await stamp();
    await stale();
    await call(quotationsRouter.get, { id }, w.staff);
    await call(router.configs.get, { id: configId }, w.staff);
    expect((await db.select({ at: configuration.calculatedAt }).from(configuration).where(eq(configuration.id, configId)))[0]!.at).not.toBeNull();
    expect(await stamp()).toBe(sent);
    await call(portalRouter.quotations.withdraw, { id }, w.portal);
  });

  test("a list query SAP cannot run is the caller's error, not an outage", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card)];
    expect(await codeOf(call(portalRouter.quotations.rows, { query: { ...Q.query, filter: [{ field: "Nope", op: "eq", value: "x" }] } }, w.portal)))
      .toBe("BAD_REQUEST");
  });

  test("submit refuses an empty draft and an uncalculated configuration, naming it", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    const at = new Date((await call(portalRouter.quotations.get, { id }, w.portal)).updatedAt!);
    expect(await codeOf(call(portalRouter.quotations.submit, { id, expectUpdatedAt: at }, w.portal))).toBe("BAD_REQUEST");
    const b = await configureNew(w, id, at);
    expect(await messageOf(call(portalRouter.quotations.submit, { id, expectUpdatedAt: b.updatedAt }, w.portal))).toContain(TEST_MODEL.name);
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

    const v = await call(portalRouter.quotations.get, { id: d.id }, w.portal);
    // A customer reads no price on a plain line; an indicative model's line shows its configuration's.
    expect(v.lines[0]).toEqual(ITEM("BI-120"));
    expect(v.lines[1]).toMatchObject({ ItemCode: "CFG", U_CF_Config: configId });
    expect(v.lines[1]!.UnitPrice).toBeGreaterThan(0);
    await call(portalRouter.quotations.submit, { id: d.id, expectUpdatedAt: new Date(v.updatedAt!) }, w.portal);
    // Staff read the stored lines, no price: the create form prices them off the configuration.
    const staffLines = (await call(quotationsRouter.get, { id: d.id }, w.staff)).lines;
    expect(staffLines).toEqual([ITEM("BI-120"), { ItemCode: "CFG", Quantity: 1, U_CF_Config: configId }]);
    const [submitted] = await db.select().from(quotationEvent).where(and(eq(quotationEvent.quotationId, d.id), eq(quotationEvent.kind, "submitted")));
    expect(submitted!.payload).toMatchObject({ prices: { [configId]: [{ batchQty: 1 }, { batchQty: 100 }, { batchQty: 500 }] }, inputs: { [configId]: { entries: { material: "steel" } } } });

    // Sent: staff's now, nobody's to edit in the portal; the configuration shows the figures the customer sent.
    expect(await codeOf(call(portalRouter.blocks.calculate, { id: configId, set: { material: "alu" } }, w.portal))).toBe("CONFLICT");
    const after = await call(portalRouter.blocks.get, { id: configId }, w.portal);
    expect(after).toMatchObject({ canEdit: false });
    expect(after.prices?.map((p) => p.batchQty)).toEqual([1, 100, 500]);
    expect((await call(portalRouter.quotations.get, { id: d.id }, w.portal))).toMatchObject({ canWithdraw: true });

    // The timeline: the customer never reads the frozen inputs.
    const tl = await call(portalRouter.quotations.timeline.list, { id: d.id }, w.portal);
    expect(JSON.stringify(tl.events.find((e) => e.kind === "submitted")!.payload)).not.toContain("inputs");

    await call(portalRouter.quotations.withdraw, { id: d.id }, w.portal);
    expect(await codeOf(call(quotationsRouter.get, { id: d.id }, w.staff))).toBe("NOT_FOUND");
    expect(await events(d.id)).toEqual(["created", "submitted", "withdrawn"]);
    // Private again: the customer's own to delete.
    await call(portalRouter.quotations.remove, { id: d.id }, w.portal);
    expect(await sides(w.tenantId)).toHaveLength(0);
  });

  test("a configuration's raw problem stays home: staff's words never reach the customer", async () => {
    const w = await world();
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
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

describe("posted quotations", () => {
  test("a quotation the customer made is accepted or declined once quoted; a staff-made one is not answered here", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(45, w.card)];
    const staffMade = await makeQuotation(w.tenantId, { fromPortal: false, cardCode: w.card, b1DocEntry: 45, step: "quoted" });
    expect((await call(portalRouter.quotations.get, { id: staffMade.id }, w.portal)).moves).toEqual([]);
    expect(await codeOf(call(portalRouter.quotations.answer, { id: staffMade.id, accept: true }, w.portal))).toBe("CONFLICT");

    const { id } = await makeQuotation(w.tenantId, { fromPortal: true, cardCode: w.card, b1DocEntry: 41, step: "quoted" });
    const v = await call(portalRouter.quotations.get, { id }, w.portal);
    expect(v).toMatchObject({ posted: true, docEntry: 41, step: "quoted", moves: ["accepted", "declined"] });
    // SAP's prices once posted; Comments stays home unless the supplier shows it.
    expect(v.lines[0]).toMatchObject({ ItemCode: "BI-120", UnitPrice: 1.2, LineTotal: 240 });
    expect(v.header.Comments).toBeUndefined();
    expect(await call(portalRouter.quotations.answer, { id, accept: true, note: "Go" }, w.portal)).toEqual({ step: "accepted" });
    expect((await sides(w.tenantId)).find((x) => x.id === id)!.step).toBe("accepted");
    // Accepting is final.
    expect(await codeOf(call(portalRouter.quotations.answer, { id, accept: false }, w.portal))).toBe("CONFLICT");
  });

  test("a SAP-made quotation: listed with the company's drafts, never answered, its side made by a comment", async () => {
    const w = await world();
    await savePortalSettings(w.tenantId, { docFields: { Quotations: { header: ["Comments"], lines: ["ItemCode", "Quantity"] } } });
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(42, w.stranger.cardCode), sapDoc(43, w.card)];
    const { id: draft } = await call(portalRouter.quotations.create, undefined, w.portal);
    const page = await call(portalRouter.quotations.rows, Q, w.portal);
    expect(page.rows.map((r) => [r.Key, r.Step])).toEqual([[draft, "draft"], ["41", null], ["43", null]]);
    // Nothing is created by a read.
    expect(await sides(w.tenantId)).toHaveLength(1);

    const v = await call(portalRouter.quotations.get, { docEntry: 43 }, w.portal);
    expect(v).toMatchObject({ id: null, posted: true, moves: [], header: { Comments: "Margin is thin, push the steel" } });
    // The supplier shows no price: none leaves.
    expect(v.lines[0]).toEqual({ LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 });

    await call(portalRouter.quotations.timeline.comment, { docEntry: 43, note: "Cheaper please" }, w.portal);
    const side = (await sides(w.tenantId)).find((s) => s.b1DocEntry === 43)!;
    expect(side).toMatchObject({ step: "quoted", clientPrivate: false, fromPortal: false });
    expect(await events(side.id)).toEqual(["created", "comment"]);

    // A step filter lists the company's quotations Confire has a side of, posted ones proven by SAP.
    await makeQuotation(w.tenantId, { b1DocEntry: 42, cardCode: w.card });
    const quoted = await call(portalRouter.quotations.rows, { query: { ...Q.query, filter: [{ field: "Step", op: "eq", value: "quoted" }] } }, w.portal);
    expect(quoted.rows.map((r) => r.Key)).toEqual(["43"]);
  });

  test("home: the company's quotations with their step, posted ones only as SAP proves them; pins", async () => {
    const w = await world();
    agent.store.Quotations = [sapDoc(41, w.card), sapDoc(42, w.stranger.cardCode)];
    const mine = await makeQuotation(w.tenantId, { b1DocEntry: 41, cardCode: w.card, fromPortal: true });
    await makeQuotation(w.tenantId, { b1DocEntry: 42, cardCode: w.card });
    const declined = await makeQuotation(w.tenantId, { fromPortal: true, cardCode: w.card, step: "declined" });
    const { id: draft } = await call(portalRouter.quotations.create, undefined, w.portal);
    const home = await call(portalRouter.home.overview, undefined, w.portal);
    expect(home.inquiries.map((i) => [i.id, i.stepView.key, i.answer])).toEqual([[mine.id, "quoted", true], [draft, "draft", false]]);
    expect(home.inquiries[0]).toMatchObject({ docEntry: 41, docNum: 1041, total: 240, currency: "EUR" });
    expect(home.figures).toEqual({ needAnswer: 1, withSupplier: 0, inDelivery: 0 });
    // A finished one shows when pinned; another company's cannot be pinned.
    await call(portalRouter.home.pin, { id: declined.id, pinned: true }, w.portal);
    expect((await call(portalRouter.home.overview, undefined, w.portal)).inquiries[0]).toMatchObject({ id: declined.id, pinned: true, stepView: { key: "declined" } });
    expect(await codeOf(call(portalRouter.home.pin, { id: draft, pinned: true }, w.strangerCtx))).toBe("NOT_FOUND");
  });
});

describe("home", () => {
  test("overview: open quotations with their step and figures, fenced, finished ones only when pinned", async () => {
    const w = await world();
    const mine = { fromPortal: true, cardCode: w.card };
    const q = async (name: string, o: Parameters<typeof makeQuotation>[1]) => [name, (await makeQuotation(w.tenantId, o)).id] as const;
    agent.store.Quotations = [701, 702, 703, 704].map((d) => sapDoc(d, w.card));
    const ids = Object.fromEntries(await Promise.all([
      q("draft", { ...mine, clientPrivate: true }), q("sent", mine), q("declined", { ...mine, step: "declined" }),
      q("answer", { ...mine, b1DocEntry: 701 }), q("accepted", { cardCode: w.card, b1DocEntry: 702, step: "accepted" }),
      q("ordered", { cardCode: w.card, b1DocEntry: 703, step: "ordered" }), q("invoiced", { cardCode: w.card, b1DocEntry: 704, step: "invoiced" }),
      q("elsewhere", { fromPortal: true, cardCode: w.stranger.cardCode }),
    ]));
    await db.update(quotation).set({ sapStepAt: "2026-11-01" }).where(eq(quotation.id, ids.ordered!));
    const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)![0];

    const o = await call(portalRouter.home.overview, undefined, w.portal);
    expect(o.figures).toEqual({ needAnswer: 1, withSupplier: 2, inDelivery: 1 });
    expect(o.inquiries.map((r) => name(r.id)).sort()).toEqual(["accepted", "answer", "draft", "ordered", "sent"]);
    expect(name(o.inquiries[0]!.id)).toBe("answer");
    expect(o.inquiries.find((r) => r.id === ids.answer)).toMatchObject({ stepView: { key: "quoted" }, answer: true, total: 240, pinned: false });
    // Each tile opens the list on the same filters it counts.
    const listed = async (filter: { field: string; op: "eq" | "in"; value: string | string[] }[]) =>
      (await call(portalRouter.quotations.rows, { query: { ...Q.query, filter } }, w.portal)).rows.map((r) => name(String(r.QuotationId))).sort();
    expect(await listed([{ field: "Step", op: "eq", value: "quoted" }, { field: "FromPortal", op: "eq", value: "yes" }])).toEqual(["answer"]);
    expect(await listed([{ field: "Step", op: "in", value: ["draft", "accepted", "reclamation"] }, { field: "Private", op: "eq", value: "no" }]))
      .toEqual(["accepted", "sent"]);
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

    // A down agent costs the posted ones, never the drafts.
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

  test("quotations.progress: one quotation's SAP step, fenced", async () => {
    const w = await world();
    const a = await makeQuotation(w.tenantId, { cardCode: w.card, b1DocEntry: 521 });
    const b = await makeQuotation(w.tenantId, { cardCode: w.card, b1DocEntry: 522 });
    agent.store.Quotations = [sapDoc(521, w.card), sapDoc(522, w.stranger.cardCode)];
    agent.store.Orders = [521, 522].map((q, i) => ({
      DocEntry: 620 + i, DocNum: 620 + i, DocDate: "2026-11-03", CardCode: w.card, DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: q, BaseLine: 0 }],
    }));
    expect(await call(portalRouter.quotations.progress, { id: a.id }, w.portal)).toEqual({ changed: true });
    expect(await call(portalRouter.quotations.progress, { docEntry: 521 }, w.portal)).toEqual({ changed: false });
    expect(await codeOf(call(portalRouter.quotations.progress, { id: b.id }, w.portal))).toBe("NOT_FOUND");
    expect((await db.select().from(quotation).where(eq(quotation.id, b.id)))[0]!.step).toBe("quoted");
  });
});

describe("licenses", () => {
  test("configured products need the Configurator; quotations do not", async () => {
    const w = await world();
    await setTestLicense(w.tenantId, { configuratorSince: null });
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    expect(await codeOf(call(portalRouter.quotations.get, { id }, w.portal))).toBe("OK");
    expect(await codeOf(configureNew(w, id, await updatedAtOf(w, id)))).toBe("FORBIDDEN");
    expect(await codeOf(call(portalRouter.models.list, undefined, w.portal))).toBe("FORBIDDEN");
  });

  test("configure offers published models only", async () => {
    const w = await world();
    await db.update(configModel).set({ portal: false }).where(eq(configModel.id, w.model.id));
    expect(await call(portalRouter.models.list, undefined, w.portal)).toEqual([]);
    const { id } = await call(portalRouter.quotations.create, undefined, w.portal);
    expect(await codeOf(configureNew(w, id, await updatedAtOf(w, id)))).toBe("NOT_FOUND");
  });
});

describe("the home's figures", () => {
  test("by step: the customer's to answer, the supplier's, on their way", () => {
    const r = (Step: string, o: { fromPortal?: boolean; clientPrivate?: boolean } = {}) =>
      ({ Step, fromPortal: o.fromPortal ?? true, clientPrivate: o.clientPrivate ?? false });
    expect(figuresOf([
      r("quoted"), r("quoted", { fromPortal: false }), r("draft"), r("draft", { clientPrivate: true }), r("accepted"), r("reclamation"),
      r("ordered"), r("delivered"), r("invoiced"), r("declined"),
    ])).toEqual({ needAnswer: 1, withSupplier: 3, inDelivery: 2 });
  });
});
