import { afterAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import type { InferRouterInputs } from "@orpc/server";
import { db, configMasterdata, configModel, configuration, request } from "@confire/db";
import { fill } from "../sap/sap-cache.ts";
import type { ModelDef } from "@confire/config-engine";
import type { DocLine } from "@confire/db";
import { priceLines } from "@confire/db/draft-lines";
import { liveProject, recalculate } from "./config-project.ts";
import { pricedOf } from "./config-quote.ts";
import { configsRouter } from "./router.ts";
import { submit, type Actor } from "../lifecycle/lifecycle.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { call, makeConfiguration, makeQuotation, makeRequest, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

// A configuration's process through the real procedures (spec 2026-10-24; configure-lines spec §5.4): the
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
  structure: { sections: [{ key: "main", title: "Main", groups: [{ key: "g", title: "G", params: ["size", "note", "fixed"] }, { key: "holes_g", title: "", params: ["holes"] }] }] },
  computed: [],
  tables: [
    { role: "calc", key: "holes", title: "Holes", columns: [{ key: "d", label: "D", type: "number", cell: { kind: "input" } }] },
  ],
  constraints: [],
  bom: [{ itemCode: '"BODY"', qty: 'size == "S" ? 1 : 2' }],
  routing: [],
  pricing: { margin: 50, quoteItemCode: "BOX", priceList: 1 },
  batchDefaults: [10, 20],
};
/** Two lines configured together: the extras multiply their quantities. */
const LINES: DocLine[] = [{ ItemCode: "BOX", Quantity: 1 }, { ItemCode: "BOX", Quantity: 2 }];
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
  /** A configuration with no quotation, over LINES (regular batch 1, extras 10 and 20). */
  const create = async (lines: DocLine[] = LINES) => (await call(configsRouter.create, { modelId: m!.id, lines }, ctx)).configId;
  /** A refill landing after the calculation, in the database only — the lookup cache must see it
   *  from there, as another process's would. The pause puts its changedAt past the calculation. */
  const sync = async (p: number) => {
    await Bun.sleep(5);
    await setPrice(p);
  };
  const calc = (input: InferRouterInputs<typeof configsRouter>["calculate"]) => call(configsRouter.calculate, input, ctx);
  return { tenantId, ctx, staff, modelId: m!.id, create, sync, calc };
}

const load = async (id: string) => (await db.select().from(configuration).where(eq(configuration.id, id)))[0]!;
const codes = (v: { missing: { code: string }[] }) => v.missing.map((m) => m.code);

describe.skipIf(!process.env.DATABASE_URL)("the configuration process", () => {
  test("a patch writes only its own fields; tables per table; set then unset; two writers at once", async () => {
    const s = await setup();
    const id = await s.create();
    const v1 = await s.calc({ id, set: { size: "S" }, tables: { holes: [{ d: 1 }] } });
    expect(v1.project.entries).toEqual({ size: "S" });

    const v2 = await s.calc({ id, set: { note: "x" } });
    expect(v2.project.entries).toEqual({ size: "S", note: "x" });
    expect(v2.project.tables).toMatchObject({ holes: [{ d: 1 }] });
    expect([v2.project.name, v2.project.batches, v2.project.tables.lines]).toEqual(["Priced box", [10, 20], LINES]);

    expect((await s.calc({ id, tables: { holes: [{ d: 2 }] } })).project.tables).toMatchObject({ holes: [{ d: 2 }] });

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
    const err = await s.calc({ id, name: "New name", set: { nope: 1, fixed: 2, size: ["S"] }, tables: { other: [], holes: [{ junk: 1 }] } })
      .then(() => null, (e: Error & { code?: string }) => e);
    expect(err?.code).toBe("BAD_REQUEST");
    for (const named of ["nope", "fixed", "size", "other", "junk"]) expect(err!.message).toContain(named);
    expect(await load(id)).toEqual(before);
  });

  test("the gate: no candidates while anything the enumerator cannot fill is missing; the call that fills the last one has them", async () => {
    const s = await setup();
    const id = await s.create();
    // The only gap is a required option parameter the enumerator fills: its options are the candidates.
    let v = await call(configsRouter.get, { id }, s.ctx);
    expect(codes(v)).toEqual(["param_required"]);
    expect([v.calculation.state, v.candidates.rows.length, v.costs.length, v.canEdit]).toEqual(["current", 2, 3, true]);
    v = await s.calc({ id, set: { note: "x" }, batches: [] });
    expect(v.batches).toEqual([1]);

    v = await s.calc({ id, set: { size: "S" }, batches: [10, 20] });
    expect([v.missing, v.calculation.state, v.candidates.rows.length, v.costs.length]).toEqual([[], "current", 1, 3]);
    // A required option parameter left open does not hold the calculation: its options are the
    // candidates. It is still missing, so nothing is priced until one is picked.
    v = await s.calc({ id, unset: ["size"] });
    expect([codes(v), v.calculation.state, v.candidates.rows.length]).toEqual([["param_required"], "current", 2]);
    expect(v.blocking).toEqual([]);
    const tagged = LINES.map((l) => ({ ...l, U_CF_Config: id }));
    expect(priceLines(tagged, v.priced)[0]!.UnitPrice).toBeUndefined();
    const priceAt = async (candidateIdx: number) =>
      priceLines(tagged, (await call(configsRouter.select, { configId: id, candidateIdx }, s.ctx)).priced)[0]!.UnitPrice;
    expect(await priceAt(0)).not.toEqual(await priceAt(1));
    v = await s.calc({ id, set: { size: "S" } });
    expect(v.candidates.rows).toHaveLength(1);

    // A rename feeds no figure: candidates and the pick stay.
    await call(configsRouter.select, { configId: id, candidateIdx: 0 }, s.ctx);
    v = await s.calc({ id, name: "Renamed" });
    expect([v.selection.pick, v.project.selection, v.candidates.rows.length]).toEqual([0, { candidateIdx: 0 }, 1]);

    // A name is the gate too (a row stored without one).
    await db.update(configuration).set({ name: "" }).where(eq(configuration.id, id));
    v = await call(configsRouter.get, { id }, s.ctx);
    expect(codes(v)).toEqual(["name_required"]);
  });

  test("a calculation that cannot complete keeps the inputs and says why", async () => {
    const broken: ModelDef = { ...PRICED, routing: [{ resource: "SAW", setupMin: "size", runMinPerUnit: "1", ratePerHour: "60" }] };
    const s = await setup(broken);
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "S" } });
    expect(v.project.entries).toEqual({ size: "S" });
    expect(v.calculation.state).toBe("failed");
    expect(v.calculation.message).toContain("setupMin");
    expect(v.candidates.rows).toEqual([]);
    // not stored: the next read tries again, and says so again
    expect((await call(configsRouter.get, { id }, s.ctx)).calculation.state).toBe("failed");
  });

  test("staleness: a price sync and a model edit reach the candidates; a quoted configuration only once an edit empties it", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const price = (v: { candidates: { rows: { perBatch: { unitPrice: number }[] }[] } }) => v.candidates.rows[0]!.perBatch[0]!.unitPrice;
    expect(price(await s.calc({ id, set: { size: "S" } }))).toBeCloseTo(6); // 1 × 3, × 2

    await s.sync(5);
    expect(price(await call(configsRouter.get, { id }, s.ctx))).toBeCloseTo(10);

    await db.update(configModel).set({ definition: { ...PRICED, pricing: { ...PRICED.pricing, margin: 75 } }, updatedAt: later(2) })
      .where(eq(configModel.id, s.modelId));
    expect(price(await call(configsRouter.get, { id }, s.ctx))).toBeCloseTo(20);

    const posted = await makeQuotation(s.tenantId, { b1DocEntry: 1 });
    await db.update(configuration).set({ quotationId: posted.id }).where(eq(configuration.id, id));
    await s.sync(7);
    const v = await call(configsRouter.get, { id }, s.ctx);
    // Staff with Write on Quotations edit it from the quotation's edit; a price sync alone never moves it.
    expect([v.canEdit, price(v)]).toEqual([true, 20]);
    expect(price(await s.calc({ id, set: { size: "L" } }))).toBeCloseTo(7 * 2 * 4); // 2 × 7, × 4 at 75%
  });

  test("the configurator's Edit: a preview writes nothing; Save stores the edit and its pick; a write since is a conflict", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const stored = await s.calc({ id, set: { size: "S" } });
    const before = await load(id);
    const preview = await call(configsRouter.preview, { id, set: { size: "L", note: "x" }, pick: 0 }, s.ctx);
    expect(preview.project.entries).toMatchObject({ size: "L", note: "x" });
    expect(preview.candidates.rows[0]!.perBatch[0]!.unitPrice).toBeCloseTo(12); // 2 × 3, × 2
    expect(preview.selection.pick).toBe(0);
    const after = await load(id);
    expect([after.entries, after.updatedAt, after.candidates]).toEqual([before.entries, before.updatedAt, before.candidates]);

    const version = new Date(stored.project.updatedAt).toISOString();
    const saved = await call(configsRouter.save, { id, version, set: { size: "L" }, pick: 0 }, s.ctx);
    expect(saved.project.entries).toMatchObject({ size: "L" });
    expect(saved.selection.pick).toBe(0);
    expect((await load(id)).selection).toEqual({ candidateIdx: 0 });
    // The edit began before that Save: its own Save is refused.
    expect(await call(configsRouter.save, { id, version, set: { note: "late" } }, s.ctx).then(() => "ok", (e: { code: string }) => e.code)).toBe("CONFLICT");
  });

  test("a refill with unchanged prices keeps the calculation and its selection", async () => {
    const s = await setup(PRICED, 3);
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "S" } });
    expect(v.candidates.rows).toHaveLength(1);
    await call(configsRouter.select, { configId: id, candidateIdx: 0 }, s.ctx);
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
    const v = await s.calc({ id, set: { size: "S" } });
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
    await s.calc({ id, set: { size: "S" } });
    const before = await liveProject(s.tenantId, and(eq(configuration.id, id), eq(configuration.tenantId, s.tenantId))!, "internal");
    await s.calc({ id, set: { note: "late" } });

    const r = await recalculate(s.tenantId, before.row, before.model, before.lookups, { missing: [], conflicts: [] });
    expect(r.lost).toBe(true);
    const row = await load(id);
    expect(row.entries).toEqual({ size: "S", note: "late" });
    expect(row.candidates).toHaveLength(1); // the newer call's own calculation
  });

  test("one money unit: the view's costs are the priced lines, every quantity present", async () => {
    const s = await setup();
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "L" } });
    expect(v.costs.map((c) => c.batchQty)).toEqual([1, 10, 20]);
    const lines = priceLines(LINES.map((l) => ({ ...l, U_CF_Config: id })), v.priced);
    const at1 = v.costs[0]!;
    expect(at1.lines.map((r) => r!.quantity)).toEqual([1, 2]);
    at1.lines.forEach((r, i) => expect(r!.unitPrice).toBeCloseTo(lines[i]!.UnitPrice!, 8));
    expect(at1.price).toBeCloseTo(lines.slice(0, 2).reduce((a, l) => a + Math.round(l.Quantity * l.UnitPrice! * 100) / 100, 0), 8);
  });

  test("the extras are one offer: the lines are regular, the extras B1 alternatives right after them", async () => {
    const s = await setup();
    const id = await s.create();
    const v = await s.calc({ id, set: { size: "L" } });
    const lines = priceLines([...LINES.map((l) => ({ ...l, U_CF_Config: id })), { ItemCode: "PLAIN", Quantity: 1 }], v.priced);
    expect(lines.map((l) => [l.ItemCode, l.Quantity, l.LineType ?? "regular"])).toEqual([
      ["BOX", 1, "regular"], ["BOX", 2, "regular"],
      ["BOX", 10, "dlt_Alternative"], ["BOX", 20, "dlt_Alternative"],
      ["BOX", 20, "dlt_Alternative"], ["BOX", 40, "dlt_Alternative"],
      ["PLAIN", 1, "regular"],
    ]);
    const at10 = v.costs.find((c) => c.batchQty === 10)!;
    expect(lines[2]!.UnitPrice).toBeCloseTo(at10.lines[0]!.unitPrice, 8);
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
    const ok = await s.calc({ id, set: { size: "S" } });
    expect([ok.calculation.state, price(ok), ok.costs.length]).toEqual(["current", 6, 3]);

    const broken = await s.calc({ id, set: { size: "L" } });
    expect(broken.project.entries).toEqual({ size: "L" });
    expect(broken.form.conflicts.map((c) => c.message)).toEqual(["No large"]);
    expect(broken.calculation.state).toBe("waiting");
    expect(broken.project.calculatedAt).not.toBeNull();
    expect([price(broken), broken.costs.length, broken.candidates.rows.length]).toEqual([6, 3, 1]);
    // ...and nothing to price lines with while it is broken
    expect(broken.priced.candidates).toEqual([]);

    // A price sync while the rule is broken must not throw the last figures away.
    await s.sync(9);
    const held = await call(configsRouter.get, { id }, s.ctx);
    expect([held.calculation.state, price(held), held.form.conflicts.length]).toEqual(["waiting", 6, 1]);

    const fixed = await s.calc({ id, set: { size: "S" } });
    expect([fixed.calculation.state, fixed.form.conflicts, price(fixed)]).toEqual(["current", [], 18]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("a configuration of a request is its request's", () => {
  const quotationOf = async (id: string) =>
    (await db.select().from(request).where(eq(request.id, (await load(id)).requestId!)))[0]!;
  const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
  /** A customer's request's configuration: private to the customer unless submitted. */
  const portalConfig = async (s: Awaited<ReturnType<typeof setup>>, clientPrivate: boolean) => {
    const q = await makeRequest(s.tenantId, { cardCode: "C1", status: clientPrivate ? "private" : "submitted", lines: [{ ItemCode: "BOX", Quantity: 1 }] });
    return { q: q.id, id: (await makeConfiguration(s.tenantId, s.modelId, { requestId: q.id, lines: [{ ItemCode: "BOX", Quantity: 10 }] })).configId };
  };

  test("every staff write stamps the sent request: a withdraw is no longer the customer's", async () => {
    const s = await setup();
    const { id } = await portalConfig(s, false);
    let at = (await quotationOf(id)).updatedAt;
    await s.calc({ id, set: { size: "S" } });
    expect((await quotationOf(id)).updatedAt > at).toBe(true);
    at = (await quotationOf(id)).updatedAt;
    await call(configsRouter.select, { configId: id, candidateIdx: 0 }, s.ctx);
    expect((await quotationOf(id)).updatedAt > at).toBe(true);
  });

  test("a recalculation read before a submit writes nothing after it", async () => {
    const s = await setup();
    const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
    const { q, id } = await portalConfig(s, true);
    await db.update(configuration).set({ entries: { size: "S" } }).where(eq(configuration.id, id));
    const where = and(eq(configuration.id, id), eq(configuration.tenantId, s.tenantId))!;
    expect((await liveProject(s.tenantId, where, "external")).calculation.state).toBe("current");
    // A pick, then the read a slow calculation started from, then the customer's submit freezing it all.
    await db.update(configuration).set({ selection: { candidateIdx: 0 } }).where(eq(configuration.id, id));
    const before = await liveProject(s.tenantId, where, "external");
    const frozen = await load(id);
    await submit(s.tenantId, q, client, { expectUpdatedAt: (await quotationOf(id)).updatedAt });

    const r = await recalculate(s.tenantId, before.row, before.model, before.lookups, { missing: [], conflicts: [] });
    expect(r.lost).toBe(true);
    const after = await load(id);
    expect([after.selection, after.calculatedAt]).toEqual([frozen.selection, frozen.calculatedAt]);
  });

  test("staff never read a configuration of a private request; a submitted one is theirs", async () => {
    const s = await setup();
    const client: Actor = { userId: "c1", side: "external", cardCode: "C1" };
    const { q, id } = await portalConfig(s, true);
    expect(await codeOf(call(configsRouter.get, { id }, s.ctx))).toBe("NOT_FOUND");
    expect(await codeOf(s.calc({ id, set: { size: "S" } }))).toBe("NOT_FOUND");
    await submit(s.tenantId, q, client, { expectUpdatedAt: (await quotationOf(id)).updatedAt });
    expect((await s.calc({ id, set: { size: "S" } })).project.entries).toEqual({ size: "S" });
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

});
