import { expect, test } from "bun:test";
import { CATEGORY_NAMES } from "./categories.ts";
import { ENTITY_GROUPS, GROUP_OF_CATEGORY, entityGroup } from "./entity-groups.ts";

test("an entity set lands in its first category's group", () => {
  const std = (name: string) => entityGroup({ name, entityClass: "standard" });
  expect(std("BusinessPartners")).toBe("business-partners");
  expect(std("SalesOpportunities")).toBe("sales");
  expect(std("Quotations")).toBe("sales");
  expect(std("Users")).toBe("administration");
  expect(entityGroup({ name: "U_FOO", entityClass: "udt" })).toBe("udt");
  expect(entityGroup({ name: "U_FOO", entityClass: "udo" })).toBe("udo");
  expect(std("Nope")).toBe("other");
});

test("every category maps into ENTITY_GROUPS", () => {
  for (const c of CATEGORY_NAMES) expect(ENTITY_GROUPS).toContain(GROUP_OF_CATEGORY[c] as never);
  expect(Object.keys(GROUP_OF_CATEGORY).sort()).toEqual([...CATEGORY_NAMES].sort());
});
