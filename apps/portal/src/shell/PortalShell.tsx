import { useEffect, useRef, useState } from "react";
import { Outlet, useCanGoBack, useRouter, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Avatar, Button, NavigationLayout, ShellBar, ShellBarBranding, SideNavigation, SideNavigationGroup, SideNavigationItem,
  UserMenu, UserMenuAccount, UserMenuItem,
} from "@ui5/webcomponents-react";
import type { NavigationLayoutDomRef, NavigationLayoutPropTypes, SideNavigationPropTypes } from "@ui5/webcomponents-react";
import { ImpersonationStrip } from "@confire/ui/shell/ImpersonationStrip.tsx";
import { UserSettings, type UserSettingsItemKey } from "@confire/ui/shell/UserSettings.tsx";
import { parsePreferences, usePreferencesSync } from "@confire/ui/shell/preferences.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useI18n } from "../i18n.ts";
import { ROLE_KEY } from "../features/documents/labels.ts";
import { authClient } from "../auth-client.ts";
import { lobbyQuery, meQuery, notifications, orpc, type Me } from "../orpc.ts";
import { authUrl, hardRedirect, tenantPath } from "@confire/ui/host.ts";
import { initials } from "@confire/ui/format/format.ts";
import { useEntityNav } from "@confire/ui/shell/EntityLink.tsx";
import { useAccounts } from "@confire/ui/shell/accounts.ts";
import { NotificationsPopover, useUnreadCount } from "@confire/ui/notifications/Notifications.tsx";
import { DOC_PAGES } from "../features/documents/documents.ts";
import { ShellSearch, type SearchHit, type SearchPage, type SearchSource } from "@confire/ui/shell/ShellSearch.tsx";
import { quotationTitle, requestTitle } from "../features/quotations/quotation.ts";

// The supplier's portal chrome (spec §9): the same NavigationLayout + ShellBar + SideNavigation
// pattern as the internal AppShell, wearing the supplier's name and logo (D20): a Back button as the
// staff shell's (off while there is nowhere in the portal to go back to — a mail link's first page),
// the branding element leads home, the profile opens the user menu.

/** The supplier's accent (D20) as Horizon's own variables, so the shell bar and every emphasized
 *  button follow it. Save refused an accent white text can't be read on (4.5:1). */
const accentVars = (accent: string): Record<string, string> => {
  const darker = (pct: number) => `color-mix(in srgb, ${accent} ${pct}%, #000)`;
  return {
    "--sapShellColor": accent,
    "--sapShell_TextColor": "#fff",
    "--sapShell_InteractiveTextColor": "#fff",
    // The branding title: Horizon draws the sub-brand in its own blue.
    "--sapShell_SubBrand_TextColor": "#fff",
    "--sapShell_Active_TextColor": "#fff",
    "--sapShell_Hover_Background": "color-mix(in srgb, #fff 15%, transparent)",
    "--sapShell_Active_Background": "color-mix(in srgb, #fff 25%, transparent)",
    "--sapButton_Emphasized_Background": accent,
    "--sapButton_Emphasized_BorderColor": accent,
    "--sapButton_Emphasized_TextColor": "#fff",
    "--sapButton_Emphasized_Hover_Background": darker(85),
    "--sapButton_Emphasized_Hover_BorderColor": darker(85),
    "--sapButton_Emphasized_Hover_TextColor": "#fff",
    "--sapButton_Emphasized_Active_Background": darker(75),
    "--sapButton_Emphasized_Active_BorderColor": darker(75),
    "--sapButton_Emphasized_Active_TextColor": "#fff",
  };
};

export function PortalShell() {
  const go = useEntityNav();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const queryClient = useQueryClient();
  // Inside the supplier's portal, as the nav items name it.
  // Lower case, as the router matches: `/requests/…` is under Requests.
  const pathname = useRouterState({ select: (s) => tenantPath(s.location.pathname).toLowerCase() });
  // Primed by $slug's beforeLoad, which only renders the shell for a user with a seat.
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };
  // Switching only means something with more than one place (seats, or a workspace of one's own).
  const lobby = useQuery(lobbyQuery);
  usePreferencesSync(me.user.preferences);
  // The user menu's Settings dialog, mounted while open on this item.
  const [settingsItem, setSettingsItem] = useState<UserSettingsItemKey | null>(null);
  const i18n = useI18n();
  const ui = useUiI18n(); // @confire/ui's own texts (UI_*), a bundle of their own
  // On the document, inline: it outranks the theme's :root parameters, in every theme.
  useEffect(() => {
    if (!me.tenant.accent) return;
    const vars = accentVars(me.tenant.accent);
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
    return () => { for (const k of Object.keys(vars)) root.removeProperty(k); };
  }, [me.tenant.accent]);
  const [menuOpen, setMenuOpen] = useState(false);
  // The bell (notifications spec §10): the count polls, the list loads while the popover is open.
  const unread = useUnreadCount(notifications);
  const [bellOpener, setBellOpener] = useState<HTMLElement | null>(null);
  const layout = useRef<NavigationLayoutDomRef>(null);
  // As in AppShell: the user's last choice survives a reload, "Auto" only until they first press the menu button.
  const [navMode, setNavMode] = useState<NavigationLayoutPropTypes["mode"]>(
    () => (localStorage.getItem("navMode") as NavigationLayoutPropTypes["mode"] | null) ?? "Auto");
  // Read the real collapsed state off the ref so the first click is correct on any screen size.
  const toggleNav = () => {
    const next = layout.current?.isSideCollapsed() ? "Expanded" : "Collapsed";
    localStorage.setItem("navMode", next);
    setNavMode(next);
  };

  const onSelect: SideNavigationPropTypes["onSelectionChange"] = (e) => {
    const to = (e.detail.item as HTMLElement).dataset.to;
    if (to) go(to);
  };

  // What the side nav opens, for the search's Pages group.
  const searchPages: SearchHit[] = [
    { text: i18n.getText("NAV_HOME"), icon: "home", to: "/" },
    { text: i18n.getText("PORTAL_REQUESTS"), icon: "inbox", to: "/Requests" },
    { text: i18n.getText("PORTAL_QUOTATIONS"), icon: "sales-quote", to: "/Quotations" },
    ...Object.entries(DOC_PAGES).map(([entity, p]) =>
      ({ text: i18n.getText(p.labelKey), description: i18n.getText("PORTAL_DOCUMENTS"), icon: p.icon, to: `/docs/${entity}` })),
    ...(me.company.role === "owner" ? [{ text: i18n.getText("PORTAL_COMPANY"), icon: "building", to: "/company" }] : []),
  ];
  // Besides the pages, the search reads the company's requests and quotations (page 1 of SAP's newest, by the
  // reference typed); its other SAP documents are found on their lists.
  const t = i18n.getText.bind(i18n);
  const searchSources = (page: SearchPage): SearchSource[] => [
    { key: "requests", header: t("PORTAL_REQUESTS"), options: orpc.requests.rows.queryOptions({
      input: { query: page.query, top: page.top }, retry: false,
      select: (d) => d.rows.map((r) => ({ text: requestTitle(t, r), description: r.NumAtCard ?? undefined, icon: "inbox", to: `/Requests/${r.Key}` })),
    }) },
    { key: "quotations", header: t("PORTAL_QUOTATIONS"), options: orpc.quotations.rows.queryOptions({
      input: { query: page.query }, retry: false,
      select: (d) => d.rows.slice(0, page.top).map((r) => ({
        text: quotationTitle(t, r), description: typeof r.NumAtCard === "string" ? r.NumAtCard : undefined, icon: "sales-quote",
        to: `/Quotations/${r.DocEntry}`,
      })),
    }) },
  ];

  const accounts = useAccounts(authClient.multiSession, me.user.id, me.impersonating);
  const signOut = async () => {
    await accounts.signOut(() => authClient.signOut());
    queryClient.clear();
  };

  return (
    <NavigationLayout
      ref={layout}
      mode={navMode}
      header={
        <>
          <ShellBar
            startButton={
              <>
                <Button icon="nav-back" tooltip={ui.getText("UI_GO_BACK")} disabled={!canGoBack} onClick={() => router.history.back()} />
                <Button icon="menu2" tooltip={i18n.getText("PORTAL_MENU")} onClick={toggleNav} />
              </>
            }
            branding={
              <ShellBarBranding
                logo={me.tenant.logo
                  ? <img alt="" src={me.tenant.logo} />
                  : <Avatar icon="building" size="XS" colorScheme="Accent6" accessibleName={me.tenant.name} />}
                onClick={() => go("/")}
              >
                {me.tenant.name}
              </ShellBarBranding>
            }
            searchField={<ShellSearch pages={searchPages} sources={searchSources} />}
            showSearchField
            profile={<Avatar id="portal-user-menu" initials={initials(me.user.name)}>
              {me.user.image ? <img src={me.user.image} alt={me.user.name} /> : null}
            </Avatar>}
            onProfileClick={() => setMenuOpen((open) => !open)}
            showNotifications
            notificationsCount={unread ? String(unread) : undefined}
            onNotificationsClick={(e) => {
              const target = e.detail.targetRef;
              setBellOpener((cur) => (cur ? null : target));
            }}
            accessibilityAttributes={{
              notifications: { expanded: bellOpener !== null, hasPopup: "dialog" },
              profile: { expanded: menuOpen, hasPopup: "menu" },
            }}
          />
          {me.impersonating && <ImpersonationStrip name={me.user.name} />}
          <UserMenu
            open={menuOpen}
            opener="portal-user-menu"
            onClose={() => setMenuOpen(false)}
            onSignOutClick={() => void signOut()}
            showOtherAccounts={accounts.enabled}
            showEditAccounts={accounts.enabled}
            onEditAccountsClick={accounts.add}
            onChangeAccount={accounts.change}
            accounts={<>
              <UserMenuAccount
                selected
                avatarInitials={initials(me.user.name)}
                avatarSrc={me.user.image ?? undefined}
                titleText={me.user.name}
                subtitleText={me.user.email}
                description={`${me.company.cardName} · ${i18n.getText(ROLE_KEY[me.company.role])}`}
              />
              {accounts.others.map((a) => (
                <UserMenuAccount key={a.session.token} data-token={a.session.token}
                  avatarInitials={initials(a.user.name)} avatarSrc={a.user.image ?? undefined}
                  titleText={a.user.name} subtitleText={a.user.email} />
              ))}
            </>}
          >
            <UserMenuItem text={ui.getText("UI_SETTINGS_TITLE")} icon="action-settings"
              onClick={() => { setMenuOpen(false); setSettingsItem("account"); }} />
            {(lobby.data?.places ?? 0) > 1 ? (
              <UserMenuItem text={i18n.getText(lobby.data?.workspace ? "USER_MENU_SWITCH_PLACE" : "USER_MENU_SWITCH_SUPPLIER")} icon="switch-views" onClick={() => void hardRedirect(authUrl("/login?choose=1"))} />
            ) : null}
          </UserMenu>
          <NotificationsPopover api={notifications} opener={bellOpener} open={bellOpener !== null}
            onClose={() => setBellOpener(null)} getText={i18n.getText.bind(i18n)}
            onNavigate={go} onSettings={() => setSettingsItem("notifications")} />
          {settingsItem && (
            <UserSettings item={settingsItem} onClose={() => setSettingsItem(null)} preferences={parsePreferences(me.user.preferences)}
              user={me.user}
              save={(p, names) => authClient.updateUser({ preferences: p, ...names }).then(({ error }) => {
                if (error) throw new Error(error.message);
                void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
              })}
              changeEmail={(newEmail) => authClient.changeEmail({ newEmail, callbackURL: location.href })
                .then(({ error }) => { if (error) throw new Error(error.message); })}
              notifications={notifications} getText={i18n.getText.bind(i18n)} notificationsIntro={i18n.getText("NOTIF_PAGE_INTRO")} />
          )}
        </>
      }
      sideContent={
        <SideNavigation
          onSelectionChange={onSelect}
          fixedItems={me.company.role === "owner" ? (
            <SideNavigationItem text={i18n.getText("PORTAL_COMPANY")} icon="building" data-to="/company" selected={pathname === "/company"} />
          ) : undefined}
        >
          <SideNavigationItem text={i18n.getText("NAV_HOME")} icon="home" data-to="/" selected={pathname === "/"} />
          <SideNavigationItem text={i18n.getText("PORTAL_REQUESTS")} icon="inbox" data-to="/Requests"
            selected={pathname === "/requests" || pathname.startsWith("/requests/")} />
          <SideNavigationItem text={i18n.getText("PORTAL_QUOTATIONS")} icon="sales-quote" data-to="/Quotations"
            selected={pathname === "/quotations" || pathname.startsWith("/quotations/")} />
          <SideNavigationGroup text={i18n.getText("PORTAL_DOCUMENTS")} expanded>
            {Object.entries(DOC_PAGES).map(([entity, p]) => (
              <SideNavigationItem key={entity} text={i18n.getText(p.labelKey)} icon={p.icon} data-to={`/docs/${entity}`}
                selected={pathname === `/docs/${entity.toLowerCase()}` || pathname.startsWith(`/docs/${entity.toLowerCase()}/`)} />
            ))}
          </SideNavigationGroup>
        </SideNavigation>
      }
    >
      <Outlet />
    </NavigationLayout>
  );
}
