import { useEffect, useState } from "react";
import { setTheme as applyTheme } from "@ui5/webcomponents-base/dist/config/Theme.js";
import { boot } from "@ui5/webcomponents-base/dist/Boot.js";
import { getIconData } from "@ui5/webcomponents-base/dist/asset-registries/Icons.js";
import type { THEME_IDS } from "@confire/db/preferences";

// Theme and content density, remembered per browser — the user menu of both apps offers them.

export const THEMES = [
  { id: "sap_horizon", label: "Morning Horizon" },
  { id: "sap_horizon_dark", label: "Evening Horizon" },
  { id: "sap_horizon_hcb", label: "Horizon High Contrast Black" },
  { id: "sap_horizon_hcw", label: "Horizon High Contrast White" },
  { id: "sap_horizon_auto", label: "Horizon Auto" },
  { id: "sap_horizon_hc_auto", label: "Horizon High Contrast Auto" },
  { id: "sap_fiori_3", label: "Quartz Light" },
  { id: "sap_fiori_3_dark", label: "Quartz Dark" },
  { id: "sap_fiori_3_hcb", label: "Quartz High Contrast Black" },
  { id: "sap_fiori_3_hcw", label: "Quartz High Contrast White" },
] as const satisfies readonly { id: (typeof THEME_IDS)[number]; label: string }[];

export type Density = "cozy" | "compact";

/** The theme the user picked in a user menu, else Horizon Auto: Morning or Evening by the OS, as
 *  confire.ai. Nothing is stored until someone picks, so the OS keeps deciding for whoever never did. */
export const storedTheme = () => localStorage.getItem("theme") ?? "sap_horizon_auto";

/** The 72 faces Horizon draws on every page: body, bold, headers, Semibold, buttons
 *  (SemiboldDuplex) and the object header title (Black). UI5's @font-face has no font-display, so a
 *  face still on its way is invisible text. */
const FACES = ['1rem "72"', 'bold 1rem "72"', '1rem "72-Bold"', '1rem "72-Semibold"', '1rem "72-SemiboldDuplex"', '1rem "72Black"'];

/** Each SPA awaits it before its first render. UI5 always boots in Morning: the bundle runs UI5's
 *  shared chunks, whose components boot it, before main.tsx's own imports register the other
 *  themes — and UI5 drops a theme registered mid-boot. So the theme is set once UI5 has booted, and
 *  nothing is drawn until it is in: the first frame is already Evening on a dark OS. The theme's icon
 *  set (a chunk UI5 loads on the first icon) and the 72 faces are in too, so the shell's first frame
 *  has its icons and its text. At most 3 s: a CDN that never answers still gets an app. */
export async function applyStoredTheme() {
  applyDensity(storedDensity());
  await boot();
  await applyTheme(storedTheme());
  await Promise.race([
    Promise.allSettled([getIconData("add"), ...FACES.map((f) => document.fonts.load(f))]),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
}

const bodyDensity = (): Density =>
  document.body.classList.contains("ui5-content-density-compact") ? "compact" : "cozy";

/** Density is per device ("optimize for touch"), so it stays in this browser only, never on the user. */
export const storedDensity = (): Density => (localStorage.getItem("density") as Density | null) ?? bodyDensity();

/** The body's density classes, nothing stored: the Settings dialog previews with it. */
export function applyDensity(d: Density): void {
  document.body.classList.toggle("ui5-content-density-compact", d === "compact");
  document.body.classList.toggle("ui5-content-density-cozy", d !== "compact");
}

/** A theme drawn, nothing stored: the Settings dialog previews with it; Cancel draws the stored one. */
export const previewTheme = (id: string): void => void applyTheme(id);


export function useAppearance() {
  const [density, setDensity] = useState<Density>(() => (localStorage.getItem("density") as Density) ?? bodyDensity());
  const [theme, setThemeState] = useState(storedTheme);

  useEffect(() => {
    document.body.classList.toggle("ui5-content-density-compact", density === "compact");
    document.body.classList.toggle("ui5-content-density-cozy", density !== "compact");
    localStorage.setItem("density", density);
  }, [density]);

  const setTheme = (id: string) => {
    localStorage.setItem("theme", id);
    setThemeState(id);
    void applyTheme(id);
  };

  return { theme, setTheme, density, setDensity };
}
