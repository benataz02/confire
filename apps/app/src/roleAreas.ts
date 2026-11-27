// What each workspace role reaches in Confire itself (SAP access is the separate, per-entity `me.sap`):
// the one list the side nav, the search, the home tiles and Settings → Users read. The server's
// procedure builders are the boundary; this only decides what is drawn.
export type Area =
  | "configs" | "requests" | "reports" | "notifications"
  | "models" | "masterdata" | "aiUsage" | "invitations" | "settings" | "roles";

const MEMBER: readonly Area[] = ["configs", "requests", "reports", "notifications"];
const ADMIN: readonly Area[] = [...MEMBER, "models", "masterdata", "aiUsage", "invitations", "settings"];

export const ROLE_AREAS: Record<"owner" | "admin" | "member", readonly Area[]> = {
  member: MEMBER,
  admin: ADMIN,
  owner: [...ADMIN, "roles"],
};

/** i18n keys (parts/access.*.properties). */
export const AREA_TEXT: Record<Area, string> = {
  configs: "ROLE_AREA_CONFIGS",
  requests: "ROLE_AREA_REQUESTS",
  reports: "ROLE_AREA_REPORTS",
  notifications: "ROLE_AREA_NOTIFICATIONS",
  models: "ROLE_AREA_MODELS",
  masterdata: "ROLE_AREA_MASTERDATA",
  aiUsage: "ROLE_AREA_AIUSAGE",
  invitations: "ROLE_AREA_INVITATIONS",
  settings: "ROLE_AREA_SETTINGS",
  roles: "ROLE_AREA_ROLES",
};

export const hasArea = (role: string | undefined, area: Area): boolean =>
  (ROLE_AREAS[role as keyof typeof ROLE_AREAS] ?? []).includes(area);
