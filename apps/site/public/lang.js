// The browser's language by default: an English (unprefixed) page whose visitor prefers Spanish or
// Basque replaces itself with that language's version, before the body paints. A language picked in
// a menu (any <a hreflang>) is remembered and wins over the browser; a /es/ or /eu/ URL is a choice
// already. A classic blocking file, not a module: a module runs after first paint (English flashes),
// and the CSP forbids inline scripts. Must stay after the <link rel=alternate> tags in <head>.
(() => {
  addEventListener("click", (e) => {
    const a = e.target instanceof Element && e.target.closest("a[hreflang]");
    if (a) try { localStorage.setItem("lang", a.hreflang); } catch {}
  });
  if (document.documentElement.lang !== "en") return;
  let saved = null;
  try { saved = localStorage.getItem("lang"); } catch {}
  // Only languages this page exists in (its hreflang set; noindex pages have none and stay).
  const href = {};
  for (const l of document.querySelectorAll("link[rel=alternate][hreflang]")) href[l.hreflang] = new URL(l.href).pathname; // the path: they are absolute confire.ai URLs, even in dev
  const want = [saved, ...navigator.languages].map((l) => l && l.split("-")[0].toLowerCase()).find((l) => l && href[l]);
  if (want && want !== "en") location.replace(href[want] + location.search + location.hash);
})();
