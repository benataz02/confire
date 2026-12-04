import { messageBundle, ui5Basque } from "@confire/ui/i18n.ts";

// The staff app's texts, English the base (@confire/ui/i18n.ts). `i18n/messagebundle_<locale>.properties`
// plus every `<area>.<locale>.properties` (a feature's beside it, the shell's in i18n/parts) merge into one
// bundle; the locale is the file name's (localeOf). The shared shells register beside it.
export const useI18n = messageBundle("@confire/app",
  import.meta.glob<string>("./**/*.properties", { query: "?raw", import: "default" }));
messageBundle("@confire/ui",
  import.meta.glob<string>("../../../packages/ui/src/i18n/**/*.properties", { query: "?raw", import: "default" }));
ui5Basque(import.meta.glob<string>("../../../packages/ui/src/i18n-ui5/*.eu.properties", { query: "?raw", import: "default" }));
