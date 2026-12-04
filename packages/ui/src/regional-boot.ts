// The week start of UI5's calendars follows the user's region (Settings), not only the language.
// UI5 reads its configuration once, at the first config access, so this must run before any UI5
// module does: it is the first import of each app's main.tsx, and it imports no UI5 itself.

type WeekLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };

/** UI5's first day of the week (0 = Sunday) for a tag; Intl's is 1–7, Monday first. Undefined where
 *  the browser has no week info. */
export function firstDayOfWeek(tag: string): number | undefined {
  const l = new Intl.Locale(tag) as WeekLocale;
  const w = l.getWeekInfo?.() ?? l.weekInfo;
  return w ? w.firstDay % 7 : undefined;
}

if (typeof document !== "undefined") {
  const region = localStorage.getItem("region");
  // No region chosen: UI5 keeps the language's own week start.
  const day = region ? firstDayOfWeek(`${(localStorage.getItem("language") ?? navigator.language).split("-")[0]}-${region}`) : undefined;
  if (day !== undefined) {
    const s = document.createElement("script");
    s.type = "application/json";
    s.setAttribute("data-ui5-config", "");
    s.textContent = JSON.stringify({ formatSettings: { firstDayOfWeek: day } });
    document.head.append(s);
  }
}
