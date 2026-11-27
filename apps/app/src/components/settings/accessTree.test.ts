import { expect, test } from "bun:test";
import { changesOf, setLevel, treeOf, type Entity } from "./accessTree.ts";

const E: Entity[] = [
  { name: "Activities", label: "Activities", group: "crm", writable: false },
  { name: "Orders", label: "Sales Orders", group: "sales", writable: true },
  { name: "Quotations", label: "Sales Quotations", group: "sales", writable: true },
  { name: "PurchaseOrders", label: "Purchase Orders", group: "purchasing", writable: false },
  { name: "PurchaseQuotations", label: "Purchase Quotations", group: "purchasing", writable: false },
];

test("treeOf groups in ENTITY_GROUPS order, with group levels and summaries", () => {
  const tree = treeOf(E, { fallback: "read", levels: { Quotations: "write" } }, null, "");
  expect(tree.map((r) => r.group)).toEqual(["sales", "purchasing", "crm"]);
  const [sales, purchasing] = tree;
  expect(sales!.level).toBe("mixed");
  expect(sales!.summary).toEqual({ read: 1, write: 1, total: 2 });
  expect(sales!.writable).toBe(true);
  expect(purchasing!.level).toBe("read");
  expect(purchasing!.writable).toBe(false);
  expect(purchasing!.subRows!.map((r) => r.name)).toEqual(["PurchaseOrders", "PurchaseQuotations"]);
});

test("Write off WRITABLE is drawn as Read", () => {
  const [, , crm] = treeOf(E, { fallback: "write", levels: {} }, null, "");
  expect(crm!.subRows![0]!.level).toBe("read");
  expect(crm!.summary).toEqual({ read: 1, write: 0, total: 1 });
});

test("user view: a level that differs from the preset is changed, with the preset's as base", () => {
  const preset = { fallback: "read" as const, levels: { Orders: "write" as const } };
  const user = { fallback: "read" as const, levels: { Orders: "read" as const } };
  const [sales] = treeOf(E, user, preset, "");
  const orders = sales!.subRows!.find((r) => r.name === "Orders")!;
  expect(orders).toMatchObject({ level: "read", base: "write", changed: true });
  const quotations = sales!.subRows!.find((r) => r.name === "Quotations")!;
  expect(quotations).toMatchObject({ level: "read", base: "read", changed: false });
});

test("setLevel clamps Write off WRITABLE and drops what is inherited", () => {
  expect(setLevel({}, ["Quotations", "Activities"], "write", () => "read")).toEqual({ Quotations: "write" });
  expect(setLevel({ Orders: "none" }, ["Orders"], "read", () => "read")).toEqual({});
  // an inherited Write off WRITABLE is Read, so an explicit Read there is no change either
  expect(setLevel({ Activities: "none" }, ["Activities"], "read", () => "write")).toEqual({});
});

test("search keeps the matching rows of a group only", () => {
  const tree = treeOf(E, { fallback: "read", levels: {} }, null, "quot");
  expect(tree.map((r) => r.group)).toEqual(["sales", "purchasing"]);
  expect(tree[0]!.subRows!.map((r) => r.name)).toEqual(["Quotations"]);
  expect(treeOf(E, { fallback: "read", levels: {} }, null, "ORDERS")[0]!.subRows!.map((r) => r.name)).toEqual(["Orders"]);
});

test("changesOf counts exceptions that still differ from the preset", () => {
  const preset = { fallback: "read" as const, levels: { Orders: "write" as const } };
  expect(changesOf({ Orders: "write", Items: "none", Activities: "read" }, preset)).toBe(1);
});
