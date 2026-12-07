import { describe, expect, it, test } from "bun:test";
import { bomItemCodes, checkModel, referencedTables, renameTable, routingOperationIds, syncTables } from "../src/check";
import { ModelDefZ, type LineFields, type ModelDef } from "../src/model";
import { fieldGroup, linkedModel, model, SHEET_INPUTS, withSheet } from "./fixture";

// The model's namespace: the manual price table it LOOKUPs, and the `Items` query its BOM is
// costed from. The latter declares no columns on purpose — an Items read sends no $select, so the
// nested price collection survives into the cache.
const PRICES = [{ name: "prices", columns: ["code", "price"] }, { name: "items", columns: [] }];

describe("checkModel", () => {
  test("fixture model is clean", () => {
    expect(checkModel(model, PRICES)).toEqual([]);
  });

  const LEN: LineFields = new Map([["Lengh1", { type: "number", label: "Length" }]]);
  test("checkModel takes a numeric line field SAP has", () => {
    const m = { ...model, computed: [...model.computed, { key: "len", expr: "IF(lines_count == 1, lines_Lengh1, 0)" }] };
    expect(checkModel(m, PRICES, undefined, LEN)).toEqual([]);
  });
  test("checkModel refuses a line field SAP lacks or that is not a number", () => {
    const f: LineFields = new Map([["ItemCode", { type: "string", label: "Item" }]]);
    for (const expr of ["lines_Foo", "lines_ItemCode"]) {
      const issues = checkModel({ ...model, computed: [{ key: "a", expr }] }, PRICES, undefined, f);
      expect(issues.map((i) => i.path)).toContain("computed[0].expr");
      expect(issues[0]!.message).toBe(`SAP's quotation lines have no number field '${expr.slice(6)}'.`);
    }
  });
  test("without line fields any lines_<Field> passes", () => {
    expect(checkModel({ ...model, computed: [...model.computed, { key: "a", expr: "lines_Whatever + lines_count" }] }, PRICES)).toEqual([]);
  });
  test("a calc table may not be keyed lines", () => {
    const m = { ...model, tables: [{ key: "lines", title: "L", role: "calc" as const, columns: [{ key: "x", label: "X", type: "number" as const, cell: { kind: "input" as const } }] }] };
    expect(checkModel(m, PRICES).map((i) => i.path)).toContain("tables[0].key");
  });
  test("items_count is unknown now", () => {
    expect(checkModel({ ...model, computed: [{ key: "n", expr: "items_count" }] }, PRICES).map((i) => i.path)).toEqual(["computed[0].expr"]);
  });

  test("unknown identifier in a bom expr, with span and path", () => {
    const bad = structuredClone(model);
    bad.bom[0]!.qty = "sektion * 2";
    const issues = checkModel(bad, PRICES);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toBe("bom[0].qty");
    expect(issues[0]!.message).toContain("sektion");
    expect(issues[0]!.from).toBe(0);
    expect(issues[0]!.to).toBe(7);
  });

  test("a rule without a message cannot be saved", () => {
    const bad = structuredClone(model);
    bad.constraints.push({ kind: "expr", assert: "section > 0", message: "  " });
    expect(checkModel(bad, PRICES).map((i) => i.path)).toEqual(["constraints[2].message"]);
  });

  test("qty allowed in bom but not in constraints", () => {
    const bad = structuredClone(model);
    bad.constraints.push({ kind: "expr", assert: "qty > 0", message: "x" });
    const issues = checkModel(bad, PRICES);
    expect(issues.some((i) => i.path === "constraints[2].assert")).toBe(true);
  });

  test("unitCost is no identifier", () => {
    const bad = structuredClone(model);
    bad.bom[0]!.qty = "unitCost";
    expect(checkModel(bad, PRICES).length).toBe(1);
    expect(checkModel(model, PRICES)).toEqual([]);
  });

  test("the margin is a share of the price: 0 up to, not including, 100", () => {
    for (const margin of [0, 99.9]) expect(checkModel({ ...model, pricing: { ...model.pricing, margin } }, PRICES)).toEqual([]);
    for (const margin of [-1, 100, Number.NaN])
      expect(checkModel({ ...model, pricing: { ...model.pricing, margin } }, PRICES).map((i) => i.path)).toEqual(["pricing.margin"]);
  });

  test("a multi-select default is comma-separated keys, not a formula", () => {
    const ok = structuredClone(model);
    ok.parameters.push({ key: "finish", label: "Finish", type: "string", ui: "multicombo", defaultExpr: "gloss, matte" });
    expect(checkModel(ok, PRICES).filter((i) => i.path.includes("defaultExpr"))).toEqual([]);
    const bad = structuredClone(model);
    bad.parameters[0]!.defaultExpr = "gloss, matte";
    expect(checkModel(bad, PRICES).some((i) => i.path === "parameters[0].defaultExpr")).toBe(true);
  });

  test("parse error surfaces with span", () => {
    const bad = structuredClone(model);
    bad.computed[0]!.expr = "1 + ";
    const issues = checkModel(bad, PRICES);
    expect(issues[0]!.path).toBe("computed[0].expr");
    expect(typeof issues[0]!.from).toBe("number");
  });

  test("computed cycle detected", () => {
    const bad = structuredClone(model);
    bad.computed = [
      { key: "a", expr: "b + 1" },
      { key: "b", expr: "a + 1" },
    ];
    const issues = checkModel(bad, PRICES);
    expect(issues.some((i) => i.message.includes("cycle"))).toBe(true);
  });

  test("duplicate keys detected", () => {
    const bad = structuredClone(model);
    bad.computed.push({ key: "material", expr: "1" });
    expect(checkModel(bad, PRICES).some((i) => i.message.includes("duplicate"))).toBe(true);
  });

  test("table constraint: bad arity and unknown param", () => {
    const bad = structuredClone(model);
    bad.constraints.push({ kind: "table", params: ["material", "nosuch"], rows: [["steel"]], mode: "allow" });
    const issues = checkModel(bad, PRICES);
    expect(issues.some((i) => i.message.includes("nosuch"))).toBe(true);
    expect(issues.some((i) => i.message.includes("arity") || i.message.includes("values"))).toBe(true);
  });

  test("table constraint: excluded param is rejected", () => {
    const bad = structuredClone(model);
    bad.parameters.find((p) => p.key === "color")!.excludeFromDomains = true;
    const issues = checkModel(bad, PRICES);
    expect(issues.some((i) => i.message.includes("excluded from engine domains") && i.message.includes("color"))).toBe(true);
  });

  test("structure referencing a missing param", () => {
    const bad = structuredClone(model);
    fieldGroup(bad).params.push("ghost");
    expect(checkModel(bad, PRICES).some((i) => i.message.includes("ghost"))).toBe(true);
  });

  test("unknown function reported", () => {
    const bad = structuredClone(model);
    bad.computed[0]!.expr = "NOPE(1)";
    expect(checkModel(bad, PRICES).some((i) => i.message.includes("NOPE"))).toBe(true);
  });

  test("history: valid config is clean", () => {
    const m = structuredClone(model);
    m.history = {
      table: "past",
      mappings: [
        { param: "material", column: "mat", match: "exact", weight: 2 },
        { param: "section", column: "sec", match: "closeness", weight: 1 },
      ],
      display: ["price"],
    };
    expect(checkModel(m, [...PRICES, { name: "past", columns: ["mat", "sec", "price"] }])).toEqual([]);
  });

  test("history: unknown param, closeness on non-number, unknown columns", () => {
    const m = structuredClone(model);
    m.history = {
      table: "past",
      mappings: [
        { param: "ghost", column: "mat", match: "exact", weight: 1 },
        { param: "material", column: "mat", match: "closeness", weight: 1 },
        { param: "section", column: "missing", match: "exact", weight: 1 },
      ],
      display: ["also_missing"],
    };
    const issues = checkModel(m, [...PRICES, { name: "past", columns: ["mat"] }]);
    expect(issues.some((i) => i.path === "history.mappings[0]" && i.message.includes("ghost"))).toBe(true);
    expect(issues.some((i) => i.path === "history.mappings[1]" && i.message.includes("closeness"))).toBe(true);
    expect(issues.some((i) => i.path === "history.mappings[2]" && i.message.includes("missing"))).toBe(true);
    expect(issues.some((i) => i.path === "history.display[0]")).toBe(true);
  });

  test("history: a mapping names a line field", () => {
    const m = structuredClone(model);
    m.history = {
      table: "past",
      mappings: [
        { table: "lines", param: "U_CF_ItemCode", column: "qty", match: "exact", weight: 1 },
        { table: "items", param: "itemcode", column: "qty", match: "exact", weight: 1 },
        { table: "lines", param: "Nope", column: "qty", match: "exact", weight: 1 },
      ],
      display: [],
    };
    const fields: LineFields = new Map([["U_CF_ItemCode", { type: "string", label: "Part" }]]);
    const issues = checkModel(m, [...PRICES, { name: "past", columns: ["qty"] }], undefined, fields).filter((i) => i.path.startsWith("history"));
    expect(issues.map((i) => i.path)).toEqual(["history.mappings[1]", "history.mappings[2]"]);
    // before SAP's line fields load, a line mapping passes
    expect(checkModel(m, [...PRICES, { name: "past", columns: ["qty"] }]).filter((i) => i.path.startsWith("history")).map((i) => i.path)).toEqual(["history.mappings[1]"]);
  });

  test("history: mappings without a query flagged", () => {
    const m = structuredClone(model);
    m.history = { mappings: [{ param: "material", column: "mat", match: "exact", weight: 1 }], display: [] };
    expect(checkModel(m, PRICES).some((i) => i.path === "history.table")).toBe(true);
  });

  test("history: unknown masterdata name flagged", () => {
    const m = structuredClone(model);
    m.history = { table: "ghost", mappings: [], display: [] };
    expect(checkModel(m, PRICES).some((i) => i.path === "history.table" && i.message.includes("ghost"))).toBe(true);
  });
});

describe("lookup ref validation", () => {
  const withRef = (ref: object, extra: Partial<ModelDef> = {}): ModelDef => ({
    ...structuredClone(model),
    parameters: [
      ...structuredClone(model).parameters,
      { key: "pick", label: "Pick", type: "string", ui: "select", domain: { kind: "options", ref: ref as never } },
    ],
    ...extra,
  });

  it("flags a ref to an unknown table", () => {
    const issues = checkModel(withRef({ source: "table", table: "ghost", valueCol: "x" }), PRICES);
    expect(issues.some((i) => i.message.includes("unknown table 'ghost'"))).toBe(true);
  });

  it("flags unknown columns in a ref", () => {
    const issues = checkModel(withRef({ source: "table", table: "prices", valueCol: "nope", columns: ["alsoNope"] }), PRICES);
    expect(issues.some((i) => i.message.includes("no column 'nope'"))).toBe(true);
    expect(issues.some((i) => i.message.includes("no column 'alsoNope'"))).toBe(true);
  });

  it("flags a row filter on a column the masterdata lacks", () => {
    const bad = checkModel(withRef({ source: "table", table: "prices", where: { col: "nope", values: ["x"] } }), PRICES);
    expect(bad.some((i) => i.message.includes("no column 'nope'"))).toBe(true);
    expect(checkModel(withRef({ source: "table", table: "prices", where: { col: "code", values: ["x"] } }), PRICES)).toEqual([]);
  });

  it("puts derived keys in scope and flags collisions", () => {
    const ok = checkModel(
      withRef({ source: "table", table: "prices", valueCol: "code" }, { computed: [{ key: "p2", expr: "pick_price * 2" }] }),
      PRICES,
    );
    expect(ok).toEqual([]);
    const hidden = checkModel(
      withRef(
        { source: "table", table: "prices", valueCol: "code", columns: [] },
        { computed: [{ key: "p2", expr: "pick_price * 2" }] },
      ),
      PRICES,
    );
    expect(hidden).toEqual([]);
    const collide = checkModel(
      withRef({ source: "table", table: "prices", valueCol: "code" }, { computed: [{ key: "pick_price", expr: "1" }] }),
      PRICES,
    );
    expect(collide.some((i) => i.message.includes("collides"))).toBe(true);
  });

  it("resolves query refs against the tenant's masterdata, same namespace as table refs", () => {
    const m = withRef({ source: "query", table: "items", valueCol: "ItemCode" });
    expect(checkModel(m, [
      { name: "prices", columns: ["code", "price"] },
      { name: "items", columns: ["ItemCode", "ItemName"] },
    ])).toEqual([]);
  });

  it("flags two derived keys colliding with each other (not a pre-existing key)", () => {
    const bad = structuredClone(model);
    bad.parameters.push(
      {
        key: "a",
        label: "A",
        type: "string",
        ui: "select",
        domain: { kind: "options", ref: { source: "table", table: "t1", valueCol: "x", columns: ["b_c"] } as never },
      },
      {
        key: "a_b",
        label: "AB",
        type: "string",
        ui: "select",
        domain: { kind: "options", ref: { source: "table", table: "t2", valueCol: "y", columns: ["c"] } as never },
      },
    );
    const issues = checkModel(bad, [
      { name: "t1", columns: ["x", "b_c"] },
      { name: "t2", columns: ["y", "c"] },
    ]);
    expect(issues.some((i) => i.message.includes("a_b_c") && i.message.includes("collides"))).toBe(true);
  });

  it("flags a derived key placed in the structure like a real parameter", () => {
    const bad = withRef({ source: "table", table: "prices", valueCol: "code" });
    fieldGroup(bad).params.push("pick_price");
    const issues = checkModel(bad, PRICES);
    expect(issues.some((i) => i.path === "structure" && i.message.includes("pick_price"))).toBe(true);
  });
});

describe("referencedTables", () => {
  it("collects domain refs and statically-known LOOKUP names", () => {
    const m = structuredClone(model);
    m.parameters[0]!.domain = { kind: "options", ref: { source: "query", table: "items", valueCol: "ItemCode" } };
    m.bom[0]!.qty = 'LOOKUP("prices", "code", material, "price")';
    m.parameters[1]!.priceExpr = 'LOOKUP("margins", "k", "std", "v")';
    expect([...referencedTables(m)].sort()).toEqual(["items", "margins", "prices"]);
  });

  it("keeps going past an unparseable expression, and ignores manual domains", () => {
    const m = structuredClone(model);
    m.computed[0]!.expr = "1 + "; // checkModel's problem, not this one's
    m.bom[0]!.qty = 'LOOKUP("prices", "code", material, "price")';
    m.parameters[0]!.domain = { kind: "options", ref: { source: "manual", options: [{ value: "a" }] } };
    expect([...referencedTables(m)]).toEqual(["prices"]); // still found, past the bad expression
  });

  it("does not treat the history cache source as a live lookup", () => {
    const m = structuredClone(model);
    m.history = { table: "past", mappings: [], display: [] };
    expect([...referencedTables(m)]).toEqual([]); // "past" is a history cache source, not a lookup
  });
});

describe("syncTables", () => {
  // referencedTables answers "what may this model page as a lookup"; syncTables answers "what has
  // to be kept fresh". The cache sources belong in the second set and not the first, and the delete
  // guard uses this one — before it existed, it re-added history.table by hand and forgot prices.
  it("adds the cache sources referencedTables leaves out", () => {
    const m = structuredClone(model);
    m.bom[0]!.qty = 'LOOKUP("prices", "code", material, "price")'; // a live lookup
    m.history = { table: "past", mappings: [], display: [] };      // a cache source
    expect([...referencedTables(m)]).toEqual(["prices"]);
    expect([...syncTables(m)].sort()).toEqual(["past", "prices"]);
  });

  it("is referencedTables when a model names no cache source", () => {
    const m = structuredClone(model);
    expect([...syncTables(m)].sort()).toEqual([...referencedTables(m)].sort());
  });
});

describe("renameTable", () => {
  it("carries a masterdata rename into every place syncTables reads, and nowhere else", () => {
    const m = structuredClone(model);
    m.parameters[0]!.domain = { kind: "options", ref: { source: "table", table: "prices", valueCol: "code" } };
    // The same text as a key or an argument is a value, not the table: it stays.
    m.bom[0]!.qty = 'LOOKUP("prices", "code", "prices", "price") + LOOKUP("margins", "k", "std", "v")';
    m.tables = [{ key: "t", title: "T", role: "calc", columns: [{ key: "c", label: "C", type: "number", cell: { kind: "formula", expr: 'LOOKUP("prices", "code", "x", "price")' } }] }];
    m.history = { table: "prices", mappings: [], display: [] };

    const r = renameTable(m, "prices", "price_list");
    expect([...syncTables(r)].sort()).toEqual(["margins", "price_list"]);
    expect(r.bom[0]!.qty).toBe('LOOKUP("price_list", "code", "prices", "price") + LOOKUP("margins", "k", "std", "v")');
    expect(r.tables![0]!.columns[0]!.cell).toMatchObject({ expr: 'LOOKUP("price_list", "code", "x", "price")' });
    expect(renameTable(model, "nope", "x")).toEqual(model);
  });
});

describe("BOM pricing", () => {
  it("a model with a BOM needs a price list and nothing else — its prices are the list's cache", () => {
    expect(model.bom.length).toBeGreaterThan(0);
    expect(checkModel(model, PRICES).filter((i) => i.path.startsWith("pricing."))).toEqual([]);
    const noList = { ...model, pricing: { ...model.pricing, priceList: undefined } };
    expect(checkModel(noList, PRICES).map((i) => i.path)).toContain("pricing.priceList");
  });

  it("a stored model still naming an item table parses, the key dropped", () => {
    const old = { ...model, pricing: { ...model.pricing, itemTable: "items" } };
    expect(ModelDefZ.parse(old).pricing).not.toHaveProperty("itemTable");
  });
});

describe("bomItemCodes", () => {
  const withItem = (itemCode: string): ModelDef => {
    const m = structuredClone(model);
    m.bom = [{ itemCode, qty: "1" }];
    return m;
  };

  it("reads the literal the value help writes", () => {
    expect(bomItemCodes(withItem('"CBL-STL"'))).toEqual(["CBL-STL"]);
  });

  it("takes both branches of a conditional item code", () => {
    expect(bomItemCodes(withItem('material == "steel" ? "A" : "B"')).sort())
      .toEqual(["A", "B", "steel"]); // the condition's literal rides along; B1 just returns nothing for it
  });

  it("expands a parameter-held item code over its resolved domain", () => {
    const domains = { material: [{ value: "COND-steel" }, { value: "COND-alu" }] };
    expect(bomItemCodes(withItem("material"), domains).sort()).toEqual(["COND-alu", "COND-steel"]);
  });

  it("yields nothing for a code only decidable at evaluation time", () => {
    expect(bomItemCodes(withItem('CONCAT("X", 1 + 1)'))).toEqual(["X"]);
    expect(bomItemCodes(withItem("1 + "))).toEqual([]); // unparseable: checkModel's problem
  });
});

describe("Beas operations", () => {
  const OPS = [...PRICES, { name: "ops", columns: [] }];
  const linked = linkedModel();

  test("a linked line may use the catalog names", () => {
    expect(checkModel(linked, OPS)).toEqual([]);
  });
  test("a Beas name is refused on a line with no operation", () => {
    const m = structuredClone(model);
    m.routing[0]!.runMinPerUnit = "beasRun";
    const issue = checkModel(m, PRICES).find((i) => i.path === "routing[0].runMinPerUnit");
    expect(issue?.message).toBe("unknown identifier 'beasRun'");
  });
  test("the condition never gets them, linked or not", () => {
    const m = linkedModel();
    m.routing[2]!.condition = "beasSetup > 0";
    expect(checkModel(m, OPS).map((i) => i.path)).toContain("routing[2].condition");
  });
  test("a linked line needs an operations source, and a known one", () => {
    const none = { ...linked, pricing: { ...linked.pricing, operationTable: undefined } };
    expect(checkModel(none, OPS).find((i) => i.path === "pricing.operationTable")?.message)
      .toBe("a routing line linked to a Beas operation needs an operations masterdata query");
    const unknown = { ...linked, pricing: { ...linked.pricing, operationTable: "nope" } };
    expect(checkModel(unknown, OPS).find((i) => i.path === "pricing.operationTable")?.message).toBe("unknown table 'nope'");
  });
  test("routingOperationIds: literals and a parameter's domain, trimmed, once each", () => {
    const m = linkedModel();
    m.routing.push({ operationId: 'coated ? "ACA_AGUJEROS " : material', setupMin: "0", runMinPerUnit: "0", ratePerHour: "0" });
    expect(routingOperationIds(m, { material: [{ value: "steel" }, { value: "alu" }] }).sort())
      .toEqual(["ACA_AGUJEROS", "alu", "steel"]);
  });
  test("syncTables keeps the operations source fresh", () => {
    expect(syncTables(linked).has("ops")).toBe(true);
  });
});

describe("checkModel: tenant visuals", () => {
  const paths = (m: ModelDef, tenant?: string) => checkModel(m, [], tenant).map((i) => i.path);
  const param = (key: string) => ({ key, label: key, type: "number" as const, ui: "input" as const });

  test("a placed visual whose outputs a formula reads passes", () => {
    expect(checkModel(withSheet(), [], "hera")).toEqual([]);
    expect(checkModel(withSheet(), [])).toEqual([]); // the builder passes no tenant
  });
  test("another tenant's or an unknown kind is refused on the kind", () => {
    expect(paths(withSheet(), "acme")).toContain("visuals[0].kind");
    expect(paths(withSheet({ kind: "nope" }), "hera")).toContain("visuals[0].kind");
  });
  test("inputs: each declared one needs a formula, no extra ones, never its own outputs", () => {
    const { gapX: _g, ...rest } = SHEET_INPUTS;
    expect(paths(withSheet({ inputs: rest }), "hera")).toContain("visuals[0].inputs.gapX");
    expect(paths(withSheet({ inputs: { ...SHEET_INPUTS, foo: "1" } }), "hera")).toContain("visuals[0].inputs.foo");
    expect(paths(withSheet({ inputs: { ...SHEET_INPUTS, sheetLength: "hoja_piezas" } }), "hera")).toContain("visuals[0].inputs.sheetLength");
  });
  test("keys: the visual's own and its outputs share the formula namespace", () => {
    for (const clash of ["hoja", "hoja_piezas"]) {
      const m = withSheet({}, { parameters: [param("width"), param(clash)] });
      expect(paths(m, "hera")).toContain("visuals[0]");
    }
  });
  test("structure: a visual is placed at most once, and a group holds at most one", () => {
    const twice = withSheet({}, { structure: { sections: [{ key: "s", title: "S", groups: [
      { key: "g", title: "G", params: ["width", "hoja"] }, { key: "h", title: "H", params: ["hoja"] },
    ] }] } });
    const said = (m: ModelDef) => checkModel(m, [], "hera").filter((i) => i.path === "structure").map((i) => i.message);
    expect(said(twice)).toEqual(["visual 'hoja' is placed more than once"]);
    const two = withSheet({}, {
      visuals: [{ key: "hoja", kind: "hera.sheetLayout", inputs: SHEET_INPUTS }, { key: "hoja2", kind: "hera.sheetLayout", inputs: SHEET_INPUTS }],
      structure: { sections: [{ key: "s", title: "S", groups: [{ key: "g", title: "G", params: ["width", "hoja", "hoja2"] }] }] },
    });
    expect(said(two)).toEqual(["A group shows at most one visual."]);
  });
});

describe("tenant visuals: their inputs are expressions like any other", () => {
  const lookupGap = () => withSheet({ inputs: { ...SHEET_INPUTS, gapX: 'LOOKUP("MEC", "metodo", "Corte laser fibra", "pasox")' } });
  test("a LOOKUP in an input loads its masterdata", () => {
    expect([...referencedTables(lookupGap())]).toContain("MEC");
  });
  test("a masterdata rename follows into an input", () => {
    expect(renameTable(lookupGap(), "MEC", "MEC_Metodos").visuals![0]!.inputs.gapX).toBe('LOOKUP("MEC_Metodos", "metodo", "Corte laser fibra", "pasox")');
  });
});
