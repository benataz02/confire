// The pages' field rule: which fields an entity page's form may change. Whether a user writes a set at
// all is their SAP access (Settings → Users, @confire/db/sap-access) and nothing else; a set with no
// profile here is written by the tools (every schema field), and by the pages only on its U_ fields.
//
// Hand-written on purpose. Inferring "which fields are safe to edit" from $metadata is a rules
// engine nobody asked for, and it would guess wrong on precisely the fields (posting dates,
// account codes, calculated totals) where guessing wrong costs money.
//
// Only the WRITE rule lives here. How a page looks — title, sections, columns — is the declared
// feature config in apps/app/src/features; entities.metadata hands this rule to the browser as
// `Editable`/`Required`, so the form and the allowlist read one rule and cannot drift.
// DeliveryNotes and Invoices are absent: the pages make them by copy only (doc-copy.ts' allowlist).

export type EntityProfile = {
  /** header fields a user may change. NOT a display list — this is the write allowlist. */
  editable: string[];
  /** must be present in a create payload */
  requiredOnCreate: string[];
  /** collections whose lines may be edited/added */
  editableCollections: string[];
};

export const ENTITY_PROFILES: Record<string, EntityProfile> = {
  Quotations: {
    editable: ["CardCode", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"],
    requiredOnCreate: ["CardCode", "DocumentLines"],
    editableCollections: ["DocumentLines"],
  },
  Orders: {
    editable: ["CardCode", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"],
    requiredOnCreate: ["CardCode", "DocumentLines"],
    editableCollections: ["DocumentLines"],
  },
  BusinessPartners: {
    editable: ["CardName", "Phone1", "Cellular", "EmailAddress", "Notes", "FreeText", "SalesPersonCode", "Currency", "LanguageCode"],
    requiredOnCreate: ["CardCode", "CardName", "CardType"],
    editableCollections: [],
  },
  Items: {
    editable: ["ItemName", "ForeignName", "BarCode", "User_Text", "SalesUnit", "InventoryUOM", "PurchaseUnit"],
    requiredOnCreate: ["ItemCode", "ItemName"],
    editableCollections: [],
  },
};

const NO_FIELDS: EntityProfile = { editable: [], requiredOnCreate: [], editableCollections: [] };

/** Own keys only: "constructor" must not resolve to an inherited function. */
export const profileOf = (entity: string): EntityProfile =>
  Object.hasOwn(ENTITY_PROFILES, entity) ? ENTITY_PROFILES[entity]! : NO_FIELDS;

/** Keep only fields the profile allows, plus U_ UDFs (a tenant's own columns are theirs to set).
 *  Returns the filtered payload and what it dropped, so the caller can refuse rather than
 *  silently write less than the user asked for. */
export function pickEditable(
  profile: EntityProfile,
  data: Record<string, unknown>,
  opts: { create: boolean },
): { payload: Record<string, unknown>; rejected: string[] } {
  const allowed = new Set([...profile.editable, ...profile.editableCollections]);
  if (opts.create) for (const f of profile.requiredOnCreate) allowed.add(f);

  const payload: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (allowed.has(k) || k.startsWith("U_")) payload[k] = v;
    else rejected.push(k);
  }
  return { payload, rejected };
}

export function missingRequired(profile: EntityProfile, data: Record<string, unknown>): string[] {
  return profile.requiredOnCreate.filter((f) => {
    const v = data[f];
    return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
  });
}

/** Documents Confire can ask SAP to render as a PDF. The
 *  list is the boundary, enforced in the routers, not by which page drew a button. An entry
 *  here also needs a matching layout code in the agent's `apiGateway.layouts`. */
export const PRINTABLE = new Set(["Quotations", "Orders", "DeliveryNotes", "Invoices"]);

/** Beas entity sets the entity pages read (`entities.*`, read-only: no write procedure takes one), on the Beas transport
 *  with Beas' schema. Every other name is B1's. */
export const BEAS_ENTITIES: ReadonlySet<string> = new Set(["Reclamation"]);
