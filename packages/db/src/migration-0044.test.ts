import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pool } from "./client.ts";

// Migration 0044's data part (spec 2026-12-07-configure-lines-design.md §5.12), run on seeded rows inside a
// transaction that is rolled back: it rewrites whole tables, which other tests' rows must not feel.
const statements = readFileSync(new URL("../drizzle/0044_configure_lines.sql", import.meta.url), "utf8")
  .split("--> statement-breakpoint").map((s) => s.trim()).filter((s) => !s.startsWith("ALTER TABLE"));

test("0044 drops staff drafts and blocks, keeps portal item lines, strips models' items table", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const t = `mig44-${crypto.randomUUID()}`;
    const one = async (q: string, p: unknown[] = []) => (await c.query(q, p)).rows[0];
    const staff = await one(`INSERT INTO quotation (tenant_id, step, draft) VALUES ($1, 'draft', '{"header":{},"lines":[]}') RETURNING id`, [t]);
    const lines = [
      { kind: "item", ItemCode: "A", ItemDescription: "a", Quantity: 2, UnitPrice: 5 },
      { kind: "new", ItemDescription: "n", Quantity: 1 },
      { kind: "block", configId: crypto.randomUUID() },
    ];
    const portal = await one(`INSERT INTO quotation (tenant_id, step, from_portal, draft) VALUES ($1, 'draft', true, $2) RETURNING id`,
      [t, { header: {}, lines }]);
    const model = {
      name: "M", parameters: [{ key: "w", label: "W", type: "number", ui: "input" }],
      structure: { sections: [{ key: "s", title: "S", groups: [{ key: "g", title: "", params: ["w", "items"] }, { key: "i", title: "", params: ["items"] }] }] },
      tables: [{ key: "items", role: "items", title: "I", basisExpr: "1", columns: [] }, { key: "holes", role: "calc", title: "H", columns: [] }],
      history: { table: "past", display: [], mappings: [
        { table: "items", param: "itemcode", column: "c", match: "exact", weight: 1 },
        { table: "items", param: "quantity", column: "q", match: "closeness", weight: 1 },
        { param: "w", column: "w", match: "closeness", weight: 1 },
      ] },
    };
    const m = await one(`INSERT INTO config_model (tenant_id, name, definition) VALUES ($1, 'M', $2) RETURNING id`, [t, model]);
    const block = await one(`INSERT INTO configuration (tenant_id, quotation_id, model_id, name, created_by, tables, selection)
      VALUES ($1, $2, $3, 'b', 'u', '{"items":[{}]}', '[]') RETURNING id`, [t, portal.id, m.id]);

    for (const s of statements) await c.query(s);

    expect(await one(`SELECT id FROM quotation WHERE id = $1`, [staff.id])).toBeUndefined();
    expect((await one(`SELECT draft FROM quotation WHERE id = $1`, [portal.id])).draft.lines).toEqual([{ ItemCode: "A", ItemDescription: "a", Quantity: 2 }]);
    expect(await one(`SELECT id FROM configuration WHERE id = $1`, [block.id])).toBeUndefined();
    const d = (await one(`SELECT definition FROM config_model WHERE id = $1`, [m.id])).definition;
    expect(d.tables.map((x: { key: string }) => x.key)).toEqual(["holes"]);
    expect(d.structure.sections[0].groups).toEqual([{ key: "g", title: "", params: ["w"] }]);
    expect(d.history.mappings).toEqual([
      { table: "lines", param: "U_CF_ItemCode", column: "c", match: "exact", weight: 1 },
      { param: "w", column: "w", match: "closeness", weight: 1 },
    ]);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
