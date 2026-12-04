# User settings dialog and regional formats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Settings dialog in both apps' user menu (theme, density, language, region, time format, notifications, staff sales person), stored on the user, with every UI date/number/amount following language + region.

**Architecture:** A zod `PreferencesZ` in `@confire/db/preferences` validates one Better Auth `user.preferences` json field. The browser caches it in `localStorage` for the first frame. `formatLocale()` turns language + region + hour cycle into one BCP 47 tag that `Intl` formats with, and `format.ts` becomes the only formatting module. The dialog lives in `@confire/ui/shell/`; each shell mounts it.

**Tech Stack:** Bun, TypeScript, React 19, UI5 Web Components React 2.29 (fiori `UserSettings*`), Better Auth 1.7.15, drizzle, zod, `Intl`.

**Spec:** `docs/superpowers/specs/2026-12-04-user-settings-design.md`

## Global Constraints

- Work on a branch `user-settings`, never on `main`. Each task commits only the files it lists (`git add <paths>`, never `-A`): the working tree may hold the user's own uncommitted work.
- Every commit message ends with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01HQSGwxqGqNSoSAE1nbzMRj`
- Imports use explicit `.ts`/`.tsx`; `import type` for types (`verbatimModuleSyntax`).
- Type-checking is the gate: `bunx tsc -p <project>/tsconfig.json --noEmit` for every project a task touches (`packages/db`, `packages/ui`, `apps/server`, `apps/app`, `apps/portal`).
- `bun test` runs from the repo root. `bun run db:test` after the schema change (Task 2).
- A schema change ships as a committed migration (`bun run db:generate`).
- Never pass a Proxy (the oRPC client, `authClient` or its methods) as a React prop: wrap it in a plain arrow function (`notifications/api.ts` pattern).
- Texts go through UI5 i18n `.properties`, in `en`, `es` and `eu`.
- Comments explain why; shortcuts with a known limit get `// ponytail: <limit>, <when to upgrade>`.
- Values pinned by the spec: `LANGUAGE_IDS = ["en","es","eu"]`; `REGION_IDS = ["ES","PT","FR","DE","IT","GB","IE","US","MX","AR","CO","CL"]`; `HOUR_CYCLES = ["h12","h23"]`; `THEME_IDS` = the ten ids of `appearance.ts` `THEMES`; `localStorage` keys `theme`, `density`, `language`, `region`, `hourCycle`.

## Review Focus

1. A server `preferences` value this client cannot parse (a region removed later, a hand-edited row): treated as "none saved", never a crash or a reload loop. Test: Task 5 `parsePreferences`.
2. A cache that cannot take the server value (storage full or blocked): no reload, so no loop. Test: Task 5 `shouldReload`.
3. Missing or garbage dates (`null`, `""`, `"not a date"`) drawn by the new formatters: `""`, never "Invalid Date". Test: Task 4.
4. A B1 date-only value (`"2026-12-31T00:00:00Z"`) must still show the 31st west of Greenwich: callers keep `parseIsoDate` before `formatDate`. Test: Task 4.
5. A date typed into a picker in the region's pattern still reaches B1 as ISO `yyyy-MM-dd`. Checked in the browser, Task 8.

---

### Task 1: Preferences schema

**Files:**
- Create: `packages/db/src/preferences.ts`, `packages/db/src/preferences.test.ts`
- Modify: `packages/db/package.json` (`exports["./preferences"] = "./src/preferences.ts"`), `packages/ui/src/appearance.ts` (THEMES ids), `packages/ui/src/i18n.ts` (LANGUAGES ids)

**Interfaces:**
- Produces: `LANGUAGE_IDS`, `REGION_IDS`, `THEME_IDS`, `HOUR_CYCLES` (readonly tuples), `PreferencesZ` (strict object, every key optional), `type Preferences`, from `@confire/db/preferences`.

- [ ] **Step 1: Write the failing test** `packages/db/src/preferences.test.ts`

```ts
test("a full set and an empty one are both valid", () => {
  expect(PreferencesZ.parse({ language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" }))
    .toEqual({ language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" });
  expect(PreferencesZ.parse({})).toEqual({});
});
test("anything else is refused", () => {
  for (const bad of [{ region: "XX" }, { language: "fr" }, { hourCycle: "h24" }, { theme: "sap_belize" }, { density: "compact" }, "es", null])
    expect(PreferencesZ.safeParse(bad).success).toBe(false);
});
```

- [ ] **Step 2: Run** `bun test packages/db/src/preferences.test.ts` — expected FAIL (module not found).
- [ ] **Step 3: Implement** `preferences.ts` per the spec §1 code block (the pinned id lists above; `.strict()`).
- [ ] **Step 4: Tie the UI lists to it.** `THEMES` in `appearance.ts` and `LANGUAGES` in `i18n.ts` keep their labels and add `satisfies readonly { id: (typeof THEME_IDS)[number] }[]` (the language one likewise). In `packages/ui/src/i18n.test.ts` add `"the menus offer exactly what the server accepts"`: `expect(LANGUAGES.map((l) => l.id)).toEqual([...LANGUAGE_IDS])` and `expect(THEMES.map((t) => t.id)).toEqual([...THEME_IDS])`.
- [ ] **Step 5: Run** `bun test packages/db/src/preferences.test.ts packages/ui/src/i18n.test.ts` — PASS; `bunx tsc -p packages/db/tsconfig.json --noEmit` and `-p packages/ui/...` — clean.
- [ ] **Step 6: Commit** `feat(settings): the user's preferences schema`.

### Task 2: The preferences field on the user

**Files:**
- Modify: `apps/server/src/platform/auth.ts` (user `additionalFields`), `packages/db/src/schema/auth.ts` (regenerated), `apps/server/src/portal/orpc/router.ts` (`me` returns `preferences`), `apps/app/src/auth-client.ts`, `apps/portal/src/auth-client.ts`
- Create: `packages/db/drizzle/0038_*.sql` (+ `meta/`), `apps/server/src/platform/preferences.test.ts`

**Interfaces:**
- Consumes: `PreferencesZ` (Task 1).
- Produces: `user.preferences` (jsonb, nullable) on the staff `me.user` and the portal `me.user`; `authClient.updateUser({ preferences })` in both apps, typed via `inferAdditionalFields({ user: { preferences: { type: "json", required: false } } })`.

- [ ] **Step 1: Write the failing test** `apps/server/src/platform/preferences.test.ts` (harness `makeUser`, `makeTenant`, `makePortalUser`, `makePortalSeat`, `tenantHeaders`, `call`; write through `auth.api.updateUser({ headers: new Headers({ cookie }), body: { preferences } })`):
  - `"a user saves their preferences and both me calls return them"`: save `{ language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" }`; `call(router.me, …)` → `user.preferences` equals it; a portal user saving `{ region: "MX" }` reads it from `call(portalRouter.me, …)`.
  - `"a bad value is refused and the saved one stays"`: after a valid save, each of `{ region: "XX" }`, `{ evil: 1 }`, `"es"` rejects (`expect(...).rejects.toThrow()`), and `me` still returns the valid value.
  - `"one user's save never touches another's row"`: two users; A saves; B's `preferences` stays `null`.
- [ ] **Step 2: Run** `bun test apps/server/src/platform/preferences.test.ts` — expected FAIL.
- [ ] **Step 3: Add the field** in `auth.ts` `user.additionalFields`: `preferences: { type: "json", required: false, input: true, validator: { input: PreferencesZ } }`, with a one-line why comment (the person's own settings, spec link). Run `bun run auth:generate`, then `bun run db:generate` (expect one `ALTER TABLE "user" ADD COLUMN "preferences" jsonb`), then `bun run db:test`.
- [ ] **Step 4: Portal `me`** returns `preferences: context.user.preferences ?? null` inside `user`. Add `inferAdditionalFields` to both `auth-client.ts` plugin lists.
- [ ] **Step 5: Run the test.** PASS → go on. If only "a bad value is refused" fails because Better Auth stored it anyway (its `updateUser` skips `validator.input` on json), switch to the spec §2 fallback: `input: false`; one procedure in a new feature folder, `apps/server/src/preferences/router.ts` (not `platform/`: the architecture test forbids platform importing `orpc/`), `setPreferences = sessionProcedure.input(PreferencesZ).handler(...)` updating `user.preferences` where `id = context.user.id`, mounted as `preferences: { set: setPreferences }` in both `orpc/router.ts` and `portal/orpc/router.ts` (the portal's builder for any signed-in user); the tests call `call(router.preferences.set, …)`; the apps' `save` (Tasks 6–7) calls `client.preferences.set(p)` instead of `updateUser`; record the switch in the spec §2.
- [ ] **Step 6:** `bunx tsc` for `packages/db`, `apps/server`, `apps/app`, `apps/portal` — clean. `bun test apps/server/src/platform/` — PASS.
- [ ] **Step 7: Commit** (the migration included) `feat(settings): preferences live on the user`.

### Task 3: Language + region + hour cycle → one locale; UI5 pickers and week start follow it

**Files:**
- Modify: `packages/ui/src/format/format.ts`, `packages/ui/src/object-page/FormField.tsx:109`, `packages/ui/src/list-report/FilterHeader.tsx:303`, `apps/app/src/routes/$slug/crm/desk.tsx:240`, `apps/app/src/features/crm/Prospecting.tsx:240`, `apps/app/src/features/crm/shared.tsx:135`, `apps/app/src/main.tsx`, `apps/portal/src/main.tsx`
- Create: `packages/ui/src/format/format.test.ts`, `packages/ui/src/regional-boot.ts`

**Interfaces:**
- Produces (from `format.ts`): `localeTag(ui: string, browser: string | undefined, region?: string, hourCycle?: string): string`; `formatLocale(): string` (now `localeTag(UI5 language, navigator.languages[0], cached region, cached hourCycle)`); `datePattern(locale = formatLocale()): string`; `timePattern(locale = formatLocale()): string`. From `regional-boot.ts`: `firstDayOfWeek(tag: string): number | undefined` (UI5's 0 = Sunday).

- [ ] **Step 1: Write the failing tests** `format.test.ts` (values measured in Bun's Intl on 3 Feb 2026 09:05):

```ts
test("the region decides the tag; without one the browser's region stays when its language agrees", () => {
  expect(localeTag("en", "en-GB")).toBe("en-GB");
  expect(localeTag("en", "es-ES")).toBe("en");
  expect(localeTag("en", "es-ES", "ES")).toBe("en-ES");
  expect(localeTag("es", "es-ES", undefined, "h12")).toBe("es-ES-u-hc-h12");
  expect(localeTag("eu", undefined, "ES", "h23")).toBe("eu-ES-u-hc-h23");
});
test("the UI5 pickers get the region's own date and time pattern", () => {
  expect(["en-US", "en-ES", "de-DE", "eu-ES", "es-ES"].map((l) => datePattern(l)))
    .toEqual(["M/d/yyyy", "dd/MM/yyyy", "d.M.yyyy", "yyyy/M/d", "d/M/yyyy"]);
  expect(["en-US", "en-ES", "es-ES", "es-ES-u-hc-h12"].map((l) => timePattern(l)))
    .toEqual(["h:mm a", "HH:mm", "H:mm", "h:mm a"]);
});
test("the calendar starts where the region's week does", () => {
  expect(firstDayOfWeek("en-US")).toBe(0);
  expect(firstDayOfWeek("es-ES")).toBe(1);
  expect(firstDayOfWeek("en-ES")).toBe(1);
});
```

- [ ] **Step 2: Run** `bun test packages/ui/src/format/format.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `localeTag`: `base = region ? \`${ui.split("-")[0]}-${region}\` : (today's rule)`; append `-u-hc-${hourCycle}` when set. Region and hour cycle are read from `localStorage` once at module load (guard `typeof localStorage`); the UI language stays live. `datePattern`/`timePattern`: `formatToParts(new Date(2026, 1, 3, 9, 5))` of the default date / `{ timeStyle: "short" }` format; map `day`→`d`/`dd`, `month`→`M`/`MM`, `year`→`yyyy` (`yy` if 2 long), `hour`→`h`/`hh` when `resolvedOptions().hourCycle` is `h11|h12`, else `H`/`HH`, `minute`→`mm`, `dayPeriod`→`a`; a literal containing letters goes in single quotes (`'` doubled). `firstDayOfWeek`: `const w = (l.getWeekInfo?.() ?? l.weekInfo)`; `w ? w.firstDay % 7 : undefined`.
- [ ] **Step 4: `regional-boot.ts`** side effect, only `typeof document !== "undefined"` and a cached `region`: append `<script data-ui5-config type="application/json">{"formatSettings":{"firstDayOfWeek":N}}</script>` to `<head>` (tag from cached `language` or `navigator.language` + region); no UI5 import. Make it the **first** import of `apps/app/src/main.tsx` and `apps/portal/src/main.tsx`, with a comment: UI5 reads its configuration once, at the first config access (`i18n.ts` does at import).
- [ ] **Step 5: Pickers.** `displayFormat={datePattern()}` on `FormField`'s `DatePicker` and `FilterHeader`'s `DateRangePicker`; `displayFormat={\`${datePattern()} ${timePattern()}\`}` replacing `"medium"` on the three CRM `DateTimePicker`s. `valueFormat`s unchanged.
- [ ] **Step 6: Run** the test — PASS; `bunx tsc` for `packages/ui`, `apps/app`, `apps/portal` — clean.
- [ ] **Step 7: Commit** `feat(format): region and time format decide the locale; pickers and week start follow`.

### Task 4: One formatting module

**Files:**
- Modify: `packages/ui/src/format/format.ts`, `packages/ui/src/format/money.ts`, `packages/ui/src/format/money.test.ts`, `packages/ui/src/format/format.test.ts`, `scripts/architecture.test.ts`, and every file the guard lists (spec §5: home, settings, onboarding, PairingCode, assistant `stamp.ts`/`ChatView`/cards, ConfigProcessPage, runView, Board, VersionsPage, reports `widgets.ts`/`ReportView`, BillingSettings, EmailSettings, AddonPage, crm/shared, portal index/project/configuration pages, AiUsage, UsageReport, ProjectOverview, ProjectTimeline, greeting)

**Interfaces:**
- Consumes: `formatLocale()` (Task 3).
- Produces (from `format.ts`): `dateFormat(locale: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat` (cached like `numberFormat`); `type DatePreset = "short" | "dayMonth" | "dayMonthYear" | "long" | "month"`; `type DateTimePreset = "short" | "medium" | "dayMonth" | "seconds"`; `formatDate(v: Date | string | number | null | undefined, preset?: DatePreset): string`; `formatDateTime(v, preset?: DateTimePreset): string`; `formatTime(v): string`; `formatNumber(n: number, opts?: Intl.NumberFormatOptions): string`; `sampleLine(tag: string): string` (date · number · time, for the dialog). From `money.ts`: `money(n: number, currency?: string, opts?: { compact?: boolean }): string`.

- [ ] **Step 1: Write the failing guard** in `scripts/architecture.test.ts`: `"formatting lives in packages/ui/src/format/"` — over `files` in `apps/app/src/`, `apps/portal/src/`, `packages/ui/src/`, not under `packages/ui/src/format/`, not `*.test.ts`, the source must not match `/\.toLocale(Date|Time)?String\(|new Intl\.(NumberFormat|DateTimeFormat|RelativeTimeFormat)\b/`; expect the offender list `toEqual([])`.
- [ ] **Step 2: Write the failing formatter tests** in `format.test.ts` / `money.test.ts`:
  - `formatDate(null)`, `formatDate("")`, `formatDate("not a date")` → `""`.
  - `formatDate(parseIsoDate("2026-12-31T00:00:00Z"))` contains `31` (B1 day-only value, local day kept).
  - `formatDate(new Date(2026, 11, 31), "dayMonth")` contains `31` and not `2026`; `"dayMonthYear"` contains `2026`.
  - `formatDateTime(new Date(2026, 11, 31, 15, 5))` contains `31` and `05`.
  - `money(1_234_567, "EUR", { compact: true })` matches `/1[.,]2\s?M/` and contains `€`; `money(1_234_567, "NOTACODE", { compact: true })` ends with ` NOTACODE`; the existing two-decimals tests still pass.
- [ ] **Step 3: Run** `bun test scripts/architecture.test.ts packages/ui/src/format/` — FAIL (guard lists ~35 offenders; formatters missing).
- [ ] **Step 4: Implement the formatters.** Presets: `short` `{}`; `dayMonth` `{ day: "numeric", month: "short" }`; `dayMonthYear` adds `year: "numeric"`; `long` `{ weekday: "long", day: "numeric", month: "long" }`; `month` `{ month: "short", timeZone: "UTC" }`; date-times: `short` `{ dateStyle: "short", timeStyle: "short" }`, `medium` `{ dateStyle: "medium", timeStyle: "short" }`, `dayMonth` `{ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }`, `seconds` `{ dateStyle: "short", timeStyle: "medium" }`; `formatTime` `{ timeStyle: "short" }`. Strings and numbers go through `new Date(v)` (timestamps); invalid → `""`. `money` compact: `{ notation: "compact", maximumFractionDigits: 1 }` in place of the two-decimal pin, same unknown-currency fallback. `formatValue` and `ago()` build through the caches.
- [ ] **Step 5: Move every offender onto them.** Rules: `toLocaleDateString(formatLocale())` → `formatDate(v)`; the `{ day, month: "short" }` copies → `"dayMonth"` (Board: `"dayMonthYear"` when not this year); hour+minute copies → `formatTime`; `toLocaleString(formatLocale())` and `dateStyle`/`timeStyle` copies → the nearest `formatDateTime` preset (folding invisible differences is allowed, spec §5); quantities → `formatNumber(n)`; compact/percent → `formatNumber(n, { notation: "compact", maximumFractionDigits: 1 })` / `{ style: "percent", maximumFractionDigits: 1 }`; reports' `formatValue` money branch → `money(v, currency, { compact: true })`; `BillingSettings` `eur(cents)` → `money(cents / 100, "EUR")`; `stamp.ts` keeps its `locale` parameter and builds through `dateFormat(locale, …)`. Callers holding B1 date-only values keep `parseIsoDate` first.
- [ ] **Step 6: Run** `bun test scripts/architecture.test.ts packages/ui/src/ apps/app/src/features/assistant/stamp.test.ts` — PASS; `bunx tsc` for `packages/ui`, `apps/app`, `apps/portal` — clean; `bun run dead` — exit 0.
- [ ] **Step 7: Commit** `refactor(format): one formatting module, guarded`.

### Task 5: The Settings dialog

**Files:**
- Create: `packages/ui/src/shell/UserSettings.tsx`, `packages/ui/src/shell/preferences.ts`, `packages/ui/src/shell/preferences.test.ts`
- Modify: `packages/ui/src/appearance.ts` (preview helpers), `packages/ui/src/i18n/parts/ui.{en,es,eu}.properties`

**Interfaces:**
- Consumes: `Preferences`, `PreferencesZ`, id lists (Task 1); `localeTag`, `sampleLine`, `formatLocale` (Tasks 3–4); `NotificationSettings`, `NotificationsApi` (`@confire/ui/notifications/Notifications.tsx`); `toast` (`@confire/ui/feedback/toast.ts`).
- Produces:
  - `preferences.ts`: `parsePreferences(v: unknown): Preferences | null` (`PreferencesZ.nullable().catch(null)`); `readCached(): Preferences`; `writeCached(p: Preferences): void` (sets each key, removes the absent ones); `differs(a: Preferences, b: Preferences): boolean`; `shouldReload(server: Preferences, cachedAfterWrite: Preferences): boolean` (= `!differs`); `usePreferencesSync(server: unknown): void` (once per page load, module flag: parse; null → nothing; if `differs(server, readCached())` → `writeCached`, then `location.reload()` only if `shouldReload(server, readCached())`).
  - `appearance.ts`: `previewTheme(id: string): void` (apply, no store); `applyDensity(d: Density): void` (body classes only).
  - `UserSettings.tsx`: `type UserSettingsItemKey = "appearance" | "region" | "notifications" | "sales"`; `UserSettings(props: { item: UserSettingsItemKey; onClose(): void; preferences: Preferences | null; save(p: Preferences): Promise<void>; notifications: Pick<NotificationsApi, "settings" | "setPreference">; getText: GetText; notificationsIntro: string; children?: ReactNode })` — mounted only while open.

- [ ] **Step 1: Write the failing tests** `preferences.test.ts`:
  - `parsePreferences({ region: "ZZ" })` → `null`; `parsePreferences(null)` → `null`; a valid object → itself.
  - `differs({ region: "ES" }, {})` → `true`; `differs({ theme: "sap_fiori_3" }, { theme: "sap_fiori_3" })` → `false`.
  - `shouldReload({ region: "ES" }, {})` → `false` (the write did not take: no loop); `shouldReload({ region: "ES" }, { region: "ES" })` → `true`.
- [ ] **Step 2: Run** `bun test packages/ui/src/shell/preferences.test.ts` — FAIL.
- [ ] **Step 3: Implement `preferences.ts` and the `appearance.ts` helpers.** Remove from `useAppearance` whatever only the old menus used (knip decides in Task 7).
- [ ] **Step 4: Implement `UserSettings.tsx`** (spec §7): `UserSettingsDialog open saveMode headerText={UI_SETTINGS_TITLE}`; item `selected` from `props.item`. Appearance: `UserSettingsAppearanceView` with groups Horizon (`sap_horizon_auto`, `sap_horizon`, `sap_horizon_dark`, `sap_horizon_hc_auto`, `sap_horizon_hcb`, `sap_horizon_hcw`) and Quartz (the four `sap_fiori_3*`), item `selected` = pending theme, selection → `previewTheme`; `additionalContent` a `Switch` "Compact" → `applyDensity`. Language & Region: `UserSettingsView` with a Language `Select` (`LANGUAGES`), a Region `Select` (first option Automatic = `undefined`, then `REGION_IDS` labelled by `new Intl.DisplayNames([language], { type: "region" })`, sorted by label), a time choice (Region's / 24h / 12h → `undefined` / `h23` / `h12`), and `sampleLine(localeTag(pending language, navigator language, pending region, pending hourCycle))`. Notifications: `UserSettingsView` around `NotificationSettings`. `children` appended. Save: `await props.save(pending)`; on error `toast(UI_SETTINGS_SAVE_FAILED)` and stay open; on success `writeCached(pending)`, store density, then `location.reload()` if language, region or hourCycle changed from the cached ones, else `onClose()`. Cancel / close: `previewTheme(cached theme)`, `applyDensity(cached density)`, `onClose()`.
- [ ] **Step 5: Texts** in `ui.{en,es,eu}.properties`: `UI_SETTINGS_TITLE`, `UI_SETTINGS_APPEARANCE`, `UI_SETTINGS_THEMES`, `UI_SETTINGS_COMPACT`, `UI_SETTINGS_REGION_ITEM` (Language & Region), `UI_SETTINGS_LANGUAGE`, `UI_SETTINGS_REGION`, `UI_SETTINGS_REGION_AUTO`, `UI_SETTINGS_TIME`, `UI_SETTINGS_TIME_AUTO`, `UI_SETTINGS_24H`, `UI_SETTINGS_12H`, `UI_SETTINGS_EXAMPLE`, `UI_SETTINGS_SAVE_FAILED` (`{0}` = error), and `UI_THEME_<ID>` for all ten themes (the four existing translations move from the staff app's `SHELL_THEME_*`).
- [ ] **Step 6: Run** `bun test packages/ui/` — PASS; `bunx tsc -p packages/ui/tsconfig.json --noEmit` — clean.
- [ ] **Step 7: Commit** `feat(settings): the user settings dialog`.

### Task 6: Staff shell and the Settings page

**Files:**
- Modify: `apps/app/src/shell/AppShell.tsx`, `apps/app/src/routes/$slug/settings.tsx`, `apps/app/src/i18n/parts/{shell,nav,notifications}.{en,es,eu}.properties` (and `messagebundle_*` if keys sit there)

**Interfaces:**
- Consumes: `UserSettings`, `UserSettingsItemKey`, `usePreferencesSync`, `parsePreferences` (Task 5); `authClient.updateUser` (Task 2).

- [ ] **Step 1: AppShell.** Call `usePreferencesSync(user?.preferences)`. State `settingsItem: UserSettingsItemKey | null`. The user menu keeps the accounts, gains `UserMenuItem` Settings (`action-settings`, `UI_SETTINGS_TITLE`) → `"appearance"`, keeps switch place and sign out; theme, density, language, notifications and sales-person items go, with `THEME_KEY`, `openNotificationSettings` and the `useAppearance`/`useLanguage` uses. The bell's `onSettings` → `"notifications"`. Mount `<UserSettings>` while `settingsItem` is set: `save={(p) => authClient.updateUser({ preferences: p }).then(({ error }) => { if (error) throw new Error(error.message); })}`, `preferences={parsePreferences(user?.preferences)}`, notifications props as the old settings page passed them, child `UserSettingsItem` Sales (`customer`): the current sales employee's name, Change (the lazy `CflDialog`, as now) and Clear (`client.views.setState({ key: SALES_PERSON_KEY, value: null })` + the same two invalidations).
- [ ] **Step 2: Settings for admins only.** The settings `SearchHit` and its side-nav fixed item only when `admin`. `settings.tsx`: drop `"notifications"` from `TABS` and its section and imports; `beforeLoad` redirects a non-admin to `/$slug`; the `isAdmin` branches inside go.
- [ ] **Step 3: Texts.** Delete the keys nothing uses any more, in every locale: `SHELL_THEME_*`, `NAV_THEMES`, `USER_MENU_DENSITY`, `NAV_COMPACT`, `NAV_COZY`, `USER_MENU_LANGUAGE`, and `NOTIF_MENU` / `NOTIF_PAGE_INTRO` only if grep finds no other user (`grep -rn "<KEY>" apps/app/src packages/ui/src`).
- [ ] **Step 4: Run** `bunx tsc -p apps/app/tsconfig.json --noEmit`, `bun --cwd apps/app build`, `bun test scripts/` — clean / PASS.
- [ ] **Step 5: Commit** `feat(app): settings move into the user settings dialog`.

### Task 7: Portal shell

**Files:**
- Modify: `apps/portal/src/shell/PortalShell.tsx`, `apps/portal/src/i18n/parts/portal.{en,es,eu}.properties`
- Delete: `apps/portal/src/routes/$slug/notifications.tsx`

- [ ] **Step 1: PortalShell.** Same as Task 6 Step 1 without Sales: `usePreferencesSync(me.user.preferences)`, the Settings menu item, `<UserSettings>` with `save` through the portal's `authClient`, the bell's `onSettings` → `"notifications"`; drop the theme, density, language and notifications menu items, the `/notifications` search page, `useAppearance`/`useLanguage` uses.
- [ ] **Step 2: Delete** `routes/$slug/notifications.tsx` and the `PORTAL_USER_MENU_*` keys (and `NOTIF_MENU`/`NOTIF_PAGE_INTRO` if unused) in every locale.
- [ ] **Step 3: Run** `bunx tsc -p apps/portal/tsconfig.json --noEmit`, `bun --cwd apps/portal build`, `bun run dead` (exit 0; remove what it lists from these changes, e.g. `useAppearance` setters, `useLanguage` setter if only the sign-in page keeps it) — clean.
- [ ] **Step 4: Commit** `feat(portal): settings move into the user settings dialog`.

### Task 8: Whole-branch verification

**Files:**
- Modify: `docs/superpowers/specs/` notifications spec (§10: one line pointing at the user settings spec)

- [ ] **Step 1:** `bunx tsc --noEmit` for `packages/db`, `packages/config-engine`, `packages/ui`, `apps/server`, `apps/app`, `apps/portal`; `bun test` from the root; `bun run dead`. Expected: clean, PASS (or only the failures already on `main` before Task 1 — record which), exit 0.
- [ ] **Step 2: Browser** (the headless playwright-core probe against the running `bun run dev`; never a second Vite; a test-tenant user): English + Spain → a list shows `1.234,56` and `31/12/2026`-style dates, an object page's date picker and the filter bar show `dd/MM/yyyy`, a date typed there saves as `yyyy-MM-dd` (Review Focus 5), the calendar starts on Monday; English + US → `12/31/2026`, Sunday; 12h shows `a.m./p.m.`; theme preview reverts on Cancel; a Save in the staff app is picked up by the portal after one reload; a failed Save (offline) keeps the dialog open.
- [ ] **Step 3: Commit** `docs(settings): notifications settings moved to the user settings dialog`.
