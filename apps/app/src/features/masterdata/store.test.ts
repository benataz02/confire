import { expect, test } from "bun:test";
import { storeMasterdata } from "./store.ts";

test("a query is stored with the columns its test read answered, labels pruned to them", async () => {
  const calls: unknown[] = [];
  const api = { queryPage: async () => ({ columns: ["ItemCode", "ItemName"] }), save: async (i: unknown) => { calls.push(i); return { id: "m1" }; } };
  const q = { target: "b1" as const, query: { entitySet: "Items" }, columns: ["ItemCode", "Typo"], labels: { ItemCode: "Code", Typo: "x" }, hidden: ["Typo"] };
  const r = await storeMasterdata(api as never, { name: "Items", kind: "query", query: q });
  expect(r.id).toBe("m1");
  expect(calls[0]).toMatchObject({ kind: "query", query: { columns: ["ItemCode", "ItemName"], labels: { ItemCode: "Code" } } });
  expect((calls[0] as { query: { hidden?: string[] } }).query.hidden ?? []).toEqual([]);
  expect(r.stored).toEqual(calls[0] as never);
});

test("a table is saved as given, with no read", async () => {
  let read = false;
  const api = { queryPage: async () => { read = true; return { columns: [] }; }, save: async () => ({ id: "t1" }) };
  const input = { name: "Sizes", kind: "table", columns: [{ key: "k", label: "K", type: "string" }], rows: [["a"]] };
  const r = await storeMasterdata(api as never, input as never);
  expect(read).toBe(false);
  expect(r).toEqual({ id: "t1", stored: input as never });
});
