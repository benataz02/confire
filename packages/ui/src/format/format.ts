import getLocale from "@ui5/webcomponents-base/dist/locale/getLocale.js";
import { decodeBool } from "@confire/b1";
import type { FieldType, Option } from "../types.ts";

// Read once: a change of either reloads the page (the Settings dialog, usePreferencesSync). The
// language stays live: the sign-in pages switch it without a reload.
const stored = (k: string) => (typeof localStorage === "undefined" ? null : localStorage.getItem(k)) ?? undefined;
const REGION = stored("region");
const HOUR_CYCLE = stored("hourCycle");

/** The BCP 47 tag dates and numbers are drawn in: the UI language with the user's region (Settings),
 *  else the browser's region when its language agrees (English on an en-GB browser reads 24/10/2026),
 *  else the bare language; the user's 12h/24h choice rides as a `-u-hc-` extension. */
export function localeTag(ui: string, browser: string | undefined, region?: string, hourCycle?: string): string {
  const lang = ui.split("-")[0]!;
  const base = region ? `${lang}-${region}` : browser && browser.split("-")[0] === lang ? browser : ui;
  return hourCycle ? `${base}-u-hc-${hourCycle}` : base;
}

/** The locale every number and date is drawn in: the UI language — UI5's, so the user's choice or
 *  `?sap-ui-language`, else the browser's — with the region and time format from Settings
 *  (localeTag). Never the browser locale alone (`undefined`): that drew "1,234.50" beside Spanish
 *  texts and ignored a language switch. Display only — B1 and the API always get ISO dates and
 *  plain numbers. */
export function formatLocale(): string {
  const browser = typeof navigator === "undefined" ? undefined : navigator.languages?.[0] ?? navigator.language;
  return localeTag(getLocale().toString(), browser, REGION, HOUR_CYCLE);
}

const formats = new Map<string, Intl.NumberFormat>();
/** One Intl.NumberFormat per locale and options: building one costs far more than using it, and a
 *  board or grid formats hundreds of figures per render. Throws, uncached, as Intl does on a bad code.
 *  Bounded by the locales × currencies × option sets the app uses (a handful). */
export function numberFormat(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat(locale, opts)));
  return f;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();
/** numberFormat's twin for dates: one Intl.DateTimeFormat per locale and options. */
export function dateFormat(locale: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = dateFormats.get(key);
  if (!f) dateFormats.set(key, (f = new Intl.DateTimeFormat(locale, opts)));
  return f;
}

const NUMBER_PRESETS = {
  plain: {},
  // KPIs and chart axes: "2.8M", one decimal.
  compact: { notation: "compact", maximumFractionDigits: 1 },
  // A share (0.314) as "31.4%".
  percent: { style: "percent", maximumFractionDigits: 1 },
} as const satisfies Record<string, Intl.NumberFormatOptions>;
export type NumberPreset = keyof typeof NUMBER_PRESETS;

/** A quantity, count or share in the user's locale. */
export const formatNumber = (n: number, preset: NumberPreset = "plain"): string => numberFormat(formatLocale(), NUMBER_PRESETS[preset]).format(n);

const DATE_PRESETS = {
  short: {},
  dayMonth: { day: "numeric", month: "short" },
  dayMonthYear: { day: "numeric", month: "short", year: "numeric" },
  long: { weekday: "long", day: "numeric", month: "long" },
  // The usage charts' month buckets are UTC midnights: read in UTC, or west of Greenwich shows the month before.
  month: { month: "short", timeZone: "UTC" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
const DATE_TIME_PRESETS = {
  short: { dateStyle: "short", timeStyle: "short" },
  medium: { dateStyle: "medium", timeStyle: "short" },
  dayMonth: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  seconds: { dateStyle: "short", timeStyle: "medium" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
export type DatePreset = keyof typeof DATE_PRESETS;
export type DateTimePreset = keyof typeof DATE_TIME_PRESETS;

type DateLike = Date | string | number | null | undefined;
/** A timestamp as a Date; null for nothing or garbage. A B1 day-only value goes through
 *  parseIsoDate first: `new Date` reads its "T00:00:00Z" as UTC, the day before west of Greenwich. */
function toDate(v: DateLike): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
// Euskara writes every date in figures, year first and zero-padded (Euskaltzaindia, rule 37: 1983/03/07).
// The browser's Basque month-name forms hedge the suffix ("abe. 31(a)") and bracket the time
// ("26/12/31 (15:05)"), so a date-time is the date and the time joined as in Spanish ("2026/12/31, 15:05").
// Numbers need nothing: Intl's eu already reads as Spanish, with the Academy's "% 31,4" (rule 203).
const EU_DAY = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
const EU_DATE_PRESETS: Record<DatePreset, Intl.DateTimeFormatOptions> = {
  short: EU_DAY,
  dayMonth: { month: "2-digit", day: "2-digit" },
  dayMonthYear: EU_DAY,
  long: { ...EU_DAY, weekday: "long" },
  month: DATE_PRESETS.month, // "abe.": a chart's month bucket, no suffix to hedge
};
const EU_DATE_TIME_PRESETS: Record<DateTimePreset, [Intl.DateTimeFormatOptions, Intl.DateTimeFormatOptions]> = {
  short: [EU_DAY, { timeStyle: "short" }],
  medium: [EU_DAY, { timeStyle: "short" }],
  dayMonth: [EU_DATE_PRESETS.dayMonth, { timeStyle: "short" }],
  seconds: [EU_DAY, { timeStyle: "medium" }],
};
const isEu = (locale: string) => locale.split("-")[0] === "eu";

/** A day in `locale` ("" for none); formatDate is this in the user's locale. */
export function dateIn(locale: string, v: DateLike, preset: DatePreset = "short"): string {
  const d = toDate(v);
  return d ? dateFormat(locale, (isEu(locale) ? EU_DATE_PRESETS : DATE_PRESETS)[preset]).format(d) : "";
}
/** A moment, day and time, in `locale` ("" for none); formatDateTime is this in the user's locale. */
export function dateTimeIn(locale: string, v: DateLike, preset: DateTimePreset = "short"): string {
  const d = toDate(v);
  if (!d) return "";
  if (!isEu(locale)) return dateFormat(locale, DATE_TIME_PRESETS[preset]).format(d);
  const [day, time] = EU_DATE_TIME_PRESETS[preset];
  return `${dateFormat(locale, day).format(d)}, ${dateFormat(locale, time).format(d)}`;
}

/** A day in the user's locale ("" for none). */
export const formatDate = (v: DateLike, preset: DatePreset = "short"): string => dateIn(formatLocale(), v, preset);
/** A moment, day and time, in the user's locale ("" for none). */
export const formatDateTime = (v: DateLike, preset: DateTimePreset = "short"): string => dateTimeIn(formatLocale(), v, preset);
/** Hours and minutes in the user's locale and time format ("" for none). */
export const formatTime = (v: DateLike): string => {
  const d = toDate(v);
  return d ? dateFormat(formatLocale(), { timeStyle: "short" }).format(d) : "";
};

/** "31/12/2026 · 1.234,56 · 15:05": how a tag draws, for the Settings dialog's example line. */
export const sampleLine = (tag: string): string => {
  const d = new Date(2026, 11, 31, 15, 5);
  return [dateIn(tag, d), numberFormat(tag, { minimumFractionDigits: 2 }).format(1234.56),
    dateFormat(tag, { timeStyle: "short" }).format(d)].join(" · ");
};

// 3 Feb 2026, 09:05: single digits everywhere, so a padded field shows as padded.
const SAMPLE = new Date(2026, 1, 3, 9, 5);

/** A UI5 pattern ("dd/MM/yyyy", "h:mm a") for what `f` draws, so UI5's pickers show what the text
 *  beside them does. Literal text with letters is quoted; any space (Intl uses U+202F) is a space. */
function ui5Pattern(f: Intl.DateTimeFormat): string {
  const h12 = /^h1[12]$/.test(f.resolvedOptions().hourCycle ?? "");
  return f.formatToParts(SAMPLE).map(({ type, value }) => {
    const two = value.length > 1;
    switch (type) {
      case "day": return two ? "dd" : "d";
      case "month": return two ? "MM" : "M";
      case "year": return value.length === 2 ? "yy" : "yyyy";
      case "hour": return (h12 ? "h" : "H").repeat(two ? 2 : 1);
      case "minute": return "mm";
      case "dayPeriod": return "a";
      default: {
        const lit = value.replace(/\s/g, " ");
        return /\p{L}/u.test(lit) ? `'${lit.replace(/'/g, "''")}'` : lit;
      }
    }
  }).join("");
}

/** The UI5 `displayFormat` of a date picker in this locale. */
export const datePattern = (locale = formatLocale()): string => ui5Pattern(dateFormat(locale, isEu(locale) ? EU_DAY : {}));
/** The UI5 pattern of a time (hours and minutes) in this locale. */
export const timePattern = (locale = formatLocale()): string => ui5Pattern(dateFormat(locale, { timeStyle: "short" }));

// Beas `Uc`, the column type table: how a value of each type reads in a cell, a facet, a display
// field and the .xlsx export.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

/** The local calendar day of an ISO date. Read off the string rather than through
 *  `new Date(v)`: that parses B1's "…T00:00:00Z" as UTC midnight, which is the *previous* day
 *  anywhere west of Greenwich. */
export function parseIsoDate(v: unknown): Date | null {
  const iso = ISO_DATE.exec(String(v ?? ""));
  if (iso) return new Date(+iso[1]!, +iso[2]! - 1, +iso[3]!);
  const d = new Date(v as string | number | Date);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A Date as the yyyy-MM-dd B1 and the date pickers speak, in local time. */
export const toIsoDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const isNumericType = (t: FieldType | undefined) => t === "number";
/** Numbers and dates end-align in a grid (Uc's `align: 'end'`). */
export const endAligned = (t: FieldType | undefined) => t === "number" || t === "date" || t === "time";

export function optionLabel(v: unknown, options: Option[] | undefined): string | undefined {
  return options?.find((o) => o.value === v || String(o.value) === String(v))?.label;
}

/** One value as text: option label, then by type — ✓/– for booleans, the local date for dates
 *  (the time half of a B1 date is always midnight and never meaningful), grouped digits for
 *  numbers — except an `integer` one: in B1 that is a key, a document number or a code, and
 *  DocNum "1,234" reads as a quantity. */
export function formatValue(v: unknown, type?: FieldType, options?: Option[], integer?: boolean): string {
  if (v === null || v === undefined || v === "") return "";
  const label = optionLabel(v, options);
  if (label !== undefined) return label;
  switch (type) {
    case "boolean":
      return decodeBool(v) ? "✓" : "–";
    case "date": {
      const d = parseIsoDate(v);
      return d ? formatDate(d) : String(v);
    }
    case "number":
      return typeof v === "number" && !integer ? numberFormat(formatLocale(), { maximumFractionDigits: 6 }).format(v) : String(v);
    default:
      return typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

/** A person's avatar initials: the first letter of their first two words ("Ana María López" → "AM"). */
export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/** What a greeting calls someone: the name's first word, else the email's local part. */
export const firstName = (user?: { name?: string | null; email?: string | null } | null) =>
  (user?.name || user?.email || "").split(/[ @]/)[0]!;

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60],
];
const relFormats = new Map<string, Intl.RelativeTimeFormat>();
/** "5 minutes ago", in the page's UI5 language. */
export function ago(d: Date): string {
  const s = (new Date(d).getTime() - Date.now()) / 1000;
  const locale = formatLocale();
  let f = relFormats.get(locale);
  if (!f) relFormats.set(locale, (f = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })));
  const unit = UNITS.find(([, n]) => Math.abs(s) >= n);
  return unit ? f.format(Math.round(s / unit[1]), unit[0]) : f.format(0, "minute");
}

/** A field's `onChange` that keeps it upper case as typed (a business partner's name). */
export const upper = (key: string) => (v: unknown) => (typeof v === "string" ? { [key]: v.toUpperCase() } : undefined);
