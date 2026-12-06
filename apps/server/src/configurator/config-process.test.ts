import { afterAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import type { InferRouterInputs } from "@orpc/server";
import { db, configMasterdata, configModel, configuration, quotation } from "@confire/db";
import { fill } from "../sap/sap-cache.ts";
import { itemsTable, type ModelDef } from "@confire/config-engine";
import { liveEngine, liveProject, recalculate } from "./config-project.ts";
import { buildQuoteLines } from "./config-quote.ts";
import { configsRouter } from "./router.ts";
import { addBlock, createDraft, duplicateBlock } from "../quotations/drafts.ts";
import { submit, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { call, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// A configured block's process through the real procedures (spec 2026-10-24; quotations spec §5.2): the
// server computes, the page sends patches and draws the view. Every price comes out of the masterdata
// cache, so no agent.

afterAll(() => notificationsSettled());

const PRICED: ModelDef = {
  name: "Priced box",
  parameters: [
    {
      key: "size", label: "Size", type: "string", ui: "select", mandatory: true,
      domain: { kind: "options", ref: { source: "manual", options: [{ value: "S" }, { value: "L" }] } },
    },
    { key: "note", label: "Note", type: "string", ui: "input" },
    { key: "fixed", label: "Fixed", type: "number", ui: "input", readonly: true },
  ],
  structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["size", "note", "fixed"] }, { key: "items_g", title: "", params: ["items"] }, { key: "holes_g", title: "", params: ["holes"] }] }] },
  computed: [],
  tables: [
    itemsTable(),
    { role: "calc", key: "holes", title: "Holes", columns: [{ key: "d", label: "D", type: "number", cell: { kind: "input" } }] },
  ],
  constraints: [],
  bom: [{ itemCode: '"BODY"', qty: 'size == "S" ? 1 : 2' }],
  routing: [],
  pricing: { margin: 50, quoteItemCode: "BOX", priceList: 1 },
  batchDefaults: [10, 20],
};
const ITEMS = [{ itemcode: "P1", itemname: "Part 1", quantity: 1 }, { itemcode: "P2", itemname: "Part 2", quantity: 2 }];
/** Later than any calculation the test has run, so a strict comparison cannot tie on a millisecond. */
const later = (s = 1) => new Date(Date.now() + s * 1000);

async function setup(def: ModelDef = PRICED, price = 3) {
  const { tenantId, slug } = await makeTenant();
  const admin = await makeUser("admin", tenantId);
  const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
  const staff: Actor = { userId: admin.userId, side: "internal" };
  // The model's price list, read just now: nothing decides it is stale and goes looking for an agent.
  const setPrice = (p: number) => fill(tenantId, "price_list", "1", null,
    (async function* () { yield [{ ItemCode: "BODY", Price: p }]; })());
  await setPrice(price);
  const [m] = await db.insert(configModel).values({ tenantId, name: def.name, definition: def }).returning({ id: configModel.id });
  /** A block of a new staff draft. */
  const create = async (name = "Box") =>
    (await addBlock(tenantId, (await createDraft(tenantId, staff)).id, staff, { modelId: m!.id, name })).configId;
  const duplicate = async (id: string) => (await duplicateBlock(tenantId, (await load(id)).quotationId, staff, id)).configId;
  /** A refill landing after the calculation, in the database only — the lookup cache must see it
   *  from there, as another process's would. The pause puts its changedAt past the calculation. */
  const sync = async (p: number) => {
    await Bun.sleep(5);
    await setPrice(p);
  };
  const calc = (input: InferRouterInputs<typeof configsRouter>["calculate"]) => call(configsRouter.calculate, input, ctx);
  return { tenantId, ctx, staff, modelId: m!.id, create, duplicate, sync, calc };
}

const load = async (id: string) => (await db.select().from(configuration).where(eq(configuration.id, id)))[0]!;
const codes = (v: { missing: { code: string }[] }) => v.missing.map((m) => m.code);

describe.skipIf(!process.env.DATABASE_URL)("the configuration process", () => {
  test("a patch writes only its own fields; tables per table; set then unset; two writers at once", async () => {
    const s = await setup();
    const id = await s.create();
    const v1 = await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS, holes: [{ d: 1 }] } });
    expect(v1.project.entries).toEqual({ size: "S" });

    const v2 = await s.calc({ id, set: { note: "x" } });
    expect(v2.project.entries).toEqual({ size: "S", note: "x" });
    expect(v2.project.tables).toEqual({ items: ITEMS, holes: [{ d: 1 }] });
    expect([v2.project.name, v2.project.batches]).toEqual(["Box", [10, 20]]);

    expect((await s.calc({ id, tables: { holes: [{ d: 2 }] } })).project.tables).toEqual({ items: ITEMS, holes: [{ d: 2 }] });

    await s.calc({ id, set: { note: "y" } });
    expect((await s.calc({ id, unset: ["note"] })).project.entries).toEqual({ size: "S" });
    expect((await s.calc({ id, set: { note: "z" }, unset: ["note"] })).project.entries).toEqual({ size: "S" });

    // The merge happens in SQL, so concurrent writers of different fields all land.
    await Promise.all([s.calc({ id, set: { note: "a" } }), s.calc({ id, batches: [5] }), s.calc({ id, name: "Renamed" })]);
    const row = await load(id);
    expect([row.entries, row.batches, row.name]).toEqual([{ size: "S", note: "a" }, [5], "Renamed"]);
  });

  test("a refusal names every problem, and nothing is written", async () => {
    const s = await setup();
    const id = await s.create();
    await s.calc({ id, set: { size: "S" } });
    const before = await load(id);
    const err = await s.calc({ id, name: "New name", set: { nope: 1, fixed: 2, size: ["S"] }, tables: { other: [], items: [{ junk: 1 }] } })
      .then(() => null, (e: Error & { code?: string }) => e);
    expect(err?.code).toBe("BAD_REQUEST");
    for (const named of ["nope", "fixed", "size", "other", "junk"]) expect(err!.message).toContain(named);
    expect(await load(id)).toEqual(before);
  });

  test("the gate: no candidates while anything the enumerator cannot fill is missing; the call that fills the last one has them", async () => {
    const s = await setup();
    const id = await s.create("Box");
    let v = await call(configsRouter.get, { id }, s.ctx);
    // The customer is the quotation's: posting needs it, the block does not.
    expect(codes(v)).toEqual(["param_required", "table_empty"]);
    expect([v.calculation.state, v.candidates.rows, v.costs, v.canEdit]).toEqual(["waiting", [], [], true]);

    v = await s.calc({ id, set: { size: "S" } });
    expect(codes(v)).toEqual(["table_empty"]);
    v = await s.calc({ id, tables: { items: [{ itemcode: "P1", quantity: 1 }] } });
    expect(v.missing).toEqual([{ key: "items", code: "cell_required", params: ["Items", "Item name", "1"], message: "Items: Item name is empty in row 1" }]);
    expect(v.candidates.rows).toEqual([]);
    v = await s.calc({ id, tables: { items: ITEMS } });
    expect([v.missing, v.calculation.state, v.candidates.rows.length, v.costs.length]).toEqual([[], "current", 1, 2]);
    // A required option parameter left open does not hold the calculation: its options are the
    // candidates. It is still missing, so nothing is quoted until it is chosen.
    v = await s.calc({ id, unset: ["size"] });
    expect([codes(v), v.calculation.state, v.candidates.rows.length]).toEqual([["param_required"], "current", 2]);
    // ...and a picked candidate fills it: nothing blocks the quote, priced at the pick's size.
    expect(v.blocking).toEqual([]);
    const linesOf = async (candidateIdx: number) => {
      await call(configsRouter.select, { configId: id, selection: [{ candidateIdx, batchQty: 10 }] }, s.ctx);
      const picked = await load(id);
      const eng = await liveEngine(s.tenantId, picked);
      return buildQuoteLines(picked, eng.model.definition, eng.lookups).lines.map((l) => l.UnitPrice);
    };
    expect(await linesOf(0)).not.toEqual(await linesOf(1));
    v = await s.calc({ id, set: { size: "S" } });
    expect(v.candidates.rows).toHaveLength(1);

    v = await s.calc({ id, batches: [] });
    expect([codes(v), v.candidates.rows]).toEqual([["batches_required"], []]);
    v = await s.calc({ id, batches: [10] });
    expect(v.candidates.rows).toHaveLength(1);

    // A rename feeds no figure: candidates and picks stay.
    await call(configsRouter.select, { configId: id, selection: [{ candidateIdx: 0, batchQty: 10 }] }, s.ctx);
    v = await s.calc({ id, name: "Renamed" });
    expect([v.selection.picks.length, v.candidates.rows.length]).toEqual([1, 1]);

    // A name is the gate too (a row stored without one).
    await db.update(configuration).set({ name: "" }).where(eq(configuration.id, id));
    v = await call(configsRouter.get, { id }, s.ctx);
    expect(codes(v)).toEqual(["name_required"]);
  });

  test("a calculation that cannot complete keeps the inputs and says why; duplicate keeps such a copy", async () => {
    const broken: ModelDef = { ...PRICED, routing: [{ resource: "SAW", setupMin: "size", runMinPerUnit: "1", ratePerHour: "60" }] };
    const s = await setup(broken);
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    expect(v.project.entries).toEqual({ size: "S" });
    expect(v.calculation.state).toBe("failed");
    expect(v.calculation.message).toContain("setupMin");
    expect(v.candidates.rows).toEqual([]);
    // not stored: the next read tries again, and says so again
    expect((await call(configsRouter.get, { id }, s.ctx)).calculation.state).toBe("failed");

    const copy = await s.duplicate(id);
    expect((await load(copy)).entries).toEqual({ size: "S" });
  });

  test("staleness: a price sync and a model edit reach the candidates; a quoted block never recalculates", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const price = (v: { candidates: { rows: { perBatch: { unitPrice: number }[] }[] } }) => v.candidates.rows[0]!.perBatch[0]!.unitPrice;
    expect(price(await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } }))).toBeCloseTo(6); // 1 × 3, × 2

    await s.sync(5);
    expect(price(await call(configsRouter.get, { id }, s.ctx))).toBeCloseTo(10);

    await db.update(configModel).set({ definition: { ...PRICED, pricing: { ...PRICED.pricing, margin: 75 } }, updatedAt: later(2) })
      .where(eq(configModel.id, s.modelId));
    expect(price(await call(configsRouter.get, { id }, s.ctx))).toBeCloseTo(20);

    await db.update(quotation).set({ step: "quoted" }).where(eq(quotation.id, (await load(id)).quotationId));
    await s.sync(7);
    const v = await call(configsRouter.get, { id }, s.ctx);
    expect([v.canEdit, price(v)]).toEqual([false, 20]);
  });

  test("a refill with unchanged prices keeps the calculation and its selection", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    await call(configsRouter.select, { configId: id, selection: [{ candidateIdx: 0, batchQty: v.candidates.rows[0]!.perBatch[0]!.batchQty }] }, s.ctx);
    const before = await load(id);
    expect(before.selection).not.toBeNull();
    await s.sync(3);
    await call(configsRouter.get, { id }, s.ctx);
    const after = await load(id);
    expect([after.selection, after.calculatedAt]).toEqual([before.selection, before.calculatedAt]);
  });

  test("get carries the option tables the model names, and only those", async () => {
    const color = { key: "color", label: "Color", type: "string", ui: "select", domain: { kind: "options", ref: { source: "table", table: "colors" } } } as const;
    const s = await setup({ ...PRICED, parameters: [...PRICED.parameters, color] });
    const col = (key: string) => ({ key, label: key, type: "string" as const });
    await db.insert(configMasterdata).values([
      { tenantId: s.tenantId, name: "colors", kind: "table", columns: [col("code"), col("name")], rows: [["R", "Red"]] },
      { tenantId: s.tenantId, name: "unused", kind: "table", columns: [col("code")], rows: [["X"]] },
    ]);
    const v = await call(configsRouter.get, { id: await s.create() }, s.ctx);
    expect(v.tables).toEqual({ colors: { columns: ["code", "name"], rows: [["R", "Red"]] } });
  });

  test("a configuration's margin prices over the model's, recalculates, and is the staff's alone", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    expect([v.margin, v.candidates.rows[0]!.perBatch[0]!.unitPrice]).toEqual([50, 6]); // cost 3
    const own = await s.calc({ id, margin: 75 });
    expect([own.margin, own.candidates.rows[0]!.perBatch[0]!.unitPrice]).toEqual([75, 12]);
    expect((await load(id)).margin).toBe(75);
    const back = await s.calc({ id, margin: null });
    expect([back.margin, back.candidates.rows[0]!.perBatch[0]!.unitPrice]).toEqual([50, 6]);
    await expect(s.calc({ id, margin: 100 })).rejects.toThrow();
  });

  test("the calculation's write: a patch landing between its read and its write is not undone", async () => {
    const s = await setup();
    const id = await s.create();
    await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    const before = await liveProject(s.tenantId, and(eq(configuration.id, id), eq(configuration.tenantId, s.tenantId))!, "internal");
    await s.calc({ id, set: { note: "late" } });

    const r = await recalculate(s.tenantId, before.row, before.model, before.lookups, { missing: [], conflicts: [] });
    expect(r.lost).toBe(true);
    const row = await load(id);
    expect(row.entries).toEqual({ size: "S", note: "late" });
    expect(row.candidates).toHaveLength(1); // the newer call's own calculation
  });

  test("one money unit: the view's costs are the quotation's lines, a typed price included, every quantity present", async () => {
    const s = await setup();
    const id = await s.create();
    await s.calc({ id, set: { size: "L" }, tables: { items: [ITEMS[0]!, { ...ITEMS[1]!, unitprice: 4 }] } });
    const v = await call(configsRouter.select, { configId: id, selection: [{ candidateIdx: 0, batchQty: 20 }] }, s.ctx);
    expect(v.costs.map((c) => c.batchQty)).toEqual([10, 20]);

    const row = await load(id);
    const { model, lookups } = await liveEngine(s.tenantId, row);
    const q = buildQuoteLines(row, model.definition, lookups);
    const at20 = v.costs.find((c) => c.batchQty === 20)!;
    expect(at20.price).toBeCloseTo(q.value, 8);
    expect(at20.cost).toBeCloseTo(q.cost, 8);
    expect(at20.items).toHaveLength(q.lines.length);
    at20.items.forEach((r, i) => expect(r!.unitPrice).toBeCloseTo(q.lines[i]!.UnitPrice as number, 8));
    expect(at20.items[1]).toMatchObject({ unitPrice: 4, typed: true });
  });

  test("several batches are one offer: the smallest is regular, the rest B1 alternatives out of the total", async () => {
    const s = await setup();
    const id = await s.create();
    await s.calc({ id, set: { size: "L" }, tables: { items: ITEMS } });
    // picked largest first: the order of the picks must not decide which line is regular
    const v = await call(configsRouter.select, { configId: id, selection: [{ candidateIdx: 0, batchQty: 20 }, { candidateIdx: 0, batchQty: 10 }] }, s.ctx);
    const row = await load(id);
    const { model, lookups } = await liveEngine(s.tenantId, row);
    const q = buildQuoteLines(row, model.definition, lookups);
    const at10 = v.costs.find((c) => c.batchQty === 10)!;
    const n = at10.items.length;
    expect(q.lines.slice(0, n).every((l) => l.LineType === undefined)).toBe(true);
    expect(q.lines.slice(n).every((l) => l.LineType === "dlt_Alternative")).toBe(true);
    expect(q.lines).toHaveLength(n * 2);
    // what B1 totals — the regular lines — is what is stored as quotedValue/quotedCost
    expect(q.value).toBeCloseTo(at10.price, 8);
    expect(q.cost).toBeCloseTo(at10.cost, 8);
  });

  test("a broken rule keeps the last calculation; fixing it prices again", async () => {
    const ruled: ModelDef = {
      ...PRICED,
      constraints: [{ kind: "expr", assert: 'size != "L"', message: "No large" }],
    };
    const s = await setup(ruled, 3);
    const id = await s.create();
    const price = (v: { candidates: { rows: { perBatch: { unitPrice: number }[] }[] }; costs: unknown[] }) =>
      v.candidates.rows[0]!.perBatch[0]!.unitPrice;
    const ok = await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    expect([ok.calculation.state, price(ok), ok.costs.length]).toEqual(["current", 6, 2]);

    const broken = await s.calc({ id, set: { size: "L" } });
    expect(broken.project.entries).toEqual({ size: "L" });
    expect(broken.form.conflicts.map((c) => c.message)).toEqual(["No large"]);
    expect(broken.calculation.state).toBe("waiting");
    expect(broken.project.calculatedAt).not.toBeNull();
    expect([price(broken), broken.costs.length, broken.candidates.rows.length]).toEqual([6, 2, 1]);

    // A price sync while the rule is broken must not throw the last figures away.
    await s.sync(9);
    const held = await call(configsRouter.get, { id }, s.ctx);
    expect([held.calculation.state, price(held), held.form.conflicts.length]).toEqual(["waiting", 6, 1]);

    const fixed = await s.calc({ id, set: { size: "S" } });
    expect([fixed.calculation.state, fixed.form.conflicts, price(fixed)]).toEqual(["current", [], 18]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("a block is its quotation's", () => {
  const quotationOf = async (id: string) =>
    (await db.select().from(quotation).where(eq(quotation.id, (await load(id)).quotationId)))[0]!;
  const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

  test("every content write stamps the quotation: a submit checked before it is refused", async () => {
    const s = await setup();
    const id = await s.create();
    let at = (await quotationOf(id)).updatedAt;
    await s.calc({ id, set: { size: "S" }, tables: { items: ITEMS } });
    expect((await quotationOf(id)).updatedAt > at).toBe(true);
    at = (await quotationOf(id)).updatedAt;
    await call(configsRouter.select, { configId: id, selection: [{ candidateIdx: 0, batchQty: 10 }] }, s.ctx);
    expect((await quotationOf(id)).updatedAt > at).toBe(true);
    at = (await quotationOf(id)).updatedAt;
    const [other] = await db.insert(configModel).values({ tenantId: s.tenantId, name: "Other", definition: PRICED }).returning({ id: configModel.id });
    await call(configsRouter.update, { id, modelId: other!.id }, s.ctx);
    expect((await quotationOf(id)).updatedAt > at).toBe(true);
  });

  test("a recalculation read before a submit writes nothing after it", async () => {
    const s = await setup();
    const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
    await db.update(configModel).set({ portal: true }).where(eq(configModel.id, s.modelId));
    const { id: q } = await createDraft(s.tenantId, client);
    const { configId: id } = await addBlock(s.tenantId, q, client, { modelId: s.modelId, name: "Theirs" });
    await db.update(configuration).set({ entries: { size: "S" }, tables: { items: ITEMS } }).where(eq(configuration.id, id));
    const where = and(eq(configuration.id, id), eq(configuration.tenantId, s.tenantId))!;
    expect((await liveProject(s.tenantId, where, "external")).calculation.state).toBe("current");
    // A pick, then the read a slow calculation started from, then the customer's submit freezing it all.
    await db.update(configuration).set({ selection: [{ candidateIdx: 0, batchQty: 10 }] }).where(eq(configuration.id, id));
    const before = await liveProject(s.tenantId, where, "external");
    const frozen = await load(id);
    await submit(s.tenantId, q, client, { expectUpdatedAt: (await quotationOf(id)).updatedAt });

    const r = await recalculate(s.tenantId, before.row, before.model, before.lookups, { missing: [], conflicts: [] });
    expect(r.lost).toBe(true);
    const after = await load(id);
    expect([after.selection, after.calculatedAt]).toEqual([frozen.selection, frozen.calculatedAt]);
  });

  test("staff never read a block of a private draft; a submitted one is theirs, its model the client's", async () => {
    const s = await setup();
    const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
    await db.update(configModel).set({ portal: true }).where(eq(configModel.id, s.modelId));
    const { id: q } = await createDraft(s.tenantId, client);
    const { configId: id } = await addBlock(s.tenantId, q, client, { modelId: s.modelId, name: "Theirs" });
    expect(await codeOf(call(configsRouter.get, { id }, s.ctx))).toBe("NOT_FOUND");
    expect(await codeOf(s.calc({ id, set: { size: "S" } }))).toBe("NOT_FOUND");
    await submit(s.tenantId, q, client, { expectUpdatedAt: (await quotationOf(id)).updatedAt });
    expect((await s.calc({ id, set: { size: "S" } })).project.entries).toEqual({ size: "S" });
    expect(await codeOf(call(configsRouter.update, { id, modelId: s.modelId }, s.ctx))).toBe("BAD_REQUEST");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("sources", () => {
  const SRC = { file: "RFQ.pdf", page: 1, quote: "Size S" } as const;
  test("a sourced write stores value and source; a human edit of that key drops it", async () => {
    const s = await setup(); const id = await s.create();
    const v1 = await s.calc({ id, set: { size: "S", note: "x" }, sources: { size: SRC } });
    expect(v1.project.sources).toEqual({ size: { value: "S", source: SRC } });
    const v2 = await s.calc({ id, set: { size: "L" } }); // no source: the page
    expect(v2.project.sources).toEqual({});
  });
  test("batches and tables carry their sources; a name-only write leaves them", async () => {
    const s = await setup(); const id = await s.create();
    const chat = { chat: "50 and 200 pieces" };
    const v = await s.calc({ id, batches: [50, 200], tables: { holes: [{ d: 4 }] }, sources: { batches: chat, holes: SRC } });
    expect(v.project.sources).toEqual({ batches: { value: [50, 200], source: chat }, holes: { value: [{ d: 4 }], source: SRC } });
    expect((await s.calc({ id, name: "Renamed" })).project.sources).toEqual(v.project.sources);
  });
  test("unset drops the source; a source for an unwritten key is refused", async () => {
    const s = await setup(); const id = await s.create();
    await s.calc({ id, set: { size: "S" }, sources: { size: SRC } });
    expect((await s.calc({ id, unset: ["size"] })).project.sources).toEqual({});
    await expect(s.calc({ id, set: { note: "x" }, sources: { size: SRC } })).rejects.toThrow("size is not written");
  });
  test("model switch clears sources; duplicate keeps them", async () => {
    const s = await setup(); const id = await s.create();
    await s.calc({ id, set: { size: "S" }, sources: { size: SRC } });
    const copy = await s.duplicate(id);
    expect((await load(copy)).sources).toEqual({ size: { value: "S", source: SRC } });
    const [other] = await db.insert(configModel).values({ tenantId: s.tenantId, name: "Other", definition: PRICED }).returning({ id: configModel.id });
    expect((await call(configsRouter.update, { id, modelId: other!.id }, s.ctx)).project.sources).toEqual({});
  });
});
