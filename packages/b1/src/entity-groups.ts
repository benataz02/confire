import { categoriesOf } from "./categories.ts";
import type { B1EntityRef } from "./metadata.ts";

/** The permissions screen's groups, in display order. `beas` is the caller's: Beas' sets are not in SAP's map. */
export const ENTITY_GROUPS = ["sales", "purchasing", "business-partners", "inventory", "production", "finance", "banking",
  "service", "crm", "hr", "master-data", "reporting", "administration", "localization", "udt", "udo", "beas", "other"] as const;
export type EntityGroup = (typeof ENTITY_GROUPS)[number];

/** Every category name -> its group (a Record, so a category added to the map without a group fails the test). */
export const GROUP_OF_CATEGORY: Record<string, EntityGroup> = {
  sales: "sales",
  purchase: "purchasing",
  banking: "banking",
  finance: "finance",
  inventory: "inventory",
  production: "production",
  "business-partner": "business-partners",
  hr: "hr",
  service: "service",
  "master-data": "master-data",
  customization: "administration",
  system: "administration",
  crm: "crm",
  localization: "localization",
  reporting: "reporting",
  ui: "administration",
  "user-defined-table": "udt",
  "user-defined-object": "udo",
};

// ponytail: the first category decides; an entity in several lands in SAP's first, no weighing
export const entityGroup = (ref: Pick<B1EntityRef, "name" | "entityClass">): EntityGroup => {
  const first = categoriesOf(ref)[0];
  return (first && GROUP_OF_CATEGORY[first]) || "other";
};
