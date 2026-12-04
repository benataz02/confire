import { useState, type ReactNode } from "react";
import {
  Input, Label, Option, Select, Switch, Text, UserMenuAccount, UserSettingsAccountView, UserSettingsAppearanceView,
  UserSettingsAppearanceViewGroup, UserSettingsAppearanceViewItem, UserSettingsDialog, UserSettingsItem, UserSettingsView,
} from "@ui5/webcomponents-react";
import getLocale from "@ui5/webcomponents-base/dist/locale/getLocale.js";
import { HOUR_CYCLES, LANGUAGE_IDS, REGION_IDS, type Preferences } from "@confire/db/preferences";
import { applyDensity, previewTheme, storedDensity, storedTheme, THEMES, type Density } from "../appearance.ts";
import { LANGUAGES, useUiI18n } from "../i18n.ts";
import { initials, localeTag, sampleLine } from "../format/format.ts";
import { toast } from "../feedback/toast.ts";
import { NotificationSettings } from "../notifications/Notifications.tsx";
import type { NotificationsApi } from "../notifications/api.ts";
import { markSaved, readCached, startingPreferences, writeCached } from "./preferences.ts";

// The user's own settings, one dialog in both apps' user menu (user settings spec §7). Theme and
// density preview live and go back on Cancel; Save stores the whole set on the user, then the cache,
// and reloads when the locale changed (formats are read once per page load). A new email address is Better Auth's change-email flow: it changes only
// once the current inbox approved and the new one confirmed.

type GetText = (key: string, ...args: string[]) => string;
export type UserSettingsItemKey = "account" | "appearance" | "region" | "notifications" | "sales";

const HORIZON = ["sap_horizon_auto", "sap_horizon", "sap_horizon_dark", "sap_horizon_hc_auto", "sap_horizon_hcb", "sap_horizon_hcw"];
const QUARTZ = THEMES.map((t) => t.id).filter((id) => id.startsWith("sap_fiori_3"));
const LOCALE_KEYS = ["language", "region", "hourCycle"] as const;

const isLanguage = (l: string): l is Preferences["language"] & string => (LANGUAGE_IDS as readonly string[]).includes(l);
const browserTag = () => (typeof navigator === "undefined" ? undefined : navigator.languages?.[0] ?? navigator.language);

/** The name's parts and the full name every page shows, as Better Auth stores them (auth.ts). */
export type AccountNames = { name: string; givenName: string; familyName: string };

export function UserSettings(props: {
  item: UserSettingsItemKey;
  onClose(): void;
  user: { name: string; givenName?: string | null; familyName?: string | null; email: string; image?: string | null };
  /** the server's value; null = none saved yet, this browser's cache stands */
  preferences: Preferences | null;
  /** stores both on the user, and refreshes what the shell shows of the name */
  save(p: Preferences, names: AccountNames): Promise<void>;
  /** starts the email change: Better Auth mails the current address to approve it */
  changeEmail(newEmail: string): Promise<void>;
  notifications: Pick<NotificationsApi, "settings" | "setPreference">;
  /** the app's texts, for the notification types */
  getText: GetText;
  notificationsIntro: string;
  /** more items (the staff app's Sales) */
  children?: ReactNode;
}) {
  const ui = useUiI18n();
  const t = (k: string, ...a: string[]) => ui.getText(k, ...a);
  // The language shown is the effective one, so a first Save pins it, as the menu's check mark did.
  const ui5Language = getLocale().getLanguage();
  const [pending, setPending] = useState<Preferences>(() => {
    const p = startingPreferences(props.preferences);
    return { ...p, theme: p.theme ?? (storedTheme() as Preferences["theme"]), language: p.language ?? (isLanguage(ui5Language) ? ui5Language : "en") };
  });
  const [density, setDensity] = useState<Density>(storedDensity);
  const set = (p: Partial<Preferences>) => setPending((old) => ({ ...old, ...p }));
  // A user from before the split (or a password sign-up) has only the full name: it starts as the given name.
  const [givenName, setGivenName] = useState(props.user.givenName ?? props.user.name);
  const [familyName, setFamilyName] = useState(props.user.familyName ?? "");
  const [email, setEmail] = useState(props.user.email);

  const close = () => {
    previewTheme(storedTheme());
    applyDensity(storedDensity());
    props.onClose();
  };
  const onSave = async () => {
    if (!givenName.trim()) {
      toast(t("UI_SETTINGS_NAME_REQUIRED"));
      return;
    }
    const before = readCached();
    const names = { givenName: givenName.trim(), familyName: familyName.trim(), name: `${givenName.trim()} ${familyName.trim()}`.trim() };
    const newEmail = email.trim().toLowerCase();
    try {
      await props.save(pending, names);
      if (newEmail !== props.user.email.toLowerCase()) {
        await props.changeEmail(newEmail);
        toast(t("UI_SETTINGS_EMAIL_SENT", props.user.email));
      }
    } catch (e) {
      toast(t("UI_SETTINGS_SAVE_FAILED", e instanceof Error ? e.message : String(e)));
      return;
    }
    markSaved(pending);
    writeCached(pending);
    localStorage.setItem("density", density);
    if (LOCALE_KEYS.some((k) => before[k] !== pending[k])) location.reload();
    else props.onClose();
  };

  const regionNames = new Intl.DisplayNames([pending.language ?? "en"], { type: "region" });
  const regions = REGION_IDS.map((id) => ({ id, label: regionNames.of(id) ?? id })).sort((a, b) => a.label.localeCompare(b.label));
  const themeItem = (id: string) => (
    <UserSettingsAppearanceViewItem key={id} itemKey={id} text={t(`UI_THEME_${id.toUpperCase()}`)} icon="palette"
      selected={pending.theme === id} />
  );

  return (
    <UserSettingsDialog open saveMode headerText={t("UI_SETTINGS_TITLE")} onSave={() => void onSave()} onCancel={close} onClose={close}>
      <UserSettingsItem icon="person-placeholder" text={t("UI_SETTINGS_ACCOUNT")} headerText={t("UI_SETTINGS_ACCOUNT")}
        selected={props.item === "account"}>
        <UserSettingsAccountView account={
          <UserMenuAccount titleText={props.user.name} subtitleText={props.user.email}
            avatarInitials={initials(props.user.name)} avatarSrc={props.user.image ?? undefined} />
        }>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", padding: "1rem", maxWidth: "24rem" }}>
            <Label for="us-given" required>{t("UI_SETTINGS_GIVEN_NAME")}</Label>
            <Input id="us-given" value={givenName} required valueState={givenName.trim() ? "None" : "Negative"}
              onInput={(e) => setGivenName(e.target.value)} />
            <Label for="us-family" style={{ marginTop: "0.75rem" }}>{t("UI_SETTINGS_FAMILY_NAME")}</Label>
            <Input id="us-family" value={familyName} onInput={(e) => setFamilyName(e.target.value)} />
            <Label for="us-email" style={{ marginTop: "0.75rem" }}>{t("UI_SETTINGS_EMAIL")}</Label>
            <Input id="us-email" type="Email" value={email} onInput={(e) => setEmail(e.target.value)} />
            <Text style={{ marginTop: "0.25rem" }}>{t("UI_SETTINGS_EMAIL_HINT")}</Text>
          </div>
        </UserSettingsAccountView>
      </UserSettingsItem>

      <UserSettingsItem icon="palette" text={t("UI_SETTINGS_APPEARANCE")} headerText={t("UI_SETTINGS_APPEARANCE")}
        selected={props.item === "appearance"}>
        <UserSettingsAppearanceView text={t("UI_SETTINGS_THEMES")}
          onSelectionChange={(e) => {
            const id = e.detail.item.itemKey as Preferences["theme"];
            set({ theme: id });
            previewTheme(id!);
          }}
          additionalContent={
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.5rem 1rem" }}>
              <Switch id="us-compact" checked={density === "compact"}
                onChange={(e) => {
                  const d: Density = e.target.checked ? "compact" : "cozy";
                  setDensity(d);
                  applyDensity(d);
                }} />
              <Label for="us-compact">{t("UI_SETTINGS_COMPACT")}</Label>
            </div>
          }>
          <UserSettingsAppearanceViewGroup headerText="SAP Horizon">{HORIZON.map(themeItem)}</UserSettingsAppearanceViewGroup>
          <UserSettingsAppearanceViewGroup headerText="SAP Quartz">{QUARTZ.map(themeItem)}</UserSettingsAppearanceViewGroup>
        </UserSettingsAppearanceView>
      </UserSettingsItem>

      <UserSettingsItem icon="globe" text={t("UI_SETTINGS_REGION_ITEM")} headerText={t("UI_SETTINGS_REGION_ITEM")}
        selected={props.item === "region"}>
        <UserSettingsView>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", padding: "1rem", maxWidth: "24rem" }}>
            <Label for="us-language">{t("UI_SETTINGS_LANGUAGE")}</Label>
            <Select id="us-language" onChange={(e) => set({ language: e.detail.selectedOption.value as Preferences["language"] })}>
              {LANGUAGES.map((l) => <Option key={l.id} value={l.id} selected={pending.language === l.id}>{l.label}</Option>)}
            </Select>
            <Label for="us-region" style={{ marginTop: "0.75rem" }}>{t("UI_SETTINGS_REGION")}</Label>
            <Select id="us-region" onChange={(e) => set({ region: (e.detail.selectedOption.value || undefined) as Preferences["region"] })}>
              <Option value="" selected={!pending.region}>{t("UI_SETTINGS_REGION_AUTO")}</Option>
              {regions.map((r) => <Option key={r.id} value={r.id} selected={pending.region === r.id}>{r.label}</Option>)}
            </Select>
            <Label for="us-time" style={{ marginTop: "0.75rem" }}>{t("UI_SETTINGS_TIME")}</Label>
            <Select id="us-time" onChange={(e) => set({ hourCycle: (e.detail.selectedOption.value || undefined) as Preferences["hourCycle"] })}>
              <Option value="" selected={!pending.hourCycle}>{t("UI_SETTINGS_TIME_AUTO")}</Option>
              {HOUR_CYCLES.map((h) => (
                <Option key={h} value={h} selected={pending.hourCycle === h}>{t(h === "h23" ? "UI_SETTINGS_24H" : "UI_SETTINGS_12H")}</Option>
              ))}
            </Select>
            <Label style={{ marginTop: "0.75rem" }}>{t("UI_SETTINGS_EXAMPLE")}</Label>
            <Text>{sampleLine(localeTag(pending.language ?? ui5Language, browserTag(), pending.region, pending.hourCycle))}</Text>
          </div>
        </UserSettingsView>
      </UserSettingsItem>

      <UserSettingsItem icon="bell" text={t("UI_NOTIF_TITLE")} headerText={t("UI_NOTIF_TITLE")}
        selected={props.item === "notifications"}>
        <UserSettingsView>
          <div style={{ padding: "1rem" }}>
            <NotificationSettings api={props.notifications} getText={props.getText} intro={props.notificationsIntro} />
          </div>
        </UserSettingsView>
      </UserSettingsItem>

      {props.children}
    </UserSettingsDialog>
  );
}
