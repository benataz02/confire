import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, configModel, configModelVersion } from "@confire/db";
import { diffModel, starterModel, type ModelDef } from "@confire/config-engine";
import { router } from "../orpc/router.ts";
import { call, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";

const VALID: ModelDef = TEST_MODEL;
const relabel = (d: ModelDef, key: string, label: string): ModelDef =>
  ({ ...d, parameters: d.parameters.map((p) => (p.key === key ? { ...p, label } : p)) });
const versionsOf = (modelId: string) =>
  db.select().from(configModelVersion).where(eq(configModelVersion.modelId, modelId)).orderBy(configModelVersion.version);
async function adminCtx() {
  const { tenantId, slug } = await makeTenant();
  const admin = await makeUser("admin", tenantId);
  return { tenantId, admin, ctx: { context: { headers: tenantHeaders(slug, admin.cookie) } } };
}

describe.skipIf(!process.env.DATABASE_URL)("models.save (integration)", () => {
  test("refuses a tenant visual written for another workspace", async () => {
    const { tenantId, slug } = await makeTenant(); // a `t…` slug, never hera
    const admin = await makeUser("admin", tenantId);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    const SHEET_INPUTS = { sheetLength: "1000", sheetWidth: "500", pieceLength: "120", pieceWidth: "70", gapX: "3", gapY: "3", marginX: "10", marginY: "10" };
    const [sec] = VALID.structure.sections;
    const withVisual: ModelDef = {
      ...VALID,
      visuals: [{ key: "hoja", kind: "hera.sheetLayout", inputs: SHEET_INPUTS }],
      structure: { sections: [{ ...sec!, groups: [{ ...sec!.groups[0]!, params: [...sec!.groups[0]!.params, "hoja"] }] }] },
    };
    const err = await call(router.models.create, { definition: withVisual }, ctx)
      .then(() => null, (e: unknown) => e as { data?: { issues?: { path: string }[] } });
    expect(err?.data?.issues?.map((i) => i.path)).toContain("visuals[0].kind");
  });

  test("two admins' patches of different parameters both stand; the answer is updatedAt and the version written", async () => {
    const { tenantId, slug } = await makeTenant();
    const admin = await makeUser("admin", tenantId);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    const created = await call(router.models.create, { definition: VALID }, ctx);

    // Both diffed against the definition they loaded, neither seeing the other's edit.
    const a = await call(router.models.save, { id: created.id, patch: diffModel(VALID, relabel(VALID, "material", "Mat")) }, ctx);
    await call(router.models.save, { id: created.id, patch: diffModel(VALID, relabel(VALID, "coated", "Coat")) }, ctx);
    expect(Object.keys(a)).toEqual(["updatedAt", "version"]);
    expect(a.version).toBe(2);

    const [row] = await db.select().from(configModel).where(eq(configModel.id, created.id));
    expect(row!.definition.parameters.map((p) => p.label)).toEqual(["Mat", "Coat"]);
    expect(row!.updatedAt.getTime()).toBeGreaterThanOrEqual(a.updatedAt.getTime());
  });

  test("refuses a patch whose merged model fails the gate, and stores nothing", async () => {
    const { tenantId, slug } = await makeTenant();
    const admin = await makeUser("admin", tenantId);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    const created = await call(router.models.create, { definition: VALID }, ctx);
    const broken = { ...VALID, parameters: VALID.parameters.map((p) => (p.key === "coated" ? { ...p, visibleWhen: "nope" } : p)) };

    await expect(call(router.models.save, { id: created.id, patch: diffModel(VALID, broken) }, ctx)).rejects.toThrow("Model has errors");
    const [row] = await db.select().from(configModel).where(eq(configModel.id, created.id));
    expect(row!.definition.parameters[1]!.visibleWhen).toBeUndefined();
  });

  test("the portal columns save alone without moving updatedAt; a definition change moves it", async () => {
    const { tenantId, slug } = await makeTenant();
    const admin = await makeUser("admin", tenantId);
    const ctx = { context: { headers: tenantHeaders(slug, admin.cookie) } };
    const created = await call(router.models.create, { definition: VALID, portal: false, portalPricing: "request" }, ctx);

    const published = await call(router.models.save, { id: created.id, patch: {}, portal: true, portalPricing: "indicative" }, ctx);
    const [row] = await db.select().from(configModel).where(eq(configModel.id, created.id));
    expect(row!.portal).toBe(true);
    expect(row!.portalPricing).toBe("indicative");
    expect(published.updatedAt.getTime()).toBe(created.updatedAt.getTime());
    expect(row!.updatedAt.getTime()).toBe(created.updatedAt.getTime());

    const renamed = await call(router.models.save, { id: created.id, patch: { name: "Renamed" } }, ctx);
    expect(renamed.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    const [after] = await db.select().from(configModel).where(eq(configModel.id, created.id));
    expect(after!.portal).toBe(true);
  });

  test("another tenant's model is not found", async () => {
    const mine = await makeTenant();
    const other = await makeTenant();
    const admin = await makeUser("admin", mine.tenantId);
    const [m] = await db.insert(configModel).values({ tenantId: other.tenantId, name: "X", definition: VALID }).returning({ id: configModel.id });
    await expect(call(router.models.save, { id: m!.id, patch: { name: "Mine" } }, { context: { headers: tenantHeaders(mine.slug, admin.cookie) } }))
      .rejects.toThrow();
    const [row] = await db.select().from(configModel).where(eq(configModel.id, m!.id));
    expect(row!.name).toBe("X");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("model versions (integration)", () => {
  test("create writes version 1; a save writes the merged snapshot and the parts it changed", async () => {
    const { admin, ctx } = await adminCtx();
    const created = await call(router.models.create, { definition: VALID }, ctx);
    await call(router.models.save, { id: created.id, patch: diffModel(VALID, relabel(VALID, "material", "Mat")) }, ctx);
    const v = await versionsOf(created.id);
    expect(v.map((x) => [x.version, x.kind])).toEqual([[1, "create"], [2, "save"]]);
    expect(v[0]!.changed).toBeNull();
    expect(v[1]!.changed).toEqual(["parameters"]);
    expect(v[1]!.definition.parameters[0]!.label).toBe("Mat");
    expect(v[1]!.savedBy).toBe(admin.userId);
  });

  test("a save that changes nothing writes no version; a portal-only save writes one", async () => {
    const { ctx } = await adminCtx();
    const created = await call(router.models.create, { definition: VALID }, ctx);
    await call(router.models.save, { id: created.id, patch: {} }, ctx);
    expect(await versionsOf(created.id)).toHaveLength(1);
    await call(router.models.save, { id: created.id, patch: {}, portal: true }, ctx);
    const v = await versionsOf(created.id);
    expect(v).toHaveLength(2);
    expect(v[1]!.changed).toEqual(["portal"]);
    expect(v[1]!.portal).toBe(true);
    expect(v[1]!.definition).toEqual(v[0]!.definition);
  });

  test("two concurrent saves get consecutive version numbers", async () => {
    const { ctx } = await adminCtx();
    const created = await call(router.models.create, { definition: VALID }, ctx);
    await Promise.all([
      call(router.models.save, { id: created.id, patch: diffModel(VALID, relabel(VALID, "material", "Mat")) }, ctx),
      call(router.models.save, { id: created.id, patch: diffModel(VALID, relabel(VALID, "coated", "Coat")) }, ctx),
    ]);
    expect((await versionsOf(created.id)).map((x) => x.version)).toEqual([1, 2, 3]);
  });

  test("a duplicate's first version is a copy naming its source", async () => {
    const { ctx } = await adminCtx();
    const created = await call(router.models.create, { definition: VALID }, ctx);
    await call(router.models.save, { id: created.id, patch: { name: "Source" } }, ctx);
    const copy = await call(router.models.duplicate, { id: created.id }, ctx);
    const [c, more] = await versionsOf(copy.id);
    expect(more).toBeUndefined();
    expect(c).toMatchObject({ version: 1, kind: "copy", detail: { fromModelId: created.id, fromName: "Source", fromVersion: 2 } });
    expect(c!.definition.name).toBe(copy.name);
  });

  test("a save carrying restoredFrom records it; an unknown version is refused and nothing is stored", async () => {
    const { ctx } = await adminCtx();
    const { id } = await call(router.models.create, { definition: VALID }, ctx);
    const relabelled = relabel(VALID, "material", "Mat");
    await call(router.models.save, { id, patch: diffModel(VALID, relabelled) }, ctx);
    await call(router.models.save, { id, patch: diffModel(relabelled, VALID), restoredFrom: 1 }, ctx);
    const v = await versionsOf(id);
    expect(v[2]!.detail).toEqual({ restoredFrom: 1 });
    expect(v[2]!.definition).toEqual(v[0]!.definition);
    await expect(call(router.models.save, { id, patch: { name: "X" }, restoredFrom: 99 }, ctx)).rejects.toThrow("No such version");
    expect(await versionsOf(id)).toHaveLength(3);
    const [row] = await db.select().from(configModel).where(eq(configModel.id, id));
    expect(row!.name).toBe(VALID.name);
  });

  test("a restore the gate now refuses writes no version", async () => {
    const { ctx } = await adminCtx();
    const { id } = await call(router.models.create, { definition: VALID }, ctx);
    const broken = { ...VALID, parameters: VALID.parameters.map((p) => (p.key === "coated" ? { ...p, visibleWhen: "nope" } : p)) };
    await expect(call(router.models.save, { id, patch: diffModel(VALID, broken), restoredFrom: 1 }, ctx)).rejects.toThrow("Model has errors");
    expect(await versionsOf(id)).toHaveLength(1);
  });

  test("versions lists newest first with the saver's name; version returns one snapshot; other tenants see nothing", async () => {
    const { admin, ctx } = await adminCtx();
    const other = await adminCtx();
    const { id } = await call(router.models.create, { definition: VALID }, ctx);
    await call(router.models.save, { id, patch: { name: "Renamed" } }, ctx);
    const list = await call(router.models.versions, { id }, ctx);
    expect(list.map((x) => x.version)).toEqual([2, 1]);
    expect(list[0]).toMatchObject({ kind: "save", changed: ["name"], detail: null, savedByName: admin.email });
    expect(list[0]!.savedAt).toBeInstanceOf(Date);
    const one = await call(router.models.version, { id, version: 1 }, ctx);
    expect(one).toMatchObject({ version: 1, definition: VALID, portal: false, portalPricing: "request" });
    await expect(call(router.models.versions, { id }, other.ctx)).rejects.toThrow();
    await expect(call(router.models.version, { id, version: 1 }, other.ctx)).rejects.toThrow();
    await expect(call(router.models.version, { id, version: 9 }, ctx)).rejects.toThrow();
  });

  test("a model inserted without versions lists none, and its next save is version 1", async () => {
    const { tenantId, ctx } = await adminCtx();
    const [m] = await db.insert(configModel).values({ tenantId, name: "Bare", definition: VALID }).returning({ id: configModel.id });
    expect(await call(router.models.versions, { id: m!.id }, ctx)).toEqual([]);
    await call(router.models.save, { id: m!.id, patch: { name: "Saved" } }, ctx);
    expect((await versionsOf(m!.id)).map((x) => [x.version, x.kind])).toEqual([[1, "save"]]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("models.check (integration)", () => {
  test("check: the gate's issues for a draft, a patch's added ones, nothing written", async () => {
    const { tenantId, ctx } = await adminCtx();
    const before = await db.select().from(configModel).where(eq(configModel.tenantId, tenantId));
    const r = await call(router.models.check, { definition: starterModel("") as never }, ctx);
    expect(r.issues.map((i) => i.path).sort()).toEqual(["pricing.priceList", "pricing.quoteItemCode"]);
    expect(r.added).toEqual([]);
    const p = await call(router.models.check, {
      definition: starterModel("") as never,
      // A parameter exists only while a group places it (applyModelPatch's keepPlaced), so it comes with its structure.
      patch: {
        parameters: { upsert: [{ key: "w", label: "W", type: "number", ui: "input", defaultExpr: "nope +" }] },
        structure: { sections: [{ key: "main", title: "General", groups: [{ key: "g", title: "", params: ["w"] }] }] },
      },
    }, ctx);
    expect(p.added.some((i) => i.path === "parameters[0].defaultExpr")).toBe(true);
    expect(p.added.map((i) => i.path)).not.toContain("pricing.priceList"); // already there: not added
    expect(p.definition.parameters.map((x) => x.key)).toEqual(["w"]);
    expect(await db.select().from(configModel).where(eq(configModel.tenantId, tenantId))).toEqual(before);
  });

  test("check is admin-only", async () => {
    const { tenantId, slug } = await makeTenant();
    const member = await makeUser("member", tenantId);
    const ctx = { context: { headers: tenantHeaders(slug, member.cookie) } };
    await expect(call(router.models.check, { definition: starterModel("") as never }, ctx)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe.skipIf(!process.env.DATABASE_URL)("the save gate's tenant rules", () => {
  /** The cached Quotations schema, its DocumentLines carrying Lengh1 (a number) and ItemCode (text). */
  const LINES_SCHEMA = {
    name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
    fields: [{ name: "DocumentLines", kind: "collection", edmType: "Collection(SAPB1.DocumentLine)", fields: [
      { name: "ItemCode", kind: "string", edmType: "Edm.String", label: "Item" },
      { name: "Lengh1", kind: "number", edmType: "Edm.Double", label: "Length" },
    ] }],
  };
  const issuesOf = (p: Promise<unknown>) => p.then(() => [], (e: { data?: { issues?: { path: string; message: string }[] } }) => e.data?.issues ?? []);

  test("one model per quote item, case-blind", async () => {
    const { ctx } = await adminCtx();
    const first = await call(router.models.create, { definition: { ...VALID, name: "A", pricing: { ...VALID.pricing, quoteItemCode: "CFG" } } }, ctx);
    const issues = await issuesOf(call(router.models.create, { definition: { ...VALID, name: "B", pricing: { ...VALID.pricing, quoteItemCode: "cfg" } } }, ctx));
    expect(issues).toContainEqual({ path: "pricing.quoteItemCode", message: "'cfg' is already the quote item of model 'A'." });
    // its own item is no clash on a save of itself
    await call(router.models.save, { id: first.id, patch: diffModel(first.definition, relabel(first.definition, "material", "Mat")) }, ctx);
    const other = await call(router.models.create, { definition: { ...VALID, name: "C", pricing: { ...VALID.pricing, quoteItemCode: "OTHER" } } }, ctx);
    const moved = { ...other.definition, pricing: { ...other.definition.pricing, quoteItemCode: "CFG" } };
    expect((await issuesOf(call(router.models.save, { id: other.id, patch: diffModel(other.definition, moved) }, ctx))).map((i) => i.path)).toContain("pricing.quoteItemCode");
  });

  test("a formula's line field is checked against SAP's cached quotation lines", async () => {
    const { tenantId, ctx } = await adminCtx();
    await seedCache(tenantId, "schema", "Quotations", LINES_SCHEMA);
    const withLines = (expr: string): ModelDef => ({ ...VALID, computed: [{ key: "len", expr }] });
    await call(router.models.create, { definition: withLines("lines_Lengh1 / lines_count") }, ctx);
    const issues = await issuesOf(call(router.models.create, { definition: { ...withLines("lines_Nope"), pricing: { ...VALID.pricing, quoteItemCode: "X2" } } }, ctx));
    expect(issues).toContainEqual(expect.objectContaining({ path: "computed[0].expr", message: "SAP's quotation lines have no number field 'Nope'." }));
  });
});
