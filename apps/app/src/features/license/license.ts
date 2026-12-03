// The license as the shell reads it off `me` (licensing spec 2026-12-03 §5.2): the server's `allows` for a
// browser, which cannot import @confire/db/license (it reads the database). The server is the fence.
export type ShellLicense = { configurator: boolean; portal: boolean };
export type ShellNeed = "configurator" | "portal" | "requests";

/** Clients' requests need both add-ons. No license yet (`me` loading) allows nothing. */
export const licensed = (l: ShellLicense | undefined, need: ShellNeed): boolean =>
  !!l && (need === "requests" ? l.configurator && l.portal : l[need]);
