/** Chromium ships no Basque in Intl (155: only PluralRules knows `eu`), so asked for `eu` every date,
 *  number and "5 minutes ago" falls back to the browser's language. On a Basque page whose browser
 *  lacks it, FormatJS's CLDR polyfills replace the three constructors before the first render
 *  (Firefox and Safari have Basque: nothing loads). They carry en and es too, so the Settings
 *  dialog's example line still draws another language, though without its region (en-GB reads as
 *  en-US there). Order matters: dates use numbers.
 *  shortcut: a page that is not Basque at load gets no polyfill, so the dialog's example for
 *  Euskara draws in the browser's language until Save reloads; load it on that pick if it matters. */
export async function polyfillBasque(locale: string): Promise<void> {
  if (locale.split("-")[0] !== "eu") return;
  // Imported here: their locale matcher would otherwise load on every page, Basque or not.
  const [{ shouldPolyfill: needsNumbers }, { shouldPolyfill: needsDates }, { shouldPolyfill: needsRelative }] = await Promise.all([
    import("@formatjs/intl-numberformat/should-polyfill.js"),
    import("@formatjs/intl-datetimeformat/should-polyfill.js"),
    import("@formatjs/intl-relativetimeformat/should-polyfill.js"),
  ]);
  if (needsNumbers("eu")) {
    await import("@formatjs/intl-numberformat/polyfill-force.js");
    await Promise.all([
      import("@formatjs/intl-numberformat/locale-data/eu.js"),
      import("@formatjs/intl-numberformat/locale-data/es.js"),
      import("@formatjs/intl-numberformat/locale-data/en.js"),
    ]);
  }
  if (needsDates("eu")) {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone; // the native one: the polyfill's default is UTC
    await import("@formatjs/intl-datetimeformat/polyfill-force.js");
    await Promise.all([
      import("@formatjs/intl-datetimeformat/add-all-tz.js"),
      import("@formatjs/intl-datetimeformat/locale-data/eu.js"),
      import("@formatjs/intl-datetimeformat/locale-data/es.js"),
      import("@formatjs/intl-datetimeformat/locale-data/en.js"),
    ]);
    (Intl.DateTimeFormat as unknown as { __setDefaultTimeZone(tz: string): void }).__setDefaultTimeZone(zone);
  }
  if (needsRelative("eu")) {
    await import("@formatjs/intl-relativetimeformat/polyfill-force.js");
    await Promise.all([
      import("@formatjs/intl-relativetimeformat/locale-data/eu.js"),
      import("@formatjs/intl-relativetimeformat/locale-data/es.js"),
      import("@formatjs/intl-relativetimeformat/locale-data/en.js"),
    ]);
  }
}
