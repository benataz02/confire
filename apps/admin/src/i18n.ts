import { setLanguage } from "@ui5/webcomponents-base/dist/config/Language.js";
import { messageBundle, textsLoaded } from "@confire/ui/i18n.ts";

// The admin panel is English only (spec §5.1): its own words are written in the components. The one
// bundle it registers is the staff app's assistant part — the AI usage report's texts (UsageReport) —
// beside @confire/ui's, both English only, and UI5 itself in English whatever the browser asks.
export const useI18n = messageBundle("@confire/admin",
  import.meta.glob<string>("../../app/src/features/assistant/assistant.en.properties", { query: "?raw", import: "default" }));
messageBundle("@confire/ui",
  import.meta.glob<string>("../../../packages/ui/src/i18n/**/*{_en,.en}.properties", { query: "?raw", import: "default" }));
await setLanguage("en");
await textsLoaded(); // main.tsx imports this first: the first render already has its texts
