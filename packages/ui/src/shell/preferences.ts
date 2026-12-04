import { useEffect } from "react";
import { PreferencesZ, type Preferences } from "@confire/db/preferences";

// The user's saved settings (user settings spec §3) and this browser's cache of them. The cache is
// what the first frame draws from (theme, language, region, time format are read synchronously at
// boot); the server value is what follows the person across browsers and between the two apps.

const KEYS = Object.keys(PreferencesZ.shape) as (keyof Preferences)[];

/** The server's value, or null for none saved — also for one this client cannot read (a region
 *  removed since, a hand-edited row): never a crash, never a reload loop. */
export const parsePreferences = (v: unknown): Preferences | null => PreferencesZ.nullable().catch(null).parse(v);

/** What this browser has cached; a key it cannot read counts as unset. */
export function readCached(): Preferences {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    const v = PreferencesZ.shape[k].safeParse(localStorage.getItem(k) ?? undefined);
    if (v.success && v.data !== undefined) out[k] = v.data;
  }
  return out as Preferences;
}

/** Make the cache exactly `p`: its keys set, the others removed. A storage that refuses (full,
 *  blocked) is left as it is; shouldReload then sees the write did not take. */
export function writeCached(p: Preferences): void {
  try {
    for (const k of KEYS) {
      const v = p[k];
      if (v === undefined) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    }
  } catch { /* see shouldReload */ }
}

export const differs = (a: Preferences, b: Preferences): boolean => KEYS.some((k) => a[k] !== b[k]);

/** Reload only once the cache holds the server value: a cache that cannot take it would reload forever. */
export const shouldReload = (server: Preferences, cachedAfterWrite: Preferences): boolean => !differs(server, cachedAfterWrite);

let saved: Preferences | null = null;
/** The dialog's Save, once the server took it. */
export const markSaved = (p: Preferences): void => { saved = p; };
/** Where the dialog starts: this page's last Save (the shells' `me` is cached for good, so after a
 *  Save that did not reload it still holds the old value), else the server's, else this browser's. */
export const startingPreferences = (server: Preferences | null): Preferences => saved ?? server ?? readCached();

let synced = false;
/** Both shells: on the first `me` of a page load, a saved server value the cache lacks (a Save in the
 *  other app, another browser) is cached and the page reloads once to draw with it. Once per load:
 *  `me` is cached for good, so after a Save that does not reload (theme only) a later comparison
 *  would see the old server value. `undefined` = `me` not loaded yet; null = none saved, local
 *  choices stand. */
export function usePreferencesSync(server: unknown): void {
  useEffect(() => {
    if (synced || server === undefined) return;
    synced = true;
    const p = parsePreferences(server);
    if (!p || !differs(p, readCached())) return;
    writeCached(p);
    if (shouldReload(p, readCached())) location.reload();
  }, [server]);
}
