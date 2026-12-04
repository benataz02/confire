import { z } from "zod";

// A person's own settings (user settings spec, docs/superpowers/specs/2026-12-04-user-settings-design.md):
// one json field on the user, written by the Settings dialog of both apps. The UI's menus take their
// ids from these lists, so nothing can be offered that the server refuses.

export const LANGUAGE_IDS = ["en", "es", "eu"] as const;
export const REGION_IDS = ["ES", "PT", "FR", "DE", "IT", "GB", "IE", "US", "MX", "AR", "CO", "CL"] as const;
export const HOUR_CYCLES = ["h12", "h23"] as const;
export const THEME_IDS = [
  "sap_horizon", "sap_horizon_dark", "sap_horizon_hcb", "sap_horizon_hcw", "sap_horizon_auto", "sap_horizon_hc_auto",
  "sap_fiori_3", "sap_fiori_3_dark", "sap_fiori_3_hcb", "sap_fiori_3_hcw",
] as const;

export const PreferencesZ = z.object({
  language: z.enum(LANGUAGE_IDS).optional(),
  region: z.enum(REGION_IDS).optional(),
  hourCycle: z.enum(HOUR_CYCLES).optional(),
  theme: z.enum(THEME_IDS).optional(),
}).strict();

export type Preferences = z.infer<typeof PreferencesZ>;
