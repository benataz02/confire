import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configMasterdata, configModel, configuration, quotation } from "@confire/db";
import { fill, forget } from "../sap/sap-cache.ts";
import type { Entries, ModelDef, ResolvedLookups } from "@confire/config-engine";
import { priceLines } from "@confire/db/draft-lines";
import { cachedLookups, calculateProject, loadModel, writableConfig } from "./config-project.ts";
import { pricedOf } from "./config-quote.ts";
import { configsRouter } from "./router.ts";
import { call, makeConfiguration, makeQuotation, makeTenant, makeUser, TEST_MODEL, tenantHeaders } from "../../test/harness.ts";
import type { RowCache } from "./lookups.ts";

const tenantId = `test-cfg-${crypto.randomUUID()}`;

const model: ModelDef = {
  name: "Test box",
  parameters: [
    {
      key: "size", label: "Size", type: "string", ui: "select",
      domain: { kind: "options", ref: { source: "manual", options: [{ value: "S" }, { value: "L" }] } },
    },
    {
      key: "grade", label: "Grade", type: "string", ui: "select",
      domain: { kind: "options", ref: { source: "query", table: "items", valueCol: "ItemCode" } },
    },
  ],
  structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["size", "grade"] }] }] },
  computed: [],
  constraints: [],
  bom: [{ itemCode: '"BODY"', qty: 'size == "S" ? 1 : 2' }],
  routing: [{ resource: "SAW", setupMin: "10", runMinPerUnit: "1", ratePerHour: "60" }],
  pricing: { margin: 50, quoteItemCode: "BOX", priceList: 1 },
  batchDefaults: [10],
};

/** A configuration with no quotation yet, over one line whose quantity is the first batch. */
const block = async (tid: string, modelId: string, o: Partial<typeof configuration.$inferInsert>) => {
  const [first = 1, ...extras] = o.batches ?? [];
  return (await makeConfiguration(tid, modelId, { ...o, batches: extras, lines: [{ ItemCode: "BOX", Quantity: first }] })).configId;
};

// The masterdata ids the fakes dispatch on, filled by seedQueryTable.
const ids: Record<string, string> = {};

/** A RowCache over literal rows, honouring the two shapes a resolve asks for: a page of a table,
 *  and the rows holding particular values in one column. This is the whole seam now — a resolve
 *  never reaches an agent, so there is no runner left to fake. */
const cacheOf = (byName: Record<string, Record<string, unknown>[]>, log?: unknown[]): RowCache =>
  async (kind, key, q) => {
    const id = kind === "masterdata" ? key : `${kind}:${key}`;
    log?.push({ id, ...q });
    const name = kind === "masterdata" ? Object.keys(ids).find((n) => ids[n] === id) : id;
    const rows = (name && byName[name]) ?? [];
    if (q?.col && q.values) return rows.filter((r) => q.values!.some((v) => String(v) === String(r[q.col!])));
    return q?.top === undefined ? rows : rows.slice(q.skip ?? 0, (q.skip ?? 0) + q.top);
  };

/** A model with no query masterdata still prices its BOM — out of its cached price list. */
const noFetch: RowCache = cacheOf({ "price_list:1": [{ ItemCode: "SHEET", Price: 10 }] });

// The `items` table backs the `grade` domain (a $select'd page); price list 1 the BOM's prices.
const fakeFetch: RowCache = cacheOf({
  items: [{ ItemCode: "A" }, { ItemCode: "B" }],
  "price_list:1": [{ ItemCode: "BODY", Price: 3 }],
});

const lookups: ResolvedLookups = {
  domains: { grade: [{ value: "A", label: "A" }, { value: "B", label: "B" }] },
  tables: { items: { columns: ["ItemCode"], rows: [["A"], ["B"]] } },
  prices: { BODY: 3 }, // the same price the price list gives the calculation
};

// A query table is tenant masterdata now, not part of any model: one row, referenced by name.
const seedQueryTable = async (name: string, columns: string[]) => {
  const [r] = await db.insert(configMasterdata).values({
    tenantId, name, kind: "query",
    query: { target: "b1", query: { entitySet: "Items" }, columns },
  }).onConflictDoNothing().returning({ id: configMasterdata.id });
  if (r) ids[name] = r.id;
  return ids[name]!;
};

const seed = async (name: string, def: ModelDef, entries: Entries, batches: number[]) => {
  const [m] = await db.insert(configModel).values({ tenantId, name: def.name, definition: def })
    .returning({ id: configModel.id });
  return block(tenantId, m!.id, { name, batches, entries });
};

const load = async (id: string) =>
  (await db.select().from(configuration).where(eq(configuration.id, id)).limit(1))[0]!;

describe.skipIf(!process.env.DATABASE_URL)("calculateProject (integration)", () => {
  afterAll(async () => {
    await db.delete(quotation).where(eq(quotation.tenantId, tenantId));
    await db.delete(configModel).where(eq(configModel.tenantId, tenantId));
    await db.delete(configMasterdata).where(eq(configMasterdata.tenantId, tenantId));
  });

  test("candidates land on the configuration", async () => {
    await seedQueryTable("items", ["ItemCode"]);
    const id = await seed("proj", model, {}, [10]);

    const res = await calculateProject(tenantId, id, fakeFetch);
    expect(res.state).toBe("current");

    const project = await load(id);
    // 2 sizes × 2 grades, nothing constrained away
    expect(project.calculatedAt).not.toBeNull();
    expect(project.candidates).toHaveLength(4);

    // Hand-check one candidate (size S, batch 10): material 1×3=3;
    // labor ((10/10+1)/60)×60=2; unitCost 5; margin 50% → unitPrice 10; batchTotal 100.
    const idx = project.candidates.findIndex((c) => c.assignment.size === "S");
    const outputs = project.candidates[idx]!.perBatch[0]!.outputs;
    expect(project.candidates[idx]!.perBatch[0]!.batchQty).toBe(10);
    expect(outputs.unitCost).toBeCloseTo(5);
    expect(outputs.unitPrice).toBeCloseTo(10);
    expect(outputs.batchTotal).toBeCloseTo(100);
  });

  test("a persisted off-page selection is bound, and lands in its domain as well as its price", async () => {
    const offPageModel: ModelDef = {
      name: "Off-page material",
      parameters: [{
        key: "material", label: "Material", type: "string", ui: "select",
        domain: { kind: "options", ref: { source: "query", table: "priced", valueCol: "ItemCode", columns: ["Price"] } },
      }],
      structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["material"] }] }] },
      computed: [],
      constraints: [],
      bom: [{ itemCode: "material", qty: "1" }],
      routing: [],
      pricing: { margin: 0, quoteItemCode: "BOX", priceList: 1 },
      batchDefaults: [1],
    };
    await seedQueryTable("priced", ["ItemCode", "Price"]);
    const id = await seed("off-page", offPageModel, { material: "B" }, [1]);

    const reads: { id: string; col?: string; top?: number }[] = [];
    // "B" is past the canonical page: only "A" comes back from an unfiltered read, so binding the
    // stored entry is the only way the configuration can price itself at all.
    const cache: RowCache = async (kind, key, q) => {
      reads.push({ id: kind === "masterdata" ? key : `${kind}:${key}`, col: q?.col, top: q?.top });
      if (kind === "masterdata" && key === ids.priced)
        return q?.col
          ? [{ ItemCode: "B", Price: 11 }].filter((r) => q.values!.includes(r.ItemCode))
          : [{ ItemCode: "A", Price: 3 }];
      if (kind === "price_list")
        return [{ ItemCode: "A", Price: 3 }, { ItemCode: "B", Price: 11 }].filter((r) => (q?.values ?? []).includes(r.ItemCode));
      return [];
    };

    await calculateProject(tenantId, id, cache);
    // canonical page of `priced`; the price read over that one-value domain; the bind of the
    // stored "B"; and the price read again, now that "B" is in the domain.
    expect(reads.map((r) => `${r.id === ids.priced ? "priced" : "prices"}:${r.col ?? "page"}`))
      .toEqual(["priced:page", "prices:ItemCode", "priced:ItemCode", "prices:ItemCode"]);
    const project = await load(id);
    expect(project.candidates[0]!.perBatch[0]!.outputs.unitCost).toBe(11);

    // The bound value is in the *domain*, not merely in the table: the old live enrich could only
    // afford to append the row, so a stored off-page pick showed as an empty Select.
    const lk = await cachedLookups(
      tenantId, (await loadModel(tenantId, (await load(id)).modelId)), { material: "B" }, {}, cache,
    );
    expect(lk.domains.material!.map((o) => o.value)).toEqual(["A", "B"]);
  });

  // Every view refreshes its calculation, so a read happens per edit. Each calculation used to
  // re-GET every query table through the agent; this counts the fetches so that regression is loud.
  test("reading again does not re-fetch query tables or recalculate; an edit recalculates from the cache", async () => {
    await seedQueryTable("items", ["ItemCode"]);
    const id = await seed("no-refetch", model, {}, [10]);

    let reads = 0;
    const counting: RowCache = async (kind, key, q) => {
      reads++;
      return fakeFetch(kind, key, q);
    };

    await calculateProject(tenantId, id, counting);
    expect(reads).toBe(2); // the query table's canonical page, plus the BOM's price read
    const first = await load(id);

    // Nothing changed: the canonical resolve comes out of the memo, and a current calculation is
    // not run again.
    expect((await calculateProject(tenantId, id, counting)).state).toBe("current");
    expect((await load(id)).calculatedAt).toEqual(first.calculatedAt);
    expect(reads).toBe(2);

    // A real edit through the API: configs.calculate writes entries AND empties candidates in one
    // statement, which is the invariant that lets a non-null calculatedAt stand in for "these
    // entries produced these candidates". Reuse must not fire.
    await db.update(configuration).set({ entries: { size: "L" }, candidates: [], calculatedAt: null })
      .where(eq(configuration.id, id));
    await calculateProject(tenantId, id, counting);
    expect((await load(id)).candidates).toHaveLength(2); // size pinned to L, two grades left

    // Still two. The model was never touched, so the canonical resolve came out of the cache, and
    // binding the new entry read nothing because `size` is a manual domain — only a query-backed
    // value that sits past the canonical page costs a read, and then exactly one.
    expect(reads).toBe(2);
  });

  test("editing the model invalidates the stored calculation", async () => {
    await seedQueryTable("items", ["ItemCode"]);
    const id = await seed("model-edit", model, {}, [10]);
    await calculateProject(tenantId, id, fakeFetch);
    const { modelId, calculatedAt } = await load(id);
    await calculateProject(tenantId, id, fakeFetch);
    expect((await load(id)).calculatedAt).toEqual(calculatedAt); // current: not run again

    await db.update(configModel).set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(configModel.id, modelId));
    await calculateProject(tenantId, id, fakeFetch);
    expect((await load(id)).calculatedAt!.getTime()).toBeGreaterThan(calculatedAt!.getTime());
  });

  test("a recalculation drops the selection — its indices point into the replaced list", async () => {
    await seedQueryTable("items", ["ItemCode"]);
    const id = await seed("reselect", model, {}, [10]);
    await calculateProject(tenantId, id, fakeFetch);
    await db.update(configuration).set({ selection: { candidateIdx: 0 } })
      .where(eq(configuration.id, id));
    // A current calculation replaces nothing, so the pick survives a read.
    await calculateProject(tenantId, id, fakeFetch);
    expect((await load(id)).selection).toEqual({ candidateIdx: 0 });

    const { modelId } = await load(id);
    await db.update(configModel).set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(configModel.id, modelId));
    await calculateProject(tenantId, id, fakeFetch);
    expect((await load(id)).selection).toBeNull();
  });
});

// Merge production end to end: a calc table and the lines feed the model's formulas, and priceLines splits the
// configuration's price across its lines by quantity. This is where the money invariant lives.
describe("tables and lines (integration)", () => {
  const tableModel: ModelDef = {
    name: "Merged sheet",
    parameters: [
      {
        key: "thickness", label: "Thickness", type: "number", ui: "select",
        domain: { kind: "options", ref: { source: "manual", options: [{ value: 2 }, { value: 3 }] } },
      },
    ],
    structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["thickness", "holes"] }] }] },
    computed: [],
    tables: [
      {
        role: "calc", key: "holes", title: "Holes",
        columns: [
          { key: "size", label: "Size", type: "number", cell: { kind: "input" } },
          { key: "minutes", label: "Minutes", type: "number", cell: { kind: "formula", expr: "size * thickness / 10" } },
        ],
      },
    ],
    constraints: [],
    bom: [{ itemCode: '"SHEET"', qty: "lines_count" }],
    // the table's sum is the whole point: drilling time comes from the rows, not from a parameter
    routing: [{ resource: "CNC", setupMin: "5", runMinPerUnit: "holes_minutes", ratePerHour: "60" }],
    pricing: { margin: 50, quoteItemCode: "SHEET-CFG", priceList: 1 },
    batchDefaults: [3],
  };
  const lines = [{ ItemCode: "SHEET-CFG", Quantity: 2 }, { ItemCode: "SHEET-CFG", Quantity: 1 }];
  const rows = { holes: [{ size: 10 }, { size: 20 }] };

  test("rows and lines reach the formulas, and the priced lines sum to the batch total", async () => {
    const [m] = await db.insert(configModel).values({ tenantId, name: tableModel.name, definition: tableModel }).returning({ id: configModel.id });
    const { configId } = await makeConfiguration(tenantId, m!.id, { entries: { thickness: 3 }, tables: rows, lines, batches: [] });

    await calculateProject(tenantId, configId, noFetch);
    const project = await load(configId);
    expect(project.candidates).toHaveLength(1);
    // several lines: the regular batch is 1 set
    const out = project.candidates[0]!.perBatch[0]!.outputs;
    expect(project.candidates[0]!.perBatch.map((b) => b.batchQty)).toEqual([1]);
    // holes_minutes = (10*3 + 20*3)/10 = 9 -> total 5 + 9 = 14 min
    expect(out.ops[0]!.totalMin).toBe(14);
    // lines_count feeds the BOM: two sheets per set
    expect(out.bom[0]!.qtyPerUnit).toBe(2);

    const priced = priceLines(lines.map((l) => ({ ...l, U_CF_Config: configId })), pricedOf(project));
    expect(priced.map((l) => l.Quantity)).toEqual([2, 1]);
    // The invariant: what SAP will total equals the set's price, in cents, the unit B1 rounds each line to.
    const cents = (l: { Quantity: number; UnitPrice?: number }) => Math.round(l.Quantity * l.UnitPrice! * 100);
    expect(Math.abs(priced.reduce((a, l) => a + cents(l), 0) - Math.round(out.unitPrice * 100))).toBeLessThanOrEqual(1);
  });

  // The invariant, now that no status flag restates it: writing the calculation's inputs empties
  // the candidates they produced, so a stored non-null calculatedAt can never describe stale rows.
  test("editing rows through configs.calculate recomputes instead of reusing", async () => {
    const { tenantId: tid, slug } = await makeTenant();
    const admin = await makeUser("admin", tid);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };

    // No BOM: this path goes through the real endpoint, which resolves its own runner, and a
    // priced BOM is a live price-list read — it would go looking for the tenant's agent.
    const noBom: ModelDef = { ...tableModel, bom: [] };
    const [m] = await db.insert(configModel).values({ tenantId: tid, name: noBom.name, definition: noBom })
      .returning({ id: configModel.id });
    const configId = await block(tid, m!.id, { name: "stale", batches: [3], entries: { thickness: 3 }, tables: rows });

    await calculateProject(tid, configId, noFetch);
    const stored = async () =>
      (await db.select().from(configuration).where(eq(configuration.id, configId)))[0]!;
    const before = await stored();
    expect(before.calculatedAt).not.toBeNull();
    expect(before.candidates.length).toBeGreaterThan(0);

    const res = await call(configsRouter.calculate, { id: configId, tables: { holes: [{ size: 99 }] } }, ctx);
    expect(res.project.tables.holes).toEqual([{ size: 99 }]);
    expect(res.candidates.rows.length).toBeGreaterThan(0);

    const after = await stored();
    expect(after.calculatedAt!.getTime()).toBeGreaterThan(before.calculatedAt!.getTime());

    await db.delete(configuration).where(eq(configuration.tenantId, tid));
    await db.delete(configModel).where(eq(configModel.tenantId, tid));
  });
});

// configs.create / calculate's lines / select (spec 2026-12-07-configure-lines-design.md §5.4–§5.5), on
// TEST_MODEL: quote item CFG, batch defaults 100 and 500, no BOM.
describe("configurations on their lines", () => {
  const setup = async (def: ModelDef = TEST_MODEL) => {
    const { tenantId: tid, slug } = await makeTenant();
    const admin = await makeUser("admin", tid);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    const [m] = await db.insert(configModel).values({ tenantId: tid, name: def.name, definition: def }).returning({ id: configModel.id });
    return { tid, ctx, modelId: m!.id };
  };

  test("create makes a configuration with no quotation over its line", async () => {
    const { tid, ctx, modelId } = await setup();
    const res = await call(configsRouter.create, { modelId }, ctx);
    expect(res.line).toEqual({ ItemCode: "CFG", Quantity: 1 });
    const row = await load(res.configId);
    expect(row.quotationId).toBeNull();
    expect(row.tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 1 }]);
    expect(row.batches).toEqual([100, 500]);
    expect(res.batches).toEqual([1, 100, 500]);
    expect(res.lineCount).toBe(1);
    await db.delete(configuration).where(eq(configuration.tenantId, tid));
  });

  test("create refuses a line on another item", async () => {
    const { ctx, modelId } = await setup();
    await expect(call(configsRouter.create, { modelId, lines: [{ ItemCode: "CFG", Quantity: 1 }, { ItemCode: "X", Quantity: 1 }] }, ctx))
      .rejects.toThrow("Line 2");
  });

  test("lines sent recalculate: a new quantity is a new regular batch", async () => {
    const { ctx, modelId } = await setup();
    const { configId } = await call(configsRouter.create, { modelId }, ctx);
    const res = await call(configsRouter.calculate, { id: configId, lines: [{ ItemCode: "CFG", Quantity: 7, UnitPrice: 3 }] }, ctx);
    expect(res.batches[0]).toBe(7);
    expect(res.priced.candidates[0]!.perBatch.map((b) => b.batchQty)).toEqual([7, 100, 500]);
    // the price is not an engine field: the copy holds what the engine reads
    expect((await load(configId)).tables.lines).toEqual([{ ItemCode: "CFG", Quantity: 7 }]);
  });

  test("two lines to one resets the extras", async () => {
    const { ctx, modelId } = await setup();
    const { configId } = await call(configsRouter.create, { modelId }, ctx);
    await call(configsRouter.calculate, { id: configId, batches: [2] }, ctx);
    const two = await call(configsRouter.calculate, { id: configId, lines: [{ ItemCode: "CFG", Quantity: 3 }, { ItemCode: "cfg", Quantity: 1 }] }, ctx);
    expect(two.project.batches).toEqual([100, 500]);
    expect(two.batches).toEqual([1, 100, 500]);
    const one = await call(configsRouter.calculate, { id: configId, lines: [{ ItemCode: "CFG", Quantity: 100 }] }, ctx);
    expect(one.batches).toEqual([100, 500]);
  });

  test("select picks one design", async () => {
    const two: ModelDef = { ...TEST_MODEL, parameters: TEST_MODEL.parameters.map((p) => ({ ...p, defaultExpr: undefined })) };
    const { ctx, modelId } = await setup(two);
    const { configId } = await call(configsRouter.create, { modelId }, ctx);
    const view = await call(configsRouter.get, { id: configId }, ctx);
    expect(view.candidates.rows.length).toBeGreaterThan(1);
    expect(view.selection.pick).toBeNull();
    const res = await call(configsRouter.select, { configId, candidateIdx: 1 }, ctx);
    expect(res.selection.pick).toBe(1);
    expect(res.priced.pick).toBe(1);
    await expect(call(configsRouter.select, { configId, candidateIdx: 99 }, ctx)).rejects.toThrow();
  });

  test("a customer never reaches a configuration with no quotation", async () => {
    const { tid, modelId } = await setup();
    const { configId } = await makeConfiguration(tid, modelId);
    await expect(writableConfig(tid, configId, { userId: "x", side: "external", cardCode: "C1" })).rejects.toThrow();
    expect(await writableConfig(tid, configId, { userId: "x", side: "internal" })).toEqual({ quotationId: null });
  });

  test("an unposted configuration older than 7 days goes when another is created", async () => {
    const { tid, ctx, modelId } = await setup();
    const { configId: old } = await makeConfiguration(tid, modelId, { updatedAt: new Date(Date.now() - 8 * 86_400_000) });
    const { configId: recent } = await makeConfiguration(tid, modelId, { updatedAt: new Date(Date.now() - 6 * 86_400_000) });
    const q = await makeQuotation(tid, { b1DocEntry: 5 });
    const { configId: posted } = await makeConfiguration(tid, modelId, { quotationId: q.id, updatedAt: new Date(Date.now() - 30 * 86_400_000) });
    await call(configsRouter.create, { modelId }, ctx);
    const left = (await db.select({ id: configuration.id }).from(configuration).where(eq(configuration.tenantId, tid))).map((r) => r.id);
    expect(left).not.toContain(old);
    expect(left).toContain(recent);
    expect(left).toContain(posted);
  });

  test("a formula reads lines_count", async () => {
    const def: ModelDef = { ...TEST_MODEL, parameters: [...TEST_MODEL.parameters, { key: "n", label: "N", type: "number", ui: "input", defaultExpr: "lines_count" }] };
    def.structure = { sections: [{ ...def.structure.sections[0]!, groups: [{ ...def.structure.sections[0]!.groups[0]!, params: ["material", "coated", "n"] }] }] };
    def.computed = [];
    const { ctx, modelId } = await setup(def);
    const { configId } = await call(configsRouter.create, { modelId, lines: [{ ItemCode: "CFG", Quantity: 2 }, { ItemCode: "CFG", Quantity: 1 }] }, ctx);
    const view = await call(configsRouter.get, { id: configId }, ctx);
    expect(view.form.fields.n?.value).toBe(2);
  });

  test("similar matches one probe per line", async () => {
    const { tid, ctx, modelId } = await setup();
    const [md] = await db.insert(configMasterdata).values({
      tenantId: tid, name: "past", kind: "query", query: { target: "b1", query: { entitySet: "Items" }, columns: ["part", "mat"] },
    }).returning({ id: configMasterdata.id });
    await fill(tid, "masterdata", md!.id, null, (async function* () { yield [{ part: "P-2", mat: "alu" }, { part: "Z", mat: "x" }]; })());
    const def: ModelDef = { ...TEST_MODEL, history: { table: "past", display: ["part"], mappings: [{ table: "lines", param: "U_CF_ItemCode", column: "part", match: "exact", weight: 1 }] } };
    await db.update(configModel).set({ definition: def }).where(eq(configModel.id, modelId));
    const { configId } = await call(configsRouter.create, { modelId, lines: [{ ItemCode: "CFG", Quantity: 1, U_CF_ItemCode: "P-1" }, { ItemCode: "CFG", Quantity: 1, U_CF_ItemCode: "P-2" }] }, ctx);
    const res = await call(configsRouter.similar, { id: configId, entries: {} }, ctx);
    expect(res.results.map((r) => [r.display.part, r.line])).toEqual([["P-2", 1]]);
    await forget(tid);
  });
});

// The acceptance criterion of the masterdata-cache rewrite: this tenant has NO sap_connection row,
// so any read that reached for the agent would throw SERVICE_UNAVAILABLE (agent not configured).
// Nothing is injected here — calculateProject builds its own rowCache and goes to Postgres.
describe.skipIf(!process.env.DATABASE_URL)("calculating with no agent at all", () => {
  const offlineTenant = `test-offline-${crypto.randomUUID()}`;

  afterAll(async () => {
    await forget(offlineTenant);
    await db.delete(quotation).where(eq(quotation.tenantId, offlineTenant));
    await db.delete(configModel).where(eq(configModel.tenantId, offlineTenant));
    await db.delete(configMasterdata).where(eq(configMasterdata.tenantId, offlineTenant));
  });

  test("options and BOM prices both come out of the cache", async () => {
    const cache = async (name: string, rows: Record<string, unknown>[], columns: string[]) => {
      const [md] = await db.insert(configMasterdata).values({
        tenantId: offlineTenant, name, kind: "query",
        // No syncMinutes: nothing may decide this is stale and go looking for an agent mid-test.
        query: { target: "b1", query: { entitySet: "Items" }, columns },
      }).returning({ id: configMasterdata.id });
      await fill(offlineTenant, "masterdata", md!.id, null, (async function* () { yield rows; })());
    };
    await cache("items", [{ ItemCode: "A" }, { ItemCode: "B" }], ["ItemCode"]);
    await fill(offlineTenant, "price_list", "1", null, (async function* () { yield [{ ItemCode: "BODY", Price: 3 }]; })());

    const [m] = await db.insert(configModel)
      .values({ tenantId: offlineTenant, name: model.name, definition: model })
      .returning({ id: configModel.id });
    const id = await block(offlineTenant, m!.id, { name: "offline", batches: [10], entries: {} });

    expect((await calculateProject(offlineTenant, id)).state).toBe("current");
    const [stored] = await db.select().from(configuration).where(eq(configuration.id, id));
    expect(stored!.candidates).toHaveLength(4); // 2 sizes × 2 grades — the grades came from the cache

    const outputs = stored!.candidates.find((c) => c.assignment.size === "S")!.perBatch[0]!.outputs;
    expect(outputs.unitCost).toBeCloseTo(5);   // material 3 from the cached ItemPrices, labour 2
    expect(outputs.unitPrice).toBeCloseTo(10);
  });

  test("a table that was never synced leaves the form renderable, not broken", async () => {
    // No cached rows and no sync state at all — the cold-start case.
    await db.insert(configMasterdata).values({
      tenantId: offlineTenant, name: "empty", kind: "query",
      query: { target: "b1", query: { entitySet: "Items" }, columns: ["ItemCode"] },
    });
    const def: ModelDef = {
      ...model,
      parameters: [{
        key: "grade", label: "Grade", type: "string", ui: "select",
        domain: { kind: "options", ref: { source: "query", table: "empty", valueCol: "ItemCode" } },
      }],
      structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["grade"] }] }] },
      bom: [],
      pricing: { margin: 0, quoteItemCode: "BOX", priceList: 1 },
    };
    const [m] = await db.insert(configModel)
      .values({ tenantId: offlineTenant, name: def.name, definition: def })
      .returning({ id: configModel.id });

    // The resolve succeeds — an unsynced table is an empty one, not an error. That is what keeps
    // every section, parameter and routing line on screen while the cache fills in behind.
    const lk = await cachedLookups(offlineTenant, await loadModel(offlineTenant, m!.id));
    expect(lk.tables.empty).toEqual({ columns: ["ItemCode"], rows: [] });
    expect(lk.domains.grade).toEqual([]);
  });
});
