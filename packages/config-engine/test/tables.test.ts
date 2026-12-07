import { describe, expect, test } from "bun:test";
import { checkModel } from "../src/check";
import type { ModelDef, TableDef } from "../src/model";
import { bindings } from "../src/propagate";
import { placedTables } from "../src/model";
import { missingInputs, propagate } from "../src/propagate";
import { evalTableRows, lineAggregates, lineSplit, splitShares, tableAggregates } from "../src/tables";
import { pairMoney } from "../src/money";
import { fieldGroup, lookups, model as base } from "./fixture";

const known = [{ name: "items", columns: [] }, { name: "prices", columns: ["code", "price"] }];

/** n machined holes: an options column, then two formula columns chained in declaration order. */
const holes: TableDef = {
  role: "calc",
  key: "holes",
  title: "Machined holes",
  columns: [
    {
      key: "shape",
      label: "Shape",
      type: "string",
      cell: {
        kind: "options",
        ref: { source: "manual", options: [{ value: "circular" }, { value: "rectangular" }] },
      },
    },
    { key: "size", label: "Size", type: "number", unit: "mm", cell: { kind: "input" } },
    {
      key: "perimeter",
      label: "Perimeter",
      type: "number",
      unit: "mm",
      cell: { kind: "formula", expr: 'shape == "circular" ? 3.14159 * size : 4 * size' },
    },
    {
      key: "minutes",
      label: "Machining time",
      type: "number",
      unit: "min",
      cell: { kind: "formula", expr: "perimeter / 50" },
    },
  ],
};

/** An options column over masterdata: the picked row's other columns come along as
 *  `<column>_<source column>`, exactly as a parameter's options domain does. */
const bought: TableDef = {
  role: "calc",
  key: "bought",
  title: "Bought-in parts",
  columns: [
    {
      key: "item",
      label: "Item",
      type: "string",
      cell: { kind: "options", ref: { source: "table", table: "prices", valueCol: "code" } },
    },
    { key: "pieces", label: "Pieces", type: "number", cell: { kind: "input" } },
    { key: "cost", label: "Cost", type: "number", cell: { kind: "formula", expr: "item_price * pieces" } },
  ],
};

const model: ModelDef = {
  ...base,
  tables: [holes],
  structure: {
    sections: [{
      ...base.structure.sections[0]!,
      groups: [...base.structure.sections[0]!.groups, { key: "holes_g", title: "", params: ["holes"] }],
    }],
  },
};

const entries = { material: "steel", section: 10, coated: false };
const rows = {
  holes: [
    { shape: "circular", size: 10 },
    { shape: "rectangular", size: 20 },
  ],
};

describe("evalTableRows", () => {
  test("formula columns chain in declaration order", () => {
    const out = evalTableRows(holes, rows.holes, {}, lookups.tables);
    expect(out[0]!.perimeter).toBeCloseTo(31.4159, 6);
    expect(out[0]!.minutes).toBeCloseTo(0.628318, 6);
    expect(out[1]!.perimeter).toBe(80);
    expect(out[1]!.minutes).toBe(1.6);
  });

  test("an unpicked manual list reads as its first option", () => {
    const out = evalTableRows(holes, [{ size: 10 }], {}, lookups.tables);
    expect(out[0]!.shape).toBe("circular");
    expect(out[0]!.perimeter).toBeCloseTo(31.4159, 6);
  });

  test("an unpicked masterdata select reads as its first row", () => {
    const out = evalTableRows(bought, [{ pieces: 2 }], {}, lookups.tables);
    expect(out[0]!.item).toBe("COND-steel");
    expect(out[0]!.item_price).toBe(1.5);
    expect(out[0]!.cost).toBe(3);
  });

  test("a required masterdata select counts as filled by that first row", () => {
    const item = { ...bought.columns[0]!, required: true };
    const t: TableDef = { ...bought, columns: [item, bought.columns[1]!, bought.columns[2]!] };
    const m: ModelDef = { ...model, tables: [...model.tables!, t] };
    const rows = { bought: [{ pieces: 2 }] };
    const gaps = missingInputs(m, lookups, propagate(m, lookups, entries, rows), rows);
    expect(gaps.map((n) => n.code)).not.toContain("cell_required");
  });

  test("an unpicked query pick stays empty", () => {
    const pick: TableDef = {
      ...bought,
      columns: [
        { ...bought.columns[0]!, required: true, cell: { kind: "options", ref: { source: "query", table: "prices", valueCol: "code" } } },
        bought.columns[1]!,
        bought.columns[2]!,
      ],
    };
    const out = evalTableRows(pick, [{ pieces: 2 }], {}, lookups.tables);
    expect(out[0]!.item).toBe("");
    expect(out[0]).not.toHaveProperty("item_price");
    expect(out[0]!.cost).toBeNull();
    const m: ModelDef = { ...model, tables: [...model.tables!, pick] };
    const rows = { bought: [{ pieces: 2 }] };
    const gaps = missingInputs(m, lookups, propagate(m, lookups, entries, rows), rows);
    expect(gaps.map((n) => n.code)).toContain("cell_required");
  });

  test("a row formula reads model values, and row cells shadow them", () => {
    const parts: TableDef = { role: "calc", key: "parts", title: "Parts", columns: [
      { key: "width", label: "Width", type: "number", cell: { kind: "input" } },
      { key: "area", label: "Area", type: "number", cell: { kind: "formula", expr: "width * section" } },
    ] };
    const out = evalTableRows(parts, [{ width: 3 }], { section: 10 }, lookups.tables);
    expect(out[0]!.area).toBe(30);

    // a column named after a parameter: the row's own `section` wins over the model's 10
    const shadowing: TableDef = {
      role: "calc",
      key: "cuts",
      title: "Cuts",
      columns: [
        { key: "section", label: "Section", type: "number", cell: { kind: "input" } },
        { key: "twice", label: "Twice", type: "number", cell: { kind: "formula", expr: "section * 2" } },
      ],
    };
    expect(evalTableRows(shadowing, [{ section: 3 }], { section: 10 }, lookups.tables)[0]!.twice).toBe(6);
    // a declared column shadows even while empty — the cell reads as zero, not as the model's 10
    expect(evalTableRows(shadowing, [{}], { section: 10 }, lookups.tables)[0]!.twice).toBe(0);
  });

  test("an options cell derives its source row's other columns into the row scope", () => {
    const out = evalTableRows(bought, [{ item: "COND-alu", pieces: 2 }], {}, lookups.tables);
    expect(out[0]!.item_price).toBe(2.5);
    expect(out[0]!.cost).toBe(5);
    // the derived key is the row's, not the model's: nothing leaks out of the table
    expect(bindings(base, lookups, entries).values).not.toHaveProperty("item_price");
  });

  test("a value with no source row leaves the derived key absent, like an unbound parameter", () => {
    // an off-page query pick before enrichLookups re-appends it, or a stale code
    const out = evalTableRows(bought, [{ item: "COND-gone", pieces: 2 }], {}, lookups.tables);
    expect(out[0]!).not.toHaveProperty("item_price");
    expect(out[0]!.cost).toBeNull();
  });

  test("a stored cell on a computed column overrides the formula, and null hands it back", () => {
    // the salesperson typed 40 over a perimeter of 31.4159 — and the columns downstream follow it
    const out = evalTableRows(holes, [{ shape: "circular", size: 10, perimeter: 40 }], {}, lookups.tables);
    expect(out[0]!.perimeter).toBe(40);
    expect(out[0]!.minutes).toBe(0.8);
    // cleared: back to the formula, so an override cannot be sticky-by-accident
    const back = evalTableRows(holes, [{ shape: "circular", size: 10, perimeter: null }], {}, lookups.tables);
    expect(back[0]!.perimeter).toBeCloseTo(31.4159, 6);
  });

  test("a missing cell reads as the type's zero rather than blanking the row", () => {
    const out = evalTableRows(holes, [{ shape: "rectangular" }], {}, lookups.tables);
    expect(out[0]!.size).toBe(0);
    expect(out[0]!.perimeter).toBe(0);
  });
});

describe("tableAggregates", () => {
  test("sums numeric and numeric-formula columns, and counts rows", () => {
    const agg = tableAggregates(model, rows, { section: 10 }, lookups);
    expect(agg.holes_count).toBe(2);
    expect(agg.holes_size).toBe(30);
    expect(agg.holes_perimeter).toBeCloseTo(111.4159, 6);
    expect(agg.holes_minutes).toBeCloseTo(2.228318, 6);
    // string columns contribute nothing
    expect(agg).not.toHaveProperty("holes_shape");
  });

  test("aggregates land in the binding scope, so model formulas can read them", () => {
    const withTable: ModelDef = {
      ...model,
      computed: [...model.computed, { key: "drillMin", expr: "holes_minutes * 2" }],
    };
    const b = bindings(withTable, lookups, entries, rows);
    expect(b.values.holes_count).toBe(2);
    expect(b.values.drillMin as number).toBeCloseTo(4.456636, 6);
  });

  test("a model with no tables is untouched", () => {
    const b = bindings(base, lookups, entries);
    expect(Object.keys(b.values).some((k) => k.startsWith("holes_"))).toBe(false);
  });
});

describe("splitShares", () => {
  // the reconciliation guard: the quotation's line sum has to equal the stored quotedValue
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

  test("a total that does not divide evenly still sums to the total", () => {
    const shares = splitShares([1, 1, 1], 100);
    expect(sum(shares)).toBe(100);
    expect(shares).toEqual([33.34, 33.33, 33.33]);
  });

  test("weights by basis x qty", () => {
    expect(splitShares([2, 1], 10)).toEqual([6.67, 3.33]);
    expect(sum(splitShares([2, 1], 10))).toBe(10);
  });

  test("zero weights degenerate to an equal split, not a division by zero", () => {
    expect(splitShares([0, 0], 9)).toEqual([4.5, 4.5]);
  });

  test("no rows, no shares", () => {
    expect(splitShares([], 10)).toEqual([]);
  });
});

describe("the lines", () => {
  test("lineAggregates sums each field, counts the lines", () => {
    expect(lineAggregates([{ Quantity: 4, Lengh1: 100 }, { Quantity: 2, Lengh1: 50 }], ["Lengh1", "Quantity"]))
      .toEqual({ lines_count: 2, lines_Lengh1: 150, lines_Quantity: 6 });
  });
  test("a sole line's Quantity reads 1", () => {
    expect(lineAggregates([{ Quantity: 50, Lengh1: 120 }], ["Quantity", "Lengh1"])).toEqual({ lines_count: 1, lines_Quantity: 1, lines_Lengh1: 120 });
  });
  test("a field no line has reads 0", () => expect(lineAggregates([{ Quantity: 1 }], ["Width1"]).lines_Width1).toBe(0));
  test("lineSplit divides by quantity", () => {
    expect(lineSplit([{ Quantity: 3 }, { Quantity: 1 }], 10, { cost: 100, price: 200 })).toEqual([
      { index: 0, quantity: 30, cost: 75, price: 150 }, { index: 1, quantity: 10, cost: 25, price: 50 }]);
  });
  test("a sole line ships the batch", () => expect(lineSplit([{ Quantity: 50 }], 50, { cost: 10, price: 20 })[0]!.quantity).toBe(50));
  test("pairMoney's value is the lines' rounded totals", () => {
    const pm = pairMoney({ unitPrice: 1 / 3, unitCost: 0.1 }, 3, [{ Quantity: 1 }, { Quantity: 2 }]);
    expect(pm.value).toBe(pm.lines.reduce((a, l) => a + Math.round(l.unitPrice * l.quantity * 100) / 100, 0));
  });
  test("a model with no tables still reads its lines", () => {
    const m: ModelDef = { ...base, computed: [...base.computed, { key: "n", expr: "lines_count" }] };
    expect(bindings(m, lookups, entries, { lines: [{ Quantity: 1 }, { Quantity: 1 }] }).values.n).toBe(2);
  });
  test("a formula reads the lines through the bindings", () => {
    const m: ModelDef = { ...model, computed: [...model.computed, { key: "len", expr: "lines_Lengh1 * lines_count" }] };
    expect(bindings(m, lookups, entries, { ...rows, lines: [{ Quantity: 2, Lengh1: 10 }, { Quantity: 1, Lengh1: 5 }] }).values.len).toBe(30);
  });
});

describe("checkModel", () => {
  const msgs = (m: ModelDef) => checkModel(m, known).map((i) => i.message);

  test("the fixture with tables is clean", () => {
    expect(checkModel(model, known)).toEqual([]);
  });

  test("a cell formula and a cost basis may read a derived source column", () => {
    const m: ModelDef = { ...model, tables: [...model.tables!, bought] };
    expect(checkModel(m, known)).toEqual([]);

    const typo: ModelDef = {
      ...model,
      tables: [...model.tables!, {
        ...bought,
        columns: [bought.columns[0]!, bought.columns[1]!,
          { ...bought.columns[2]!, cell: { kind: "formula", expr: "item_prive * pieces" } }],
      }],
    };
    expect(msgs(typo)).toContain("unknown identifier 'item_prive'");
  });

  test("a cell formula whose function has the wrong number of arguments", () => {
    // IF(condition, then) saves today and evaluates to null — the same blank as an unbound name.
    const m: ModelDef = {
      ...model,
      tables: [...model.tables!, {
        role: "calc",
        key: "cuts",
        title: "Cuts",
        columns: [{ key: "n", label: "N", type: "number", cell: { kind: "formula", expr: "IF(1, 2)" } }],
      }],
    };
    expect(msgs(m)).toContain("IF expects 3 arguments");
  });

  test("a table key colliding with a parameter", () => {
    const m: ModelDef = { ...model, tables: [{ ...holes, key: "material" }], structure: base.structure };
    expect(msgs(m)).toContain("A parameter or computed value is already called 'material'.");
  });

  test("an aggregate colliding with a computed value", () => {
    const m: ModelDef = { ...model, computed: [...model.computed, { key: "holes_size", expr: "1" }] };
    expect(msgs(m)).toContain("Formulas would get 'holes_size' from this table, but that name is already taken — rename the table or the field.");
  });

  test("a cell formula referencing a later column of its own table", () => {
    const m: ModelDef = {
      ...model,
      tables: [
        {
          ...holes,
          columns: [
            { key: "early", label: "Early", type: "number", cell: { kind: "formula", expr: "late + 1" } },
            { key: "late", label: "Late", type: "number", cell: { kind: "input" } },
          ],
        },
      ],
      structure: base.structure,
    };
    expect(msgs(m)).toContain("unknown identifier 'late'");
  });

  test("a group placing a key that is neither parameter nor table", () => {
    const m: ModelDef = {
      ...model,
      structure: {
        sections: [{
          ...base.structure.sections[0]!,
          groups: [{ ...fieldGroup(base), params: ["nope"] }],
        }],
      },
    };
    expect(msgs(m)).toContain("structure references unknown parameter 'nope'");
  });

  test("a group naming a table that is gone", () => {
    const m: ModelDef = {
      ...model,
      structure: { sections: [{ ...base.structure.sections[0]!, groups: [{ key: "ghost_g", title: "", params: ["ghost"] }] }] },
    };
    expect(msgs(m)).toContain("structure references unknown parameter 'ghost'");
  });

  test("the same table placed twice", () => {
    const m: ModelDef = {
      ...model,
      structure: {
        sections: [{ ...base.structure.sections[0]!, groups: [{ key: "holes_g", title: "", params: ["holes"] }, { key: "holes_g", title: "", params: ["holes"] }] }],
      },
    };
    expect(msgs(m)).toContain("table 'holes' is placed more than once");
  });

  // A table is a field like a parameter: it sits in a group's list, among the parameters.
  test("a table placed among a group's parameters", () => {
    const m: ModelDef = {
      ...model,
      structure: {
        sections: [{
          ...base.structure.sections[0]!,
          groups: [{ ...fieldGroup(base), params: [...fieldGroup(base).params, "holes"] }],
        }],
      },
    };
    expect(msgs(m).filter((x) => x.includes("holes"))).toEqual([]);
    expect(placedTables(m)).toContain("holes");
  });

});
