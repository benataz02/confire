# User settings dialog and regional formats — design (2026-12-04)

## Intent

One place for a person's own settings, opened from the user menu: UI5's `UserSettingsDialog`, in the
staff app and the portal alike. Language and **region** together decide how every date, number and
amount in the UI reads. Today that is the UI language plus whatever region the browser happens to
carry (`formatLocale()`), so a Spanish-speaking user on an en-US browser, or an English-speaking one
in Spain, cannot get the figures they expect. The settings follow the person, not the browser. The
formatting code, now copied inline in ~40 places, ends up in one module.

## Goals

- A Settings dialog in the user menu of both apps: Appearance (theme, density), Language & Region
  (language, region, 12h/24h), Notifications (the existing switches), and, staff only, Sales (the
  user's B1 sales employee).
- Every date, time, number and amount the staff app, the portal and `@confire/ui` draw follows the
  chosen language + region + time format, UI5's own date pickers included.
- The choice is stored on the user and follows them across browsers and between the two apps.
- `packages/ui/src/format/` is the only place that formats; a test keeps it so.

## Non-goals

- Independent date / number patterns (SAP-style "dd.MM.yyyy" + "1 234,56" pickers): option B below.
- A time-zone setting: times stay in the browser's zone.
- "Reset personalization", search in the dialog. (An **Account** item came later, same day: name and
  surname as `user.givenName` / `familyName` beside the full `name`, as the OIDC `given_name` /
  `family_name` claims, which a Google/Microsoft sign-up fills; email through Better Auth's
  `changeEmail`, approved from the current inbox, then confirmed from the new one. Sign-up asks for
  name and surname too; the user menu's Settings opens on Account.)
- Server-side formatting: mail (the client company's SAP language), the billing PDF, TicketBAI.
- The admin panel (operators; en-GB / Europe/Madrid on purpose for legal invoices).
- Moving other per-user switches (the assistant's auto mode stays in the chat; nav collapse stays
  per browser).

## Anti-goals (a failure even if it works)

- A UI5 date picker that shows a different date format than the text beside it.
- A figure drawn in the browser's region while the user's settings say another.
- A settings write that stores arbitrary JSON on the user row.
- Formatting scattered again: a new inline `toLocaleDateString` passing review.

## Approaches

**Format model** (decided: A).

- **A. Region picker (chosen).** Language + Region + 12h/24h; the browser's `Intl` derives
  separators, date order and so on from the tag `<language>-<REGION>`. Verified: `en-ES` →
  `1.234.567,89` and `31/12/2026`; `en-FR` → `1 234 567,89`; `eu-ES` → `2026/12/31`. Smallest:
  no formatter of our own. Cannot express mixes no region uses (ISO dates with comma decimals).
- B. SAP-style explicit choices (date pattern, number notation, time). Exact control and could
  default from B1's company settings (`CompanyService_GetAdminInfo`), but needs our own
  separator swap and date pattern formatter. Not chosen.
- UI5's own formatters (`@ui5/webcomponents-localization` `DateFormat` / `NumberFormat`) were
  considered for either: they are not on UI5 Web Components React's public-utils list, and they
  read UI5's shipped CLDR files only (no `en_ES`, no `eu`), so English-in-Spain would draw US
  formats. Not used; `Intl` stays the formatter, UI5 only formats inside its own pickers.

**Storage** (my proposal, not objected to).

- **Better Auth user field (chosen).** One `preferences` JSON field on `user`
  (`additionalFields`, `input: true`, a zod `validator.input`), written with
  `authClient.updateUser`. Better Auth has no preferences feature of its own; its i18n plugin only
  translates its own error messages. Follows the user across browsers and across the staff and
  portal origins, which have separate `localStorage`.
- `localStorage` only (today). Per browser, no migration; a change in the staff app would not
  reach the portal. Not chosen.
- `ui_user_state` (per tenant + user, where the sales person lives). Wrong scope: language is
  needed before a tenant (sign-in), and a portal user has seats in several tenants. Not chosen.

## Design

### 1. Preferences (`@confire/db/preferences`)

A new pure module `packages/db/src/preferences.ts`, exported as `@confire/db/preferences`:

```ts
export const LANGUAGE_IDS = ["en", "es", "eu"] as const;
export const REGION_IDS = ["ES", "PT", "FR", "DE", "IT", "GB", "IE", "US", "MX", "AR", "CO", "CL"] as const;
export const THEME_IDS = [/* the ten ids of appearance.ts THEMES */] as const;
export const PreferencesZ = z.object({
  language: z.enum(LANGUAGE_IDS).optional(),
  region: z.enum(REGION_IDS).optional(),
  hourCycle: z.enum(["h12", "h23"]).optional(),
  theme: z.enum(THEME_IDS).optional(),
}).strict();
export type Preferences = z.infer<typeof PreferencesZ>;
```

`@confire/ui`'s `LANGUAGES` (i18n.ts) and `THEMES` (appearance.ts) keep their labels but take
their ids from here, so a language or theme can't be offered without being accepted. Region labels
come from `Intl.DisplayNames(language, { type: "region" })`: no translation keys. (Region list:
my call — Spain and its neighbours, the UK/Ireland/US, and the larger Latin American B1 markets.)

Density is **not** in it: UI5 calls it "optimize for touch input", a property of the device.

### 2. Server

- `apps/server/src/platform/auth.ts`: `user.additionalFields.preferences = { type: "json",
  required: false, input: true, validator: { input: PreferencesZ } }`. Then `bun run
  auth:generate` (schema/auth.ts) and `bun run db:generate` (committed migration; a nullable
  jsonb column, no backfill).
- Saved whole: the dialog always sends the full object (CLAUDE.md: big configs are one document).
- Staff `me` already returns `context.user`, so `preferences` rides along. Portal `me`
  (`portal/orpc/router.ts`) picks user fields by hand: add `preferences`.
- Test (`apps/server/src/platform/preferences.test.ts`): `updateUser` with a valid object stores
  it; with an unknown key, a bad region or a non-object it is refused and nothing changes; another
  user's row is never touched. **Builder verifies first** that Better Auth 1.7.15's `updateUser`
  runs `validator.input` on a `json` field. If it does not, fall back to `input: false` plus a
  `me.setPreferences` oRPC procedure (`sessionProcedure`, `PreferencesZ` input) that writes the
  column, in both routers, and the client calls that instead.
- Writes under impersonation are allowed, like any other action an operator takes as the user.
- Both apps' `auth-client.ts` need the field in their types (`inferAdditionalFields`, or the
  server auth type) so `updateUser({ preferences })` type-checks.

### 3. Browser cache and boot

- `localStorage` keeps being read synchronously at startup: existing `theme`, `density`,
  `language`; new `region`, `hourCycle`. The first frame draws from it, as today.
- **Sync** (`usePreferencesSync(user.preferences)` in `@confire/ui/shell/`, called by both
  shells): when the server's `preferences` is non-null and any of its keys differs from the
  cache, write the cache and `location.reload()` once. A null server value changes nothing (local
  choices stand until the first Save). Loop guard: reload only if the cache now equals the server
  value. This is how a change made in the staff app reaches the portal's origin. It runs **once
  per page load**, on the first `me`: `me` is cached `staleTime: Infinity`, so after a Save that
  does not reload (theme only) a later comparison would see the old server value and reload for
  nothing.
- The sign-in pages' language menu (`packages/ui/src/auth/AuthLayout.tsx`) stays cache-only.
  After sign-in, a saved server choice wins.
- **Week start**: `packages/ui/src/regional-boot.ts`, the first import of each `main.tsx` (staff,
  portal). With a cached region it appends `<script data-ui5-config type="application/json">`
  with `formatSettings.firstDayOfWeek` from `new Intl.Locale(tag).getWeekInfo?.()` (fallback the
  `weekInfo` getter; Intl's 1–7 Monday-first → UI5's 0–6 Sunday-first is `firstDay % 7`). No
  week info, no tag: the language default stays. It must not import UI5, and it must run before
  any UI5 module reads its configuration (`i18n.ts` does at import); check the calendar after.

### 4. `formatLocale()` (`packages/ui/src/format/format.ts`)

- Region and hour cycle are read from the cache once at module load (a change reloads the page).
  The language is still read live from UI5 (the sign-in page switches it without a reload).
- `formatLocale()` = with a region, `<uiLanguage>-<REGION>`; without, today's logic (browser
  region when its language agrees). With an hour cycle, `-u-hc-h12|h23` appended
  (`es-ES-u-hc-h12` → "3:05 p. m.", verified). Every call site that already passes
  `formatLocale()` follows with no edit.

### 5. One formatting module

`format.ts` (plus `money.ts`) becomes the only place that formats, each function cached like
`numberFormat()` (add a `dateFormat()` cache beside it):

- `formatDate(v, preset = "short")`. Presets: `short` (31/12/2026), `dayMonth` (31 dic),
  `dayMonthYear`, `long` (greeting: weekday + day + long month), `month` (short month, UTC, for the
  usage charts).
- `formatDateTime(v, preset = "short")`: `short` (date short + time short), `medium` (date medium
  + time short), `dayMonth` (31 dic, 15:05), `seconds` (date short + time medium).
- `formatTime(v)`: hours and minutes.
- `formatNumber(n, opts?: Intl.NumberFormatOptions)`: the cached `numberFormat(formatLocale(), …)`.
- `money(n, currency?, { compact? })`: takes over the reports' compact money
  (`features/reports/widgets.ts` `formatValue`, which keeps only the percent/compact branches over
  `formatNumber`) and `BillingSettings`' `eur` (`money(cents / 100, "EUR")`). Keeps its
  unknown-currency fallback.
- `v` accepts `Date | string | number`, as the call sites have.
- **Euskara** (decided 2026-12-04): Intl's `eu` forms throughout (numbers as Spanish, the percent
  sign first, `% 31,4`, Euskaltzaindia EBO rule 203), except the short date, zero-padded year first:
  `2026/02/03` (rule 37; Intl writes `2026/2/3`). The pickers' pattern is `yyyy/MM/dd`.
  Chromium has no Basque in Intl (it falls back to the browser's language), so a Basque page loads
  FormatJS's NumberFormat, DateTimeFormat and RelativeTimeFormat polyfills with eu/es/en data before
  the first render, only where the browser lacks them (`format/intl-basque.ts`).
- `formatValue` (the Uc type table) and `ago()` use the same.

Every `toLocaleDateString`, `toLocaleTimeString`, `toLocaleString(` and inline `new Intl.
NumberFormat / DateTimeFormat / RelativeTimeFormat` in `apps/app/src`, `apps/portal/src` and
`packages/ui/src` moves onto these (the list from `grep -rn "toLocale\|Intl\." …`: home,
settings, onboarding, PairingCode, assistant cards and ChatView, ConfigProcessPage, runView,
Board, VersionsPage, reports, BillingSettings, EmailSettings, AddonPage, crm/shared, the portal's
index, project and configuration pages, AiUsage, UsageReport, ProjectOverview, ProjectTimeline,
greeting). `assistant/stamp.ts` keeps its `locale` parameter for its test but builds through
`dateFormat()`. The builder may fold option sets that differ only invisibly (e.g. a
`toLocaleString()` default with seconds → `formatDateTime(v, "seconds")` or `"short"`).
`localeCompare` / `Intl.DisplayNames` are not formatting and stay.

**Guard**: `scripts/architecture.test.ts` fails on `toLocale(Date|Time)?String(` or `new
Intl.(NumberFormat|DateTimeFormat|RelativeTimeFormat)` in those three trees outside
`packages/ui/src/format/` and test files.

### 6. UI5 pickers

- `datePattern()` / `timePattern()` in `format.ts`: the `short` preset's `formatToParts` on a
  single-digit date (3 Feb 2026, 09:05) turned into a UI5 pattern (`03/02/2026` → `dd/MM/yyyy`,
  `2/3/2026` → `M/d/yyyy`, `09:05` → `HH:mm`, `9:05 AM` → `h:mm a`); literal text quoted.
  Unit-tested for `en-US`, `en-ES`, `de-DE`, `eu-ES`, `es-ES-u-hc-h12`.
- `displayFormat={datePattern()}` on `FormField`'s `DatePicker` and `FilterHeader`'s
  `DateRangePicker`; `displayFormat={`${datePattern()} ${timePattern()}`}` on the three CRM
  `DateTimePicker`s (replacing `"medium"`). `valueFormat`s are unchanged, so B1 and the API still
  get ISO.

### 7. The dialog (`packages/ui/src/shell/UserSettings.tsx`)

```
┌ Settings ───────────────────────────────────────────────┐
│ Appearance        │ Themes                              │
│ Language & Region │  Horizon: Auto · Morning · Evening · HC… │
│ Notifications     │  Quartz:  Light · Dark · HC…        │
│ Sales (staff)     │  [x] Compact                        │
│                   │                     [Save] [Cancel] │
└─────────────────────────────────────────────────────────┘
Language & Region:  Language [English ▾]  Region [Automatic ▾]
                    Time (•) 24h ( ) 12h  Example 31/12/2026 · 1.234,56 · 15:05
```

- Props: `open`, `onClose`, `item?` (which item opens selected), `preferences` (the server's),
  `notifications` (the app's `NotificationsApi` + `getText` + intro, for `NotificationSettings`),
  `children` (extra `UserSettingsItem`s: the staff app passes Sales, so the shared dialog knows
  nothing of B1 or the CFL).
- `saveMode`. **Appearance**: `UserSettingsAppearanceView`, groups Horizon (with Auto) and Quartz
  from `THEMES`; density a `Switch` in `additionalContent`. Both preview live; Cancel / close
  puts the cached values back. **Language & Region**: a `UserSettingsView` with two `Select`s
  (Region's first option "Automatic"; Language shows the effective language, so a first Save pins
  it — my call, as the menu's check mark did), a 24h/12h choice (none chosen = the region's own),
  and an example line drawn with the pending tag. The dialog previews theme and density through
  `appearance.ts` helpers (theme applied, body density class toggled), not a second
  `useAppearance` state. **Notifications**: `NotificationSettings` as is — its switches save on change, as
  on today's page, independent of Save. **Sales** (staff, from `AppShell`): the current sales
  employee, Change (the lazy `CflDialog`, as today) and Clear; saves on pick, as today.
- **Save**: `updateUser({ preferences })` with the full object; on success write the cache and
  density; if language, region or hour cycle changed, `location.reload()`, else close. On failure
  the dialog stays open with the error (a toast, `@confire/ui/feedback/toast.ts`) and nothing is
  cached.
- Texts: new `UI_SETTINGS_*` keys in the `@confire/ui` bundle (en, es, eu). The theme names move
  there from the staff app's `SHELL_THEME_*` (deleted with `THEME_KEY` in `AppShell`), so the
  portal shows them translated too. Keys left unused by the menus' removal
  (`NAV_THEMES`, `USER_MENU_DENSITY`, `NAV_COMPACT`, `NAV_COZY`, `USER_MENU_LANGUAGE`,
  `USER_MENU_SALES_PERSON*`, `PORTAL_USER_MENU_*`, …) are deleted in every locale (grep; knip does
  not see `.properties`).

### 8. Shells and pages

- **Staff `AppShell`**: the user menu keeps the accounts, a **Settings** item (`action-settings`),
  switch place and sign out; theme, density, language, notifications and sales-person items go.
  The bell's `onSettings` opens the dialog on Notifications. `openNotificationSettings` and the
  sales-person state move into the Sales item.
- **Staff Settings page**: the Notifications tab goes; the page is admin-only (non-admins are
  redirected to `/$slug`), and its side-nav item and search entry show only to admins.
- **Portal `PortalShell`**: same menu change; the `/notifications` route and its nav entry go;
  the bell opens the dialog on Notifications.
- Specs that point at Settings → Notifications (notifications spec §10) get a one-line note
  pointing here.

## Verification

- `bunx tsc -p` for `packages/db`, `packages/ui`, `apps/server`, `apps/app`, `apps/portal`;
  `bun --cwd apps/app build` and `bun --cwd apps/portal build` (route trees).
- `bun test` from the root: the preferences test, `format`/`money` tests (formatLocale with
  region and hour cycle, the presets, `datePattern`), the architecture guard.
- `bun run dead` clean.
- In a browser (headless probe): English + Spain shows `1.234,56` and `31/12/2026` in a list, the
  object page's date picker and the filter bar agree, the calendar starts on Monday; English + US
  shows `12/31/2026` and starts on Sunday; a Save in the staff app is picked up by the portal after
  one reload.

## Left to the builder

- Preset names and folding near-identical option sets (§5).
- UI5 selection details (`selected` on appearance items / settings items) — check the component
  API with the UI5 MCP.
- Whether Better Auth's `updateUser` validates the `json` field (§2), and the fallback if not.
- The order of the region list in the select (alphabetical by display name is fine).
