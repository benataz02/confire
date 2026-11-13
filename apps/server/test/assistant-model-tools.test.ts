import { describe, expect, test } from "bun:test";
import { starterModel, type ModelDef } from "@confire/config-engine";
import { router } from "../src/orpc/router.ts";
import { chatTools, type ToolCtx } from "../src/assistant/tools.ts";
import { eq } from "drizzle-orm";
import { db, configMasterdata } from "@confire/db";
import { LIST_CAP } from "../src/assistant/tools.ts";
import { CHANGES_CAP, MASTERDATA_TOOLS, MODEL_TOOLS, ModelPropZ } from "../src/assistant/model-tools.ts";
import { newThread } from "../src/assistant/threads.ts";
import { call, makeTenant, makeUser, tenantHeaders } from "./harness.ts";

// The model skill's tools (spec 2026-11-13-model-assistant-design.md §4, §6): admin-only, they read
// the builder's draft and answer patches the panel applies; nothing is saved.

/** A model a builder would save: a price list and a quote item, and `mat` over the Materials table. */
function valid(): ModelDef {
  const d = starterModel("Cable");
  d.pricing = { margin: 20, quoteItemCode: "CFG", priceList: 1 };
  d.parameters = [{ key: "mat", label: "Material", type: "string", ui: "select", domain: { kind: "options", ref: { source: "table", table: "Materials" } } }];
  d.structure.sections[0]!.groups[0]!.params = ["mat", "items"];
  return d;
}

/** A new parameter with the structure placing it: applyModelPatch drops a parameter no group places. */
const addParam = (d: ModelDef, key: string, more: Record<string, unknown> = {}) => ({
  parameters: { upsert: [{ key, label: key.toUpperCase(), type: "number", ui: "input", ...more }] },
  structure: { sections: d.structure.sections.map((s, i) => (i ? s : { ...s, groups: [{ key: `g_${key}`, title: "", params: [key] }, ...s.groups] })) },
});

describe.skipIf(!process.env.DATABASE_URL)("the model tools", () => {
  async function world() {
    const { tenantId, slug } = await makeTenant();
    const admin = await makeUser("admin", tenantId);
    const member = await makeUser("member", tenantId);
    const headers = tenantHeaders(slug, admin.cookie);
    const cx = { context: { headers } };
    const md = await call(router.masterdata.save, {
      name: "Materials", kind: "table",
      columns: [{ key: "code", label: "Code", type: "string" }, { key: "name", label: "Name", type: "string" }],
      rows: [["S", "Steel"]],
    }, cx);
    const created = await call(router.models.create, { definition: valid() }, cx);
    const thread = await newThread(tenantId, admin.userId);
    const ctx = (h = headers, model?: ToolCtx["model"]): ToolCtx => ({
      headers: h, tenantId, userId: admin.userId, thread, taint: { client: false },
      meter: { tenantId, userId: admin.userId, threadId: thread.id, projectId: null, kind: "chat" },
      ...(model ? { model } : {}),
    });
    const page = ctx(headers, { id: created.id, definition: valid(), dirty: false });
    const tool = (name: string, c: ToolCtx = page) => {
      const t = chatTools(c).find((x) => x.name === name)!;
      return (input: unknown) => (t as unknown as { execute: (i: unknown) => Promise<any> }).execute(input);
    };
    return { tenantId, slug, cx, headers, member, md, modelId: created.id, page, ctx, tool };
  }

  test("model_get answers the page's draft and its issues", async () => {
    const w = await world();
    const r = await w.tool("model_get")({});
    expect(r).toMatchObject({ modelId: w.modelId, dirty: false, issues: [] });
    expect(r.definition.name).toBe("Cable");
  });

  test("model_edit applies a clean patch and lays a second over the first", async () => {
    const w = await world();
    const first = await w.tool("model_edit")({ patch: addParam(valid(), "len") });
    expect(first).toMatchObject({ applied: true, modelId: w.modelId, open: [] });
    await w.tool("model_edit")({ patch: addParam(w.page.draft!.definition, "wid") });
    expect(w.page.draft!.definition.parameters.map((p) => p.key).sort()).toEqual(["len", "mat", "wid"]);
  });

  test("model_edit refuses a patch that adds a problem, naming it", async () => {
    const w = await world();
    await expect(w.tool("model_edit")({ patch: addParam(valid(), "bad", { defaultExpr: "nope +" }) })).rejects.toThrow(/Not applied.*parameters\[/);
    expect(w.page.draft).toBeUndefined();
  });

  test('model_edit on "new" starts from the starter', async () => {
    const w = await world();
    const r = await w.tool("model_edit", w.ctx())({ modelId: "new", patch: { name: "Conveyor" } });
    expect(r).toMatchObject({ applied: true, modelId: "new" });
    expect(r.open.map((i: { path: string }) => i.path)).toContain("pricing.priceList");
  });

  test("model_edit may leave the quote item empty for the admin: it stays open, never refused", async () => {
    const w = await world();
    const r = await w.tool("model_edit", w.ctx())({ modelId: "new", patch: { name: "Shelf", pricing: { margin: 25, quoteItemCode: "" } } });
    expect(r).toMatchObject({ applied: true, modelId: "new" });
    expect(r.open.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(["pricing.quoteItemCode", "pricing.priceList"]));
  });

  test("the page's draft may fail ModelDefZ", async () => {
    const w = await world();
    expect(() => ModelPropZ.parse({ id: null, definition: starterModel(""), dirty: true })).not.toThrow();
    const r = await w.tool("model_get", w.ctx(w.headers, { id: null, definition: starterModel(""), dirty: true }))({});
    expect(r.modelId).toBe("new");
    expect(r.issues.map((i: { path: string }) => i.path)).toContain("pricing.quoteItemCode");
  });

  test("model_versions lists, and answers changes against the previous or a given version", async () => {
    const w = await world();
    const relabelled = valid();
    relabelled.parameters[0]!.label = "Stuff";
    await call(router.models.save, { id: w.modelId, patch: { parameters: { upsert: [relabelled.parameters[0]!] } } }, w.cx);
    expect((await w.tool("model_versions")({ modelId: w.modelId })).versions).toHaveLength(2);
    const v2 = await w.tool("model_versions")({ modelId: w.modelId, version: 2 });
    expect(v2.changes).toContainEqual(expect.objectContaining({ path: "parameters[].label", area: "params", before: "Material", after: "Stuff" }));
    const back = await w.tool("model_versions")({ modelId: w.modelId, version: 1, against: 2 });
    expect(back.changes).toContainEqual(expect.objectContaining({ path: "parameters[].label", before: "Stuff", after: "Material" }));
    expect((await w.tool("model_versions")({ modelId: w.modelId, version: 1 })).first).toBe(true);
  });

  test("model_versions caps its changes", async () => {
    const w = await world();
    const big = valid();
    const keys = Array.from({ length: 120 }, (_, i) => `p${i}`);
    big.parameters.push(...keys.map((key) => ({ key, label: key, type: "number" as const, ui: "input" as const })));
    big.structure.sections[0]!.groups.unshift({ key: "many", title: "", params: keys });
    await call(router.models.save, { id: w.modelId, patch: { parameters: { upsert: big.parameters.slice(1) }, structure: big.structure } }, w.cx);
    const r = await w.tool("model_versions")({ modelId: w.modelId, version: 2 });
    expect(r.changes).toHaveLength(CHANGES_CAP);
    expect(r.total).toBeGreaterThan(CHANGES_CAP);
  });

  test("model_restore refuses unsaved edits and answers a renamed table as an issue", async () => {
    const w = await world();
    const dirty = w.ctx(w.headers, { id: w.modelId, definition: valid(), dirty: true });
    await expect(w.tool("model_restore", dirty)({ modelId: w.modelId, version: 1 })).rejects.toThrow(/unsaved edits/);
    await call(router.masterdata.save, { id: w.md.id, name: "Stock", kind: "table", columns: [{ key: "code", label: "Code", type: "string" }, { key: "name", label: "Name", type: "string" }], rows: [["S", "Steel"]] }, w.cx);
    const r = await w.tool("model_restore")({ modelId: w.modelId, version: 1 });
    expect(r.restore).toEqual({ modelId: w.modelId, version: 1 });
    expect(r.issues.some((i: { message: string }) => i.message.includes("Materials"))).toBe(true);
  });

  test("a model of another workspace is refused", async () => {
    const w = await world();
    const other = await world();
    await expect(w.tool("model_get", w.ctx())({ modelId: other.modelId })).rejects.toThrow();
  });

  test("every model tool refuses a member", async () => {
    const w = await world();
    const m = w.ctx(tenantHeaders(w.slug, w.member.cookie), { id: w.modelId, definition: valid(), dirty: false });
    const inputs: Record<string, unknown> = {
      model_get: {}, model_edit: { patch: { name: "X" } }, model_versions: { modelId: w.modelId }, model_restore: { modelId: w.modelId, version: 1 },
    };
    for (const n of MODEL_TOOLS) await expect(w.tool(n, m)(inputs[n])).rejects.toThrow();
  });

  test("masterdata_list caps a table's rows", async () => {
    const w = await world();
    await call(router.masterdata.save, {
      id: w.md.id, name: "Materials", kind: "table",
      columns: [{ key: "code", label: "Code", type: "string" }, { key: "name", label: "Name", type: "string" }],
      rows: Array.from({ length: 30 }, (_, i) => [`C${i}`, `N${i}`]),
    }, w.cx);
    const list = await w.tool("masterdata_list")({});
    const m = list.find((x: { name: string }) => x.name === "Materials");
    expect(m.rows).toHaveLength(LIST_CAP);
    expect(m.rowTotal).toBe(30);
  });

  test("masterdata_propose answers before → after and writes nothing", async () => {
    const w = await world();
    const count = async () => (await db.select().from(configMasterdata).where(eq(configMasterdata.tenantId, w.tenantId))).length;
    const n = await count();
    const after = {
      id: w.md.id, name: "Materials", kind: "table",
      columns: [{ key: "code", label: "Code", type: "string" }, { key: "name", label: "Name", type: "string" }],
      rows: [["S", "Steel"], ["A", "Aluminium"]],
    };
    const r = await w.tool("masterdata_propose")({ masterdata: after });
    expect(r.proposal).toMatchObject({ op: "update", before: { name: "Materials" }, after });
    expect(await count()).toBe(n);
    const created = await w.tool("masterdata_propose")({ masterdata: { ...after, id: undefined, name: "Finishes" } });
    expect(created.proposal.op).toBe("create");
    expect(created.proposal.before).toBeUndefined();
  });

  test("masterdata_propose refuses a taken name and an unknown id", async () => {
    const w = await world();
    const cols = [{ key: "code", label: "Code", type: "string" }];
    await expect(w.tool("masterdata_propose")({ masterdata: { name: "Materials", kind: "table", columns: cols, rows: [] } })).rejects.toThrow(/exists/);
    await expect(w.tool("masterdata_propose")({ masterdata: { id: crypto.randomUUID(), name: "X", kind: "table", columns: cols, rows: [] } })).rejects.toThrow(/No masterdata/);
  });

  test("every masterdata tool refuses a member", async () => {
    const w = await world();
    const m = w.ctx(tenantHeaders(w.slug, w.member.cookie));
    const inputs: Record<string, unknown> = {
      masterdata_list: {}, masterdata_entities: { target: "b1" }, masterdata_fields: { target: "b1", entitySet: "Items" },
      masterdata_queryPage: { target: "b1", query: { entitySet: "Items" } },
      masterdata_propose: { masterdata: { name: "Y", kind: "table", columns: [{ key: "k", label: "K", type: "string" }], rows: [] } },
    };
    for (const n of MASTERDATA_TOOLS) await expect(w.tool(n, m)(inputs[n])).rejects.toThrow();
  });
});
