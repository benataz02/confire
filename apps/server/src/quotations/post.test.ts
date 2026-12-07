import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  db, configModel, configuration, DEFAULT_PRESETS, OWNER_ACCESS, quotation, quotationEvent, sapConnection, type ConfigCandidate, type DraftLine,
} from "@confire/db";
import { currentCommandId, postQuotation, quotationCommandId, updateQuotation } from "./post.ts";
import { addBlock, removeBlock } from "./drafts.ts";
import { storePreset } from "../access/sap-access.ts";
import { CONFIG_UDF, DEDUP_UDF } from "../configurator/config-quote.ts";
import { calculateProject } from "../configurator/config-project.ts";
import { move, quotedEvent, type Actor } from "../lifecycle/lifecycle.ts";
import { prepareWrite } from "../entities/entity-write.ts";
import { tenantConnector } from "../sap/b1.ts";
import { router } from "../orpc/router.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import {
  call, insertSeat, makeBlock, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders, TEST_ITEMS, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Posting a quotation to SAP and updating a reopened one (spec 2026-12-06-quotations-design.md §5.2, §5.3): the
// draft's plain lines as stored, each block expanded in place by buildQuoteLines and tagged U_CF_Config, the
// U_CF_Key check-then-create, and after a reopen a rewrite of the changed blocks alone (Review Focus 4).

type Line = Record<string, unknown>;
const ITEM = { kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra inox", Quantity: 200 } as const;
const NEW = { kind: "new", ItemDescription: "soporte a medida", Quantity: 50, code: "SOP-1" } as const;
const SCHEMA = {
  name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
  fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }],
} as never;
const failure = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({ Items: [{ ItemCode: "GEN-NEW" }] }); });
afterAll(async () => { await notificationsSettled(); agent.stop(); });

async function setup(o: { newItemCode?: string | null } = {}) {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  if (o.newItemCode !== null) await db.update(sapConnection).set({ newItemCode: o.newItemCode ?? "GEN-NEW" }).where(eq(sapConnection.tenantId, t.tenantId));
  const owner = await makeUser("owner", t.tenantId);
  const staff: Actor = { userId: owner.userId, side: "internal" };
  const [model] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "Cable", definition: TEST_MODEL }).returning();
  /** A draft for C1 with these plain lines; `block` appends a calculated block to it. */
  const draft = (lines: DraftLine[] = [], cardCode: string | null = "C1") =>
    makeQuotation(t.tenantId, { cardCode: cardCode ?? undefined, lines }).then((q) => q.id);
  const block = async (quotationId: string, name: string, batches = [100, 500]) => {
    const { configId } = await makeBlock(t.tenantId, quotationId, model!.id, { name, batches, entries: { material: "steel" }, tables: TEST_ITEMS });
    await calculateProject(t.tenantId, configId);
    return configId;
  };
  const post = async (id: string) => postQuotation(t.tenantId, staff.userId, { id, commandId: await currentCommandId(t.tenantId, id) });
  const update = async (id: string, edits: Omit<Parameters<typeof updateQuotation>[2], "id" | "commandId"> = {}) =>
    updateQuotation(t.tenantId, staff.userId, { id, commandId: await currentCommandId(t.tenantId, id), ...edits });
  const reopen = (id: string) => move(t.tenantId, id, "draft", staff);
  const row = async (id: string) => (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!;
  const doc = (docEntry: number) => agent.store.Quotations!.find((q) => q.DocEntry === docEntry)!;
  return { ...t, owner, staff, model: model!, draft, block, post, update, reopen, row, doc };
}

const creates = (key: string) => agent.calls.filter((c) => c.route === "/create" && c.body.entitySet === "Quotations"
  && (c.body.data as Line)[DEDUP_UDF] === key);
const lastUpdate = () => agent.calls.filter((c) => c.route === "/update" && c.body.entitySet === "Quotations").at(-1)!.body;

describe("posting a draft", () => {
  test("two posts of one draft at once make one SAP quotation: the later finds the first's and adopts it", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const key = await currentCommandId(s.tenantId, id);
    const [a, b] = await Promise.all([s.post(id), s.post(id)]);
    expect(creates(key)).toHaveLength(1);
    expect(a.docEntry).toBe(b.docEntry);
    expect((await s.row(id)).b1DocEntry).toBe(a.docEntry);
  });

  test("post expands blocks in place and tags them", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const a = await s.block(id, "Fagor");
    await db.update(quotation).set({ draft: { header: { CardCode: "C1", CardName: "Fagor" }, lines: [ITEM, { kind: "block", configId: a }, NEW] } })
      .where(eq(quotation.id, id));
    const key = await currentCommandId(s.tenantId, id);
    const posted = await s.post(id);

    const [sent] = creates(key);
    const body = sent!.body.data as Line;
    // SAP names the partner from CardCode; the draft's copy of the name is not sent
    expect(body.CardCode).toBe("C1");
    expect(body.CardName).toBeUndefined();
    expect((body.DocumentLines as Line[]).map((l) => [l.ItemCode, l.Quantity, l.LineType, l[CONFIG_UDF], l.U_CF_ItemCode])).toEqual([
      ["BI-120", 200, undefined, undefined, undefined],
      ["CFG", 100, undefined, a, "CABLE"],
      ["CFG", 500, "dlt_Alternative", a, "CABLE"],
      ["GEN-NEW", 50, undefined, undefined, "SOP-1"],
    ]);
    const r = await s.row(id);
    expect(r).toMatchObject({ step: "quoted", draft: null, b1DocEntry: posted.docEntry, b1Company: "SBODEMO", docNum: posted.docNum, cardCode: "C1" });
    expect(r.quotedAt).not.toBeNull();
    const [blockRow] = await db.select().from(configuration).where(eq(configuration.id, a));
    expect(blockRow!.selection).toEqual([{ candidateIdx: 0, batchQty: 100 }, { candidateIdx: 0, batchQty: 500 }]);
    expect(Number(blockRow!.quotedValue)).toBeGreaterThan(0);
    const [ev] = await db.select().from(quotationEvent).where(eq(quotationEvent.quotationId, id)).orderBy(quotationEvent.at).then((e) => e.slice(-1));
    expect(ev!.payload).toMatchObject({ to: "quoted", docEntry: posted.docEntry, mode: "created", company: "SBODEMO" });
  });

  test("a lost response is not a second quotation", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const key = await currentCommandId(s.tenantId, id);
    agent.lose.add("/create");
    expect(await failure(s.post(id))).toMatch(/^SERVICE_UNAVAILABLE/);
    expect((await s.row(id)).step).toBe("draft");
    const again = await s.post(id);
    expect(creates(key)).toHaveLength(1);
    expect(agent.store.Quotations!.filter((q) => q[DEDUP_UDF] === key).map((q) => q.DocEntry)).toEqual([again.docEntry]);
    expect(await s.row(id)).toMatchObject({ step: "quoted", b1DocEntry: again.docEntry });
  });

  test("no customer, no post; no generic item, no new-item line; a stale page is a conflict", async () => {
    const s = await setup({ newItemCode: null });
    const before = agent.calls.length;
    expect(await failure(s.post(await s.draft([ITEM], null)))).toBe("BAD_REQUEST: Customer is required before quoting");
    expect(await failure(s.post(await s.draft([ITEM, NEW])))).toMatch(/^BAD_REQUEST: .*new item/i);
    const id = await s.draft([ITEM]);
    expect(await failure(postQuotation(s.tenantId, s.staff.userId, { id, commandId: "0".repeat(64) }))).toMatch(/^CONFLICT/);
    expect(agent.calls.slice(before).some((c) => c.route === "/create")).toBe(false);
  });

  test("a block's refusal names it", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const a = await s.block(id, "Fagor");
    await db.update(configuration).set({ candidates: [], calculatedAt: null }).where(eq(configuration.id, a));
    expect(await failure(s.post(id))).toMatch(/^BAD_REQUEST: Fagor: /);
  });

  test("a customer cannot post, nor a stranger, nor staff without Quotations write access", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const key = await currentCommandId(s.tenantId, id);
    const stranger = await makeUser();
    const customer = await makeUser();
    await insertSeat(s.tenantId, "C1", customer.userId, "buyer");
    await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "read" } });
    const reader = await makeUser("member", s.tenantId);
    const before = agent.calls.length;
    for (const u of [stranger, customer, reader])
      expect(await failure(postQuotation(s.tenantId, u.userId, { id, commandId: key }))).toMatch(/^FORBIDDEN/);
    expect(agent.calls.length).toBe(before);
  });

  test("a draft edited while the payload was built is refused before SAP has anything", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    await s.block(id, "Fagor");
    const key = await currentCommandId(s.tenantId, id);
    // the block's item read is part of building the payload: a patchDraft lands meanwhile
    agent.hooks.before = async (route, body) => {
      if (route === "/entity-set" && body.entitySet === "Items") await db.update(quotation).set({ updatedAt: new Date() }).where(eq(quotation.id, id));
    };
    try {
      expect(await failure(postQuotation(s.tenantId, s.staff.userId, { id, commandId: key }))).toMatch(/^CONFLICT/);
    } finally {
      delete agent.hooks.before;
    }
    expect(creates(key)).toHaveLength(0);
    expect((await s.row(id)).step).toBe("draft");
  });

  test("a lost response is adopted even when the blocks no longer price", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const a = await s.block(id, "Fagor");
    agent.lose.add("/create");
    expect(await failure(s.post(id))).toMatch(/^SERVICE_UNAVAILABLE/);
    await db.delete(configModel).where(eq(configModel.id, s.model.id)); // the block cannot be priced any more
    const again = await s.post(id);
    expect(await s.row(id)).toMatchObject({ step: "quoted", b1DocEntry: again.docEntry });
    // nothing priced it, so nothing was frozen over its figures
    expect((await db.select().from(configuration).where(eq(configuration.id, a)))[0]!.quotedValue).toBeNull();
  });
});

describe("updating a reopened quotation", () => {
  /** Posted: line 0 the item, 1-2 block A (two batches), 3 block B (one). */
  async function posted() {
    const s = await setup();
    const id = await s.draft([ITEM]);
    const a = await s.block(id, "A");
    const b = await s.block(id, "B", [100]);
    const { docEntry } = await s.post(id);
    return { ...s, id, a, b, docEntry };
  }

  test("a reopened block rewrite keeps every other line", async () => {
    const s = await posted();
    expect(s.doc(s.docEntry).DocumentLines as Line[]).toHaveLength(4);
    const bLine = structuredClone((s.doc(s.docEntry).DocumentLines as Line[])[3]);
    await s.reopen(s.id);
    await db.update(configuration).set({ entries: { material: "alu" }, candidates: [], calculatedAt: null }).where(eq(configuration.id, s.a));
    await calculateProject(s.tenantId, s.a);

    expect(await s.update(s.id)).toEqual({ docEntry: s.docEntry, mode: "updated" });
    const sent = lastUpdate();
    expect(sent.replaceCollections).toBe(true);
    const lines = (sent.data as Line).DocumentLines as Line[];
    expect(lines.slice(0, 2)).toEqual([{ LineNum: 0 }, { LineNum: 3 }]);
    expect(lines.slice(2).map((l) => [l.LineNum, l.Quantity, l.LineType, l[CONFIG_UDF]])).toEqual([
      [undefined, 100, undefined, s.a], [undefined, 500, "dlt_Alternative", s.a],
    ]);
    const now = s.doc(s.docEntry).DocumentLines as Line[];
    expect(now.map((l) => [l.LineNum, l[CONFIG_UDF] ?? null])).toEqual([[0, null], [3, s.b], [4, s.a], [5, s.a]]);
    expect(now[1]).toEqual(bLine);
    expect((await s.row(s.id)).step).toBe("quoted");
    // In time order: a notification stamps its event's mailedTo, and an updated row moves to the heap's end.
    const quotes = await db.select().from(quotationEvent).where(eq(quotationEvent.quotationId, s.id)).orderBy(quotationEvent.at).then((e) => e.filter((x) => (x.payload as { to?: string } | null)?.to === "quoted"));
    expect(quotes.map((e) => (e.payload as { mode: string }).mode)).toEqual(["created", "updated"]);
    // A's change is a revision of A only
    const revised = await db.select().from(quotationEvent).where(eq(quotationEvent.quotationId, s.id)).then((e) => e.filter((x) => x.kind === "revised"));
    expect(revised.map((e) => e.configurationId)).toEqual([s.a]);
  });

  test("plain lines patched and added; a removed block's lines go, a line Confire cannot prove its own stays", async () => {
    const s = await posted();
    const stranger = crypto.randomUUID();
    (s.doc(s.docEntry).DocumentLines as Line[]).push({ LineNum: 7, ItemCode: "X", Quantity: 1, [CONFIG_UDF]: stranger });
    await s.reopen(s.id);
    await removeBlock(s.tenantId, s.id, s.staff, s.b);
    const edits = {
      header: { Comments: "rev 2" },
      lines: [{ lineNum: 0, Quantity: 300 }],
      add: [{ kind: "item" as const, ItemCode: "BI-200", ItemDescription: "Bisagra", Quantity: 5, UnitPrice: 2 }],
    };
    // Edits are made on a read: without its ETag they are refused, before SAP is asked anything.
    expect(await failure(s.update(s.id, edits))).toBe("BAD_REQUEST: Not accepted: etag");
    await s.update(s.id, {
      etag: s.doc(s.docEntry)["@odata.etag"] as string,
      header: { Comments: "rev 2" },
      lines: [{ lineNum: 0, Quantity: 300 }],
      add: [{ kind: "item", ItemCode: "BI-200", ItemDescription: "Bisagra", Quantity: 5, UnitPrice: 2 }],
    });
    const sent = lastUpdate().data as Line;
    expect(sent.Comments).toBe("rev 2");
    expect(sent.DocumentLines).toEqual([
      { LineNum: 0, Quantity: 300 }, { LineNum: 1 }, { LineNum: 2 }, { LineNum: 7 },
      { ItemCode: "BI-200", ItemDescription: "Bisagra", Quantity: 5, UnitPrice: 2 },
    ]);
    expect((s.doc(s.docEntry).DocumentLines as Line[]).map((l) => l.LineNum)).toEqual([0, 1, 2, 7, 8]);
    expect(await failure(s.reopen(s.id).then(() => s.update(s.id, { lines: [{ lineNum: 1, Quantity: 2 }] })))).toMatch(/^BAD_REQUEST/);
  });

  test("an edit in the SAP client meanwhile is a conflict", async () => {
    const s = await posted();
    await s.reopen(s.id);
    await db.update(configuration).set({ entries: { material: "alu" }, candidates: [], calculatedAt: null }).where(eq(configuration.id, s.a));
    await calculateProject(s.tenantId, s.a);
    agent.hooks.before = (route, body) => {
      if (route === "/update" && body.key === s.docEntry) s.doc(s.docEntry)["@odata.etag"] = 'W/"edited-in-sap"';
    };
    try {
      expect(await failure(s.update(s.id))).toMatch(/^CONFLICT/);
    } finally {
      delete agent.hooks.before;
    }
    expect((await s.row(s.id)).step).toBe("draft");
    expect((s.doc(s.docEntry).DocumentLines as Line[]).map((l) => l.LineNum)).toEqual([0, 1, 2, 3]);
  });

  test("an update made on an older read than SAP's is a conflict, before any write", async () => {
    const s = await posted();
    await s.reopen(s.id);
    const read = String(s.doc(s.docEntry)["@odata.etag"] ?? "");
    s.doc(s.docEntry)["@odata.etag"] = 'W/"edited-in-sap"';
    const writes = agent.calls.filter((c) => c.route === "/update").length;
    expect(await failure(s.update(s.id, { etag: read || 'W/"old"', lines: [{ lineNum: 0, Quantity: 7 }] }))).toMatch(/^CONFLICT/);
    expect(agent.calls.filter((c) => c.route === "/update").length).toBe(writes);
    expect((await s.row(s.id)).step).toBe("draft");
    // The read the page holds now: the update goes through.
    expect(await s.update(s.id, { etag: 'W/"edited-in-sap"', lines: [{ lineNum: 0, Quantity: 7 }] })).toMatchObject({ mode: "updated" });
  });

  test("a lost update answer is not a conflict on retry", async () => {
    const s = await posted();
    await s.reopen(s.id);
    await db.update(configuration).set({ entries: { material: "alu" }, candidates: [], calculatedAt: null }).where(eq(configuration.id, s.a));
    await calculateProject(s.tenantId, s.a);
    agent.lose.add("/update");
    expect(await failure(s.update(s.id))).toMatch(/^SERVICE_UNAVAILABLE/);
    const patches = agent.calls.filter((c) => c.route === "/update").length;
    expect(await s.update(s.id)).toEqual({ docEntry: s.docEntry, mode: "updated" });
    expect(agent.calls.filter((c) => c.route === "/update").length).toBe(patches);
    expect((await s.row(s.id)).step).toBe("quoted");
  });

  test("staff without Quotations write access cannot update, its recovery path included", async () => {
    const s = await posted();
    await s.reopen(s.id);
    agent.lose.add("/update");
    expect(await failure(s.update(s.id))).toMatch(/^SERVICE_UNAVAILABLE/); // landed in SAP: a retry would adopt it
    await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "read" } });
    const reader = await makeUser("member", s.tenantId);
    const commandId = await currentCommandId(s.tenantId, s.id);
    expect(await failure(updateQuotation(s.tenantId, reader.userId, { id: s.id, commandId }))).toMatch(/^FORBIDDEN/);
    expect((await s.row(s.id)).step).toBe("draft");
  });

  test("a block added to a reopened quotation is appended; every line before it comes back", async () => {
    const s = await posted();
    await s.reopen(s.id);
    const { configId: c } = await addBlock(s.tenantId, s.id, s.staff, { modelId: s.model.id, name: "C", batches: [100] });
    await db.update(configuration).set({ entries: { material: "alu" }, tables: TEST_ITEMS }).where(eq(configuration.id, c));
    await calculateProject(s.tenantId, c);
    await s.update(s.id);
    const lines = (lastUpdate().data as Line).DocumentLines as Line[];
    expect(lines.slice(0, 4)).toEqual([{ LineNum: 0 }, { LineNum: 1 }, { LineNum: 2 }, { LineNum: 3 }]);
    expect(lines.slice(4).map((l) => [l.LineNum, l.Quantity, l[CONFIG_UDF]])).toEqual([[undefined, 100, c]]);
    expect((s.doc(s.docEntry).DocumentLines as Line[]).map((l) => [l.LineNum, l[CONFIG_UDF] ?? null]))
      .toEqual([[0, null], [1, s.a], [2, s.a], [3, s.b], [4, c]]);
    expect(Number((await db.select().from(configuration).where(eq(configuration.id, c)))[0]!.quotedValue)).toBeGreaterThan(0);
  });

  test("a quotation SAP has closed is re-quoted as a new SAP quotation", async () => {
    const s = await posted();
    await s.reopen(s.id);
    s.doc(s.docEntry).DocumentStatus = "bost_Close";
    const r = await s.update(s.id, { etag: s.doc(s.docEntry)["@odata.etag"] as string, header: { NumAtCard: "PO-2" } });
    expect(r.mode).toBe("created");
    expect(r.docEntry).not.toBe(s.docEntry);
    const fresh = s.doc(r.docEntry);
    expect(fresh).toMatchObject({ CardCode: "C1", NumAtCard: "PO-2" });
    expect((fresh.DocumentLines as Line[]).map((l) => [l.ItemCode, l[CONFIG_UDF] ?? null])).toEqual([
      ["BI-120", null], ["CFG", s.a], ["CFG", s.a], ["CFG", s.b],
    ]);
    expect(await s.row(s.id)).toMatchObject({ step: "quoted", b1DocEntry: r.docEntry });
  });

  test("an unposted draft has nothing to update", async () => {
    const s = await setup();
    const id = await s.draft([ITEM]);
    expect(await failure(s.update(id))).toMatch(/^BAD_REQUEST/);
  });
});

describe("the generic new item", () => {
  test("a new-item line without a code cannot be copied to an order", async () => {
    const s = await setup();
    agent.store.Quotations!.push({
      DocEntry: 4711, DocNum: 4711, CardCode: "C1", DocumentStatus: "bost_Open",
      DocumentLines: [
        { LineNum: 0, ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 1 },
        { LineNum: 1, ItemCode: "GEN-NEW", ItemDescription: "soporte a medida", Quantity: 1, U_CF_ItemCode: "" },
      ],
    });
    const conn = await tenantConnector(s.tenantId);
    const ctx = { tenantId: s.tenantId, b1: conn.b1, companyDb: conn.companyDb, userId: s.owner.userId, access: OWNER_ACCESS };
    const copy = (lines?: { baseEntry: number; baseLine: number; quantity: number }[]) => prepareWrite(ctx, "profile",
      { op: "copy", input: { sourceEntity: "Quotations", targetEntity: "Orders", docEntries: [4711], ...(lines ? { lines } : {}) } });
    expect(await failure(copy())).toMatch(/^BAD_REQUEST: .*2: soporte a medida/);
    // the order of the other line alone goes
    expect(await failure(copy([{ baseEntry: 4711, baseLine: 0, quantity: 1 }]))).toBe("OK");
  });

  test("Settings → SAP: the generic item must be a SAP item, set by an admin", async () => {
    const s = await setup({ newItemCode: null });
    const set = (itemCode: string | null, cookie = s.owner.cookie) =>
      call(router.sap.setNewItemCode, { itemCode }, { context: { headers: tenantHeaders(s.slug, cookie) } });
    expect(await failure(set("NOPE"))).toMatch(/^BAD_REQUEST: NOPE/);
    expect(await failure(set("GEN-NEW", (await makeUser("member", s.tenantId)).cookie))).toMatch(/^FORBIDDEN/);
    expect(await set("GEN-NEW")).toEqual({ itemCode: "GEN-NEW" });
    const stored = async () => (await db.select().from(sapConnection).where(eq(sapConnection.tenantId, s.tenantId)))[0]!.newItemCode;
    expect(await stored()).toBe("GEN-NEW");
    await set(null);
    expect(await stored()).toBeNull();
  });
});

// quotationCommandId is pure — this half runs without a database.
describe("quotationCommandId", () => {
  const candidates = [
    { assignment: { size: "S" }, perBatch: [{ batchQty: 10, outputs: {} as never }] },
    { assignment: { size: "L" }, perBatch: [{ batchQty: 10, outputs: {} as never }] },
  ] satisfies ConfigCandidate[];
  const draft = { header: { CardCode: "C1" }, lines: [ITEM] };
  const block = (configId: string, selection = [{ candidateIdx: 0, batchQty: 10 }], c: ConfigCandidate[] = candidates, tables = {}) =>
    ({ configId, candidates: c, selection, tables, margin: null });
  const id = (blocks: ReturnType<typeof block>[], o: { draft?: typeof draft | null; quotationId?: string; replaces?: number } = {}) =>
    quotationCommandId({ tenantId: "t", quotationId: o.quotationId ?? "q", draft: o.draft === undefined ? draft : o.draft, blocks, replaces: o.replaces });

  test("the same blocks in any order keep the key; a changed pick, a block more, the draft, the quotation do not", () => {
    const a = id([block("a"), block("b")]);
    expect(a).toHaveLength(64);
    expect(id([block("b"), block("a")])).toBe(a);
    expect(id([block("a"), block("b", [{ candidateIdx: 1, batchQty: 10 }])])).not.toBe(a);
    expect(id([block("a")])).not.toBe(a);
    expect(id([block("a"), block("b")], { draft: { ...draft, lines: [{ ...ITEM, Quantity: 3 }] } })).not.toBe(a);
    expect(id([block("a"), block("b")], { quotationId: "q2" })).not.toBe(a);
    expect(id([block("a"), block("b")], { replaces: 7 })).not.toBe(a);
  });

  test("keyed on the pick's assignment, not its index: a recalculation's reordered candidates keep it", () => {
    const a = id([block("p", [{ candidateIdx: 0, batchQty: 10 }])]);
    expect(id([block("p", [{ candidateIdx: 1, batchQty: 10 }], [candidates[1]!, candidates[0]!])])).toBe(a);
  });

  test("dropping a pick or changing a batch quantity changes the key", () => {
    const a = id([block("p", [{ candidateIdx: 0, batchQty: 10 }, { candidateIdx: 1, batchQty: 10 }])]);
    expect(id([block("p", [{ candidateIdx: 1, batchQty: 10 }, { candidateIdx: 0, batchQty: 10 }])])).toBe(a);
    expect(id([block("p", [{ candidateIdx: 0, batchQty: 10 }])])).not.toBe(a);
    expect(id([block("p", [{ candidateIdx: 0, batchQty: 20 }, { candidateIdx: 1, batchQty: 10 }])])).not.toBe(a);
  });

  // A recalculation replaces the candidate list, so "candidate 0" can come to mean another configuration: if the
  // key did not move with it, the U_CF_Key check would hand back a quotation for the old one.
  test("the same index against a different calculation is a different key", () => {
    const recalculated = [{ assignment: { size: "L" }, perBatch: [{ batchQty: 10, outputs: {} as never }] }] satisfies ConfigCandidate[];
    expect(id([block("p", [{ candidateIdx: 0, batchQty: 10 }], recalculated)])).not.toBe(id([block("p")]));
  });

  test("editing the items grid changes the key; jsonb's key order does not", () => {
    const a = id([block("p", undefined, undefined, { items: [{ itemcode: "A", qty: 1 }] })]);
    expect(id([block("p", undefined, undefined, { items: [{ itemcode: "A", qty: 2 }] })])).not.toBe(a);
    expect(id([block("p", undefined, undefined, { items: [{ qty: 1, itemcode: "A" }] })])).toBe(a);
  });

  test("a block's margin changes the key: it changes the prices", () => {
    expect(id([{ ...block("p"), margin: 30 }])).not.toBe(id([block("p")]));
  });

  test("editing a unit price in the items grid yields a new key", () => {
    const rows = { items: [{ itemcode: "A", unitprice: 1 }] };
    expect(id([block("p", undefined, undefined, rows)])).not.toBe(id([block("p", undefined, undefined, { items: [{ itemcode: "A", unitprice: 99 }] })]));
  });
});
