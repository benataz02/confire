// The license as the shell reads it off `me` (licensing spec 2026-12-03 §5.2): the server's `allows` for a
// browser, which cannot import @confire/db/license (it reads the database). The server is the fence.
export type ShellLicense = { configurator: boolean; portal: boolean; crm: boolean };
export type ShellNeed = "configurator" | "portal" | "crm" | "requests";

/** Clients' requests need both add-ons. No license yet (`me` loading) allows nothing. */
export const licensed = (l: ShellLicense | undefined, need: ShellNeed): boolean =>
  !!l && (need === "requests" ? l.configurator && l.portal : l[need]);

/** The pages an add-on brings, by path (the shell's nav, the home's tiles): without it their read is refused. */
const PAGE_NEEDS: Record<string, ShellNeed> = {
  "/configurations": "configurator", "/configurations/new": "configurator", "/models": "configurator", "/masterdata": "configurator",
  "/requests": "requests", "/portal/invitations": "portal",
};
export const pageAllowed = (to: string | undefined, l: ShellLicense | undefined): boolean =>
  !to || !PAGE_NEEDS[to] || licensed(l, PAGE_NEEDS[to]);
