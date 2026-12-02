// The SAP access rule: what one user may do on an SAP entity set in Confire. Pure and shared
// (server enforces, app hides) — docs/superpowers/specs/2026-11-26-sap-permissions-design.md.

export type SapLevel = "none" | "read" | "write";
export const SAP_LEVELS: readonly SapLevel[] = ["none", "read", "write"];
export type SapPreset = { fallback: SapLevel; levels: Record<string, SapLevel> };
export type SapAccess = SapPreset;
export type SapRole = "admin" | "member";

/** The Member default's write list (the pages' entities + the copy targets). Write on a set is the
 *  only thing that lets Confire write it, from any page, tool or MCP. */
export const WRITABLE: ReadonlySet<string> = new Set([
  "Quotations", "Orders", "BusinessPartners", "Items", "DeliveryNotes", "Invoices",
]);

/** No stored row = this preset, so a new workspace and a new SAP entity set need no backfill. */
export const DEFAULT_PRESETS: Record<SapRole, SapPreset> = {
  // Reads everything, writes only the sales documents and partners (user, 2026-12-02): Write is the
  // only fence on a write. Reclamation is Beas' (read-only in Confire today).
  admin: {
    fallback: "read",
    levels: Object.fromEntries(["Quotations", "Orders", "BusinessPartners", "DeliveryNotes", "Invoices", "Reclamation"].map((e) => [e, "write"])),
  },
  member: {
    fallback: "read",
    levels: {
      ...Object.fromEntries([...WRITABLE].map((e) => [e, "write"])),
      // The twelve sets that were the admin-only reads: personal/HR data, or user and security setup.
      // Built against SAP's FP2608 entity list (b1-mcp-server's category map).
      EmployeesInfo: "none", // employees' personal records: addresses, ID numbers, salary, bank details
      EmployeeImages: "none", // employees' photos
      EmployeeTransfers: "none", // a named employee's moves between branches and departments
      ProjectManagementTimeSheet: "none", // named people's working hours
      Users: "none", // SAP user accounts: who may sign in, superuser flags
      UserPermissionTree: "none", // what each user may do in SAP
      UserGroups: "none", // security groups and who is in them
      QueryAuthGroups: "none", // which users may run which saved queries
      SingleUserConnections: "none", // who is signed in to SAP, and from where
      B1Sessions: "none", // live SAP sessions
      DataPrivacyProtection: "none", // the personal-data protection setup and its access log
      DataSensitiveStatus: "none", // which fields are classed as personal data
    },
  },
};

/** The owner: Write on everything, never editable. */
export const OWNER_ACCESS: SapAccess = { fallback: "write", levels: {} };

/** A user's access: the owner's is fixed; else their role's preset with their own exceptions on top. */
export function resolveAccess(role: string, preset: SapPreset, overrides: Record<string, SapLevel>): SapAccess {
  if (role === "owner") return OWNER_ACCESS;
  return { fallback: preset.fallback, levels: { ...preset.levels, ...overrides } };
}

/** The stored level. Own keys only: "constructor" or "toString" must
 *  fall back, not resolve to an inherited function (this file is the security boundary). */
export const levelOf = (a: SapAccess, entity: string): SapLevel =>
  Object.hasOwn(a.levels, entity) ? a.levels[entity]! : a.fallback;

export const canRead = (a: SapAccess, entity: string): boolean => levelOf(a, entity) !== "none";
export const canWrite = (a: SapAccess, entity: string): boolean => levelOf(a, entity) === "write";

// Never called for an owner (resolveAccess answers that first).
export const sapRoleOf = (role: string): SapRole => (role === "admin" ? "admin" : "member");

/** Every problem of a stored document, one line each. Names are not checked against any entity
 *  list: a UDT or an entity set SAP has since dropped stays harmless. */
export function presetProblems(p: { fallback?: SapLevel; levels: Record<string, string> }): string[] {
  const known = (l: string) => (SAP_LEVELS as readonly string[]).includes(l);
  const out: string[] = [];
  for (const [entity, level] of Object.entries(p.levels)) {
    if (!known(level)) out.push(`${entity}: unknown level "${level}"`);
  }
  if (p.fallback !== undefined && !known(p.fallback)) out.push(`unknown fallback level "${p.fallback}"`);
  return out;
}
