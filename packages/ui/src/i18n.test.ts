import { expect, test } from "bun:test";

// UI5's .properties parser reads `window` on import; nothing else here needs a DOM.
(globalThis as { window?: unknown }).window ??= globalThis;
const { messageLoaders } = await import("./i18n.ts");

test("each language is laid over English, so an untranslated key reads in English", async () => {
  const loaders = messageLoaders({
    "./i18n/messagebundle_en.properties": async () => "# a comment\nNAV_HOME=Home\nUSER_MENU_DENSITY=Density",
    "./i18n/messagebundle_pt_BR.properties": async () => "NAV_HOME=Início",
  });
  expect(Object.keys(loaders).sort()).toEqual(["en", "pt_BR"]);
  expect(await loaders.pt_BR!()).toEqual({ NAV_HOME: "Início", USER_MENU_DENSITY: "Density" });
  expect(await loaders.en!()).toEqual({ NAV_HOME: "Home", USER_MENU_DENSITY: "Density" });
});

test("part files for one language merge, and that language still lays over English", async () => {
  const loaders = messageLoaders({
    "./i18n/messagebundle_en.properties": async () => "NAV_HOME=Home",
    "./i18n/parts/shell.en.properties": async () => "NAV_SETTINGS=Settings",
    "./i18n/parts/shell.es.properties": async () => "NAV_SETTINGS=Configuración",
  });
  expect(await loaders.en!()).toEqual({ NAV_HOME: "Home", NAV_SETTINGS: "Settings" });
  expect(await loaders.es!()).toEqual({ NAV_HOME: "Home", NAV_SETTINGS: "Configuración" });
});

test("every file of a language and of English is requested before any arrives", async () => {
  const started: string[] = [];
  const release: (() => void)[] = [];
  const file = (name: string, body: string) => () => {
    started.push(name);
    return new Promise<string>((res) => release.push(() => res(body)));
  };
  const loaders = messageLoaders({
    "./i18n/parts/a.en.properties": file("a.en", "K=a-en\nA=a"),
    "./i18n/parts/b.en.properties": file("b.en", "K=b-en"),
    "./i18n/parts/a.es.properties": file("a.es", "K=a-es"),
    "./i18n/parts/b.es.properties": file("b.es", "K=b-es\nB=b"),
  });
  const es = loaders.es!();
  await Promise.resolve();
  expect(started.sort()).toEqual(["a.en", "a.es", "b.en", "b.es"]);
  // Released in reverse: the merge still follows path order, and Spanish still lies over English.
  for (const r of release.reverse()) r();
  expect(await es).toEqual({ A: "a", B: "b", K: "b-es" });
});

test("the first render shows the texts, never their keys", async () => {
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null };
  const { messageBundle, textsLoaded } = await import("./i18n.ts");
  const { createElement } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const useTexts = messageBundle("@confire/test", { "./i18n/messagebundle_en.properties": async () => "HELLO=Hello" });
  await textsLoaded();
  // renderToString runs no effects: what it returns is the first paint.
  expect(renderToString(createElement(() => useTexts().getText("HELLO")))).toBe("Hello");
});

test("the menus offer exactly what the server accepts", async () => {
  const { LANGUAGES } = await import("./i18n.ts");
  const { THEMES } = await import("./appearance.ts");
  const { LANGUAGE_IDS, THEME_IDS } = await import("@confire/db/preferences");
  expect(LANGUAGES.map((l) => l.id)).toEqual([...LANGUAGE_IDS]);
  expect(THEMES.map((t) => t.id)).toEqual([...THEME_IDS]);
});
