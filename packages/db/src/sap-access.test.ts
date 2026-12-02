import { expect, test } from "bun:test";
import { canRead, canWrite, DEFAULT_PRESETS, levelOf, presetProblems, resolveAccess, sapRoleOf } from "./sap-access.ts";

test("override beats preset beats fallback", () => {
  const a = resolveAccess("member", { fallback: "read", levels: { Orders: "write", Users: "none" } }, { Orders: "none" });
  expect(levelOf(a, "Orders")).toBe("none");
  expect(levelOf(a, "Users")).toBe("none");
  expect(levelOf(a, "UDT_NEW_TABLE")).toBe("read");
});
test("owner is write on everything", () => {
  const a = resolveAccess("owner", { fallback: "none", levels: { Orders: "none" } }, { Orders: "none" });
  expect(canWrite(a, "Orders")).toBe(true);
  expect(canRead(a, "EmployeesInfo")).toBe(true);
});
test("Write is honoured on any set", () => {
  const a = { fallback: "write", levels: {} } as const;
  expect(canWrite(a, "Activities")).toBe(true);
  expect(canRead(a, "Activities")).toBe(true);
  expect(canWrite({ fallback: "read", levels: { PurchaseOrders: "write" } }, "PurchaseOrders")).toBe(true);
});
test("member default is today's behaviour", () => {
  const m = DEFAULT_PRESETS.member;
  expect(canWrite(m, "Quotations")).toBe(true);
  expect(canRead(m, "EmployeesInfo")).toBe(false);
  expect(canRead(m, "Activities")).toBe(true);
  expect(canWrite(m, "Activities")).toBe(false);
  for (const e of [
    "EmployeesInfo", "EmployeeImages", "EmployeeTransfers", "ProjectManagementTimeSheet", "Users", "UserPermissionTree",
    "UserGroups", "QueryAuthGroups", "SingleUserConnections", "B1Sessions", "DataPrivacyProtection", "DataSensitiveStatus",
  ]) expect(canRead(m, e)).toBe(false);
});
test("inherited object keys fall back", () => {
  const a = { fallback: "none", levels: {} } as const;
  expect(levelOf(a, "constructor")).toBe("none");
  expect(canRead(a, "constructor")).toBe(false);
});
test("admin default reads everything, writes only the sales documents and partners", () => {
  const a = DEFAULT_PRESETS.admin;
  for (const e of ["Quotations", "Orders", "BusinessPartners", "DeliveryNotes", "Invoices", "Reclamation"]) expect(canWrite(a, e)).toBe(true);
  expect(canRead(a, "Users")).toBe(true);
  for (const e of ["Users", "Items", "PriceLists", "UserFieldsMD"]) expect(canWrite(a, e)).toBe(false);
});
test("sapRoleOf", () => {
  expect(sapRoleOf("admin")).toBe("admin");
  expect(sapRoleOf("member")).toBe("member");
  expect(sapRoleOf("anything")).toBe("member");
});
test("presetProblems names every bad entry, never an unknown name", () => {
  expect(presetProblems({ fallback: "write", levels: { Activities: "write", Orders: "maybe", GoneUdt: "read" } }))
    .toEqual([expect.stringContaining("Orders")]);
  expect(presetProblems({ fallback: "x" as never, levels: {} })).toHaveLength(1);
  expect(presetProblems({ levels: {} })).toEqual([]);
});
