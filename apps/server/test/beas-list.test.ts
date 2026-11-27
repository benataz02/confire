import { expect, test } from "bun:test";
import type { B1EntitySchema, B1Field } from "@confire/b1";
import { compileList } from "../src/entity-list.ts";

// Beas' dialect (BEAS_ENTITIES, verified on hera's Beas 2026-11-25): `like` for text, `$top` + `$skip`
// with an `$orderby` always, no `$count`, no `odata.maxpagesize`. Pure.

const f = (name: string, kind: B1Field["kind"]): B1Field => ({ name, kind, edmType: "" });
const RECL: B1EntitySchema = {
  name: "Reclamation", entityType: "Reclamation", table: "", label: "Reclamation", entityClass: "standard", keys: ["id"],
  fields: [f("id", "number"), f("cardCode", "string"), f("cardName", "string"), f("status", "number")],
};

test("Beas: like, the key's order, top + skip, no count", () => {
  const q = compileList(RECL, {
    select: ["cardName"], filter: [{ field: "cardName", op: "contains", value: "o'k" }, { field: "status", op: "eq", value: 1 }],
    orderby: [], search: "roy", searchFields: ["cardCode"],
  }, { pageSize: 40, count: true, beas: true });
  expect(q).toEqual({
    select: ["id", "cardName"],
    filter: "((cardName like '%o''k%') and (status eq 1)) and (cardCode like '%roy%')",
    orderby: "id desc", top: 40, skip: 0,
  });
});

test("Beas: a list's own order stands; startswith is a prefix", () => {
  const q = compileList(RECL, { select: [], filter: [{ field: "cardCode", op: "startswith", value: "C1" }], orderby: [{ field: "cardName", dir: "asc" }] },
    { pageSize: 1, beas: true });
  expect(q).toEqual({ filter: "cardCode like 'C1%'", orderby: "cardName", top: 1, skip: 0 });
});
