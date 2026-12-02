import { describe, expect, test } from "bun:test";
import {
  checkModel, computeOutputs, ConstraintZ, enumerate, FUNCS, LookupRefZ, ModelDefZ, ParamZ, propagate, starterModel, TableColumnZ, TableDefZ, VISUALS,
  type ModelDef, type Param, type ResolvedLookups,
} from "@confire/config-engine";
import { resolveLookups, type MasterdataRow, type RowCache } from "../configurator/lookups.ts";
import { SaveZ } from "../masterdata/router.ts";
import { EXAMPLE_MASTERDATA, EXAMPLE_MODEL, modelGuide, TOPICS } from "./model-guide.ts";
import { SKILL_LIST } from "./skills.ts";
import { CHAT_TOOLS } from "./pages.ts";
import { chatTools, mcpTools } from "./tools.ts";

// The model guide (spec 2026-12-02-model-guide-design.md §6): its lists are the engine's, its worked
// example passes the save gate and computes, its pitfalls are what the engine does, and no reference
// workspace's names reach it.

/** Every topic, for a workspace with no visual kinds. */
const everything = (tenant = "acme") => [undefined, ...TOPICS].map((t) => modelGuide(t, tenant)).join("\n");

describe("the guide holds to the engine", () => {
  test("formulas names every function, and the guide calls nothing else one", () => {
    const formulas = modelGuide("formulas", "acme");
    for (const f of FUNCS) expect(formulas).toContain(`${f}(`);
    const named = new Set([...everything().matchAll(/\b([A-Z][A-Z0-9_]*)\(/g)].map((m) => m[1]!));
    expect([...named].filter((n) => !FUNCS.has(n))).toEqual([]);
  });

  test("every control, cell, rule, source, match and key of the model's schema is in some topic", () => {
    const text = everything();
    const ticked = (s: string) => text.includes(`\`${s}\``);
    const quoted = (s: string) => text.includes(`"${s}"`);
    const word = (s: string) => new RegExp(`\\b${s}\\b`).test(text);
    for (const ui of ParamZ.shape.ui.options) expect([ui, ticked(ui)]).toEqual([ui, true]);
    for (const k of TableColumnZ.shape.cell.options.map((o) => o.shape.kind.value)) expect([k, quoted(k)]).toEqual([k, true]);
    for (const k of ConstraintZ.options.map((o) => o.shape.kind.value)) expect([k, quoted(k)]).toEqual([k, true]);
    for (const k of TableDefZ.options.map((o) => o.shape.role.value)) expect([k, quoted(k)]).toEqual([k, true]);
    for (const k of LookupRefZ.options.map((o) => o.shape.source.value)) expect([k, quoted(k)]).toEqual([k, true]);
    for (const m of ["exact", "closeness", "contains"]) expect([m, ticked(m)]).toEqual([m, true]);
    for (const k of [...Object.keys(ParamZ.shape), ...Object.keys(ModelDefZ.shape), ...Object.keys(ModelDefZ.shape.pricing.shape)])
      expect([k, word(k)]).toEqual([k, true]);
  });

  test("visuals lists the workspace's own kinds, with their inputs and outputs, and none elsewhere", () => {
    const hera = modelGuide("visuals", "hera");
    const calc = VISUALS["hera.sheetLayout"]!;
    expect(hera).toContain("`hera.sheetLayout`");
    for (const k of [...Object.keys(calc.inputs), ...Object.keys(calc.outputs)]) expect(hera).toContain(`${k} (`);
    const other = modelGuide("visuals", "acme");
    expect(other).toContain("None");
    expect(other).not.toContain("sheetLayout");
  });

  test("no topic: the index of every topic and the workflow", () => {
    const index = modelGuide(undefined, "acme");
    for (const t of TOPICS) expect(index).toContain(`- ${t}:`);
    expect(index).toContain(modelGuide("workflow", "acme"));
  });
});

// --- The worked example ---------------------------------------------------------------------------

const known = EXAMPLE_MASTERDATA.map((m) => ({ name: m.name, columns: m.kind === "table" ? m.columns.map((c) => c.key) : m.query.columns }));
const PRICES: Record<string, number> = { "SHT-AL3": 42, "SHT-ACM4": 30, "INK-UV": 25 };
/** The example's masterdata as the cache would hold it: its tables whole, its queries' sample rows. */
const exampleRows: MasterdataRow[] = EXAMPLE_MASTERDATA.map((m) => m.kind === "table"
  ? { id: m.name, name: m.name, kind: "table", columns: m.columns, rows: m.rows }
  : { id: m.name, name: m.name, kind: "query", columns: [], rows: [], query: m.query });
const cache: RowCache = async (kind, key, q) => {
  const rows: Record<string, unknown>[] = kind === "price_list"
    ? Object.entries(PRICES).map(([ItemCode, Price]) => ({ ItemCode, Price }))
    : EXAMPLE_MASTERDATA.find((m) => m.name === key)?.sample ?? [];
  return q?.col ? rows.filter((r) => (q.values ?? []).map(String).includes(String(r[q.col!]))) : rows;
};
const GRID = { items: [{ itemcode: "PNL-0001", quantity: 1 }] };

describe("the worked example", () => {
  test("passes the save gate with its own masterdata", () => {
    expect(ModelDefZ.safeParse(EXAMPLE_MODEL).success).toBe(true);
    for (const m of EXAMPLE_MASTERDATA) expect(SaveZ.safeParse(m).success).toBe(true);
    expect(checkModel(EXAMPLE_MODEL, known, "acme")).toEqual([]);
  });

  test("propagates: a multicombo's default is its keys, a pick's columns read (a hidden one too)", async () => {
    const lookups = await resolveLookups(EXAMPLE_MODEL, exampleRows, cache);
    const p = propagate(EXAMPLE_MODEL, lookups, { material: "SHT-AL3" }, GRID);
    expect(p.values.printing).toEqual(["digital"]);
    expect(p.values.material_PurchaseUnitHeight).toBe(3);
    expect(p.values.material_ItemName).toBe("Aluminium sheet 3 mm");
    expect(p.values.sheetLength).toBe(2000);
    expect(p.values.partLength).toBe(300);
    expect(p.values.passes_speed).toBe(12);
    expect(p.visible.printOp).toBe(false);
    expect(p.conflicts).toEqual([]);
    // The one field left open on purpose, its options the catalogue's CUT group.
    expect(p.open).toEqual(["machiningOp"]);
    expect(p.domains.machiningOp!.map((o) => o.value).sort()).toEqual(["CUT-LASER", "CUT-ROUTER"]);
  });

  test("computes: every line priced and catalogued, both printings", async () => {
    const lookups = await resolveLookups(EXAMPLE_MODEL, exampleRows, cache);
    const e = enumerate(EXAMPLE_MODEL, lookups, { material: "SHT-AL3" }, 200, GRID);
    expect(e.candidates.map((c) => c.machiningOp).sort()).toEqual(["CUT-LASER", "CUT-ROUTER"]);
    for (const c of e.candidates) {
      const out = computeOutputs(EXAMPLE_MODEL, lookups, c, 10, GRID);
      expect(out.bom.map((l) => l.itemCode)).toEqual(["SHT-AL3", "INK-UV"]);
      expect(out.bom.some((l) => l.unpriced) || out.ops.some((o) => o.uncatalogued)).toBe(false);
      expect(out.unitPrice).toBeCloseTo(out.unitCost / 0.7, 6);
    }
    const screen = computeOutputs(EXAMPLE_MODEL, lookups, { material: "SHT-AL3", machiningOp: "CUT-LASER", printing: ["screen"], colours: 2 }, 10, GRID);
    expect(screen.ops.map((o) => o.operationId)).toEqual(["CUT-LASER", "PRT-SCREEN"]);
    expect(screen.ops[1]!.setupMin).toBe(60);
  });

  test("the example topic shows every part of it", () => {
    const text = modelGuide("example", "acme");
    const m = EXAMPLE_MODEL;
    const parts = [...m.parameters, ...m.computed, ...m.tables!, ...m.constraints, ...m.bom, ...m.routing, m.structure, m.pricing, m.history];
    for (const x of parts) expect(text).toContain(JSON.stringify(x));
    for (const { sample: _s, ...md } of EXAMPLE_MASTERDATA) expect(text).toContain(JSON.stringify(md));
  });
});

// --- The reference workspace stays out ------------------------------------------------------------

/** The reference model's and its workspace's names (spec "Decided": the writer's reference, never
 *  content): model, masterdata, field keys, item and operation codes, filters' values. */
const REFERENCE = [
  "ALUMIGRAF", "hera", "ArticulosVenta", "Recursos", "MateriaPrima", "TR_Tratamientos", "Adhesivos", "MEC_VelocidadFresado",
  "MEC_VelocidadPunzonado", "DimensionesFormato", "MEC_Metodos", "CatalogoOperaciones", "Almacenes", "IMP_PasadasSMART",
  "dimensionFormato", "anchoFormato", "largoFormato", "mp", "mp_price", "mp_priceunit", "mp_U_BAI_Price", "mp_PurchaseUnitHeight",
  "plastico", "adhesivo", "adhesivo_check", "dis_op", "dis_op_OperationId", "dis_prodtime", "imp_smart", "imp_seri", "imp_pasadas",
  "imp_metodo", "imp_seri_setuptime", "imp_seri_colores", "mec_mecanizado", "mec_metodo", "mec_metodo_pasox", "mec_fresado",
  "mec_punz_velocidad", "mec_punz_prodtime", "punz_mec_golpespieza", "formato", "formato_m2", "formato_piezas", "salesLength",
  "salesWidth", "items_salesLength", "items_salesWidth", "whsCode", "Dimensiones", "itemcode_ItemName_", "CONFIGURADOR", "DIS_ENVIAR",
  "IMP_SERI_SEMI_UV", "MEC_PUNZONADO", "DIS_OFICINA_TECNICA", "MEC_PUNZONADORA", "MCP_ADH", "U_BAI_Price", "U_BAI_PriceUnit",
  "U_bestellt", "U_text_d", "Properties22", "Tipo Trabajo", "Tratamiento", "Punzonado", "Fresado", "Serigrafia", "Cizalla",
];

test("no reference name in a topic, the skill or a tool's description", () => {
  const ctx = { headers: new Headers(), tenantId: "t", userId: "u", thread: { id: "x" } as never, meter: {} as never, taint: { client: false } };
  const texts = [
    everything(),
    ...SKILL_LIST.map((s) => s.instructions),
    ...chatTools(ctx).map((t) => t.description),
    ...mcpTools(() => ({ headers: new Headers() })).map((t) => t.description),
  ].join("\n");
  const found = REFERENCE.filter((n) => new RegExp(`\\b${n}\\b`).test(texts));
  expect(found).toEqual([]);
});

test("the model skill sends the assistant to the guide; the chat has the guide", () => {
  expect(SKILL_LIST.find((s) => s.name === "model")!.instructions).toContain("model_guide");
  expect(CHAT_TOOLS).toContain("model_guide");
});

// --- The pitfalls are what the engine does --------------------------------------------------------

/** A model the save gate passes, its fields placed in one group beside the items grid. */
function small(parameters: Param[], more: Partial<ModelDef> = {}): ModelDef {
  const m = starterModel("t");
  return {
    ...m, parameters, pricing: { margin: 20, quoteItemCode: "Q", priceList: 1 },
    structure: { sections: [{ key: "main", title: "", groups: [{ key: "g", title: "", params: [...parameters.map((p) => p.key), "items"] }] }] },
    ...more,
  };
}
const NONE: ResolvedLookups = { domains: {}, tables: {} };
const manual = (...values: string[]) => ({ kind: "options" as const, ref: { source: "manual" as const, options: values.map((value) => ({ value })) } });

describe("the pitfalls are true", () => {
  test("a default that reads its own field passes the gate and never fills", () => {
    const m = small([
      { key: "colours", label: "C", type: "number", ui: "input", defaultExpr: "2" },
      { key: "setup", label: "S", type: "number", ui: "input", defaultExpr: "colours * setup" },
    ]);
    expect(checkModel(m)).toEqual([]);
    const p = propagate(m, NONE, {});
    expect(p.values.colours).toBe(2);
    expect("setup" in p.values).toBe(false);
  });

  test("HAS on a single-value field: the form is silent, the calculation fails", () => {
    const m = small([{ key: "method", label: "M", type: "string", ui: "dropdown", domain: manual("laser", "router") }], {
      bom: [{ itemCode: "\"X\"", qty: "1", condition: "HAS(method, \"laser\")" }],
    });
    expect(checkModel(m)).toEqual([]);
    const lookups = { domains: { method: [{ value: "laser", label: "laser" }, { value: "router", label: "router" }] }, tables: {} };
    expect(propagate(m, lookups, { method: "laser" }).conflicts).toEqual([]);
    expect(() => computeOutputs(m, lookups, { method: "laser" }, 1)).toThrow(/HAS expects a multi-value/);
  });

  test("a table's column is a sum over every row", () => {
    const m = small([]);
    m.tables![0]!.columns.push({ key: "length", label: "L", type: "number", cell: { kind: "input" } });
    const p = propagate(m, NONE, {}, { items: [{ itemcode: "A", length: 300 }, { itemcode: "B", length: 200 }] });
    expect(p.values.items_count).toBe(2);
    expect(p.values.items_length).toBe(500);
  });

  test("an empty multicombo with no default is enumerated one option at a time, and HAS on it then fails", () => {
    const m = small([{ key: "finish", label: "F", type: "string", ui: "multicombo", domain: manual("a", "b") }], {
      bom: [{ itemCode: "\"X\"", qty: "1", condition: "HAS(finish, \"a\")" }],
    });
    const lookups = { domains: { finish: [{ value: "a", label: "a" }, { value: "b", label: "b" }] }, tables: {} };
    const e = enumerate(m, lookups, {});
    expect(e.candidates).toEqual([{ finish: "a" }, { finish: "b" }]);
    expect(() => computeOutputs(m, lookups, e.candidates[0]!, 1)).toThrow(/HAS expects a multi-value/);
    const fixed = { ...m, parameters: [{ ...m.parameters[0]!, defaultExpr: "a" }] };
    expect(enumerate(fixed, lookups, {}).candidates).toEqual([{}]);
    expect(computeOutputs(fixed, lookups, {}, 1).bom).toHaveLength(1);
  });

  test("a boolean or options field is a candidate dimension; a free number never is", () => {
    const m = small([
      { key: "film", label: "F", type: "boolean", ui: "checkbox" },
      { key: "width", label: "W", type: "number", ui: "input" },
      { key: "unit", label: "U", type: "string", ui: "dropdown", domain: manual("m", "kg"), excludeFromDomains: true },
    ]);
    const lookups = { domains: { unit: [{ value: "m", label: "m" }, { value: "kg", label: "kg" }] }, tables: {} };
    expect(propagate(m, lookups, {}).open).toEqual(["film"]);
  });

  test("the margin is a share of the price, not a markup", () => {
    const m = small([], { bom: [{ itemCode: "\"X\"", qty: "1" }] });
    const out = computeOutputs(m, { ...NONE, prices: { X: 80 } }, {}, 1);
    expect(out.unitCost).toBe(80);
    expect(out.unitPrice).toBe(100);
  });
});
