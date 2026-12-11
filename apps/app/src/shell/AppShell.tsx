import { useRouter, useRouterState, Outlet } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Avatar, Button, NavigationLayout, ShellBar, ShellBarBranding, ShellBarSpacer, SideNavigation, SideNavigationGroup, SideNavigationItem,
  Tag, Text, ToggleButton, UserMenu, UserMenuAccount, UserMenuItem, UserSettingsItem, UserSettingsView,
} from "@ui5/webcomponents-react";
import type { NavigationLayoutDomRef, NavigationLayoutPropTypes } from "@ui5/webcomponents-react";
import { authClient } from "../auth-client.ts";
import { client, meQuery, notifications, orpc } from "../orpc.ts";
import { canRead } from "@confire/db/sap-access";
import { hasArea } from "../roleAreas.ts";
import { authUrl, currentSlug, hardRedirect, tenantPath } from "@confire/ui/host.ts";
import { ImpersonationStrip } from "@confire/ui/shell/ImpersonationStrip.tsx";
import { useAccounts } from "@confire/ui/shell/accounts.ts";
import { initials } from "@confire/ui/format/format.ts";
import { useEntityNav } from "@confire/ui/shell/EntityLink.tsx";
import { NotificationsPopover, useUnreadCount } from "@confire/ui/notifications/Notifications.tsx";
import { B1_DOCUMENTS, B1_FEATURES, BEAS_PAGES } from "../features/docs/index.ts";
import { b1Label } from "../features/docs/localize.ts";
import { ShellSearch, type SearchHit, type SearchPage, type SearchSource } from "@confire/ui/shell/ShellSearch.tsx";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { UserSettings, type UserSettingsItemKey } from "@confire/ui/shell/UserSettings.tsx";
import { parsePreferences, usePreferencesSync } from "@confire/ui/shell/preferences.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useI18n } from "../i18n.ts";
import { AssistantProvider } from "../features/assistant/AssistantProvider.tsx";
import { useAssistantShell } from "../features/assistant/shell.ts";
import { assistantToggle } from "../features/assistant/toggle.ts";
import { licensed, pageAllowed, type ShellNeed } from "../features/license/license.ts";
import { addonName, type Addon } from "../features/license/AddonPage.tsx";
import { quotationName, requestName } from "../features/docs/quotations/name.ts";
import { AgentStatus } from "./AgentStatus.tsx";

/** A search hit's description: the parts that are set. */
const join = (...v: (string | null | undefined)[]) => v.filter(Boolean).join(" · ") || undefined;

const CflDialog = lazy(() => import("@confire/ui/cfl/CflDialog.tsx"));

/** The user's own B1 sales employee — the server's SALES_PERSON_KEY (ui-views.ts), which the SAP
 *  lists' "Assigned to me" filters SalesPersonCode on. */
const SALES_PERSON_KEY = "b1:salesPerson";

// The app shell for every signed-in page. The workspace is the path's first segment; the auth gate
// lives in the $slug route (beforeLoad), this only renders the chrome. Nav targets and `pathname`
// are paths inside the workspace. The assistant's panel is shell state, around it all.
export function AppShell() {
  return <AssistantProvider><Shell /></AssistantProvider>;
}

function Shell() {
  const go = useEntityNav();
  const router = useRouter();
  // Lower case, as the router matches: a posted quotation's /Quotations/41 is under Quotations.
  const pathname = useRouterState({ select: (s) => tenantPath(s.location.pathname).toLowerCase() });
  /** On the page `to` or one under it (`/Quotations/…`); home only on itself. */
  const at = (to: string) => pathname === to.toLowerCase() || (to !== "/" && pathname.startsWith(`${to.toLowerCase()}/`));
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const navLayoutRef = useRef<NavigationLayoutDomRef>(null);
  // The user's last choice survives a reload (same localStorage as theme and density); "Auto" —
  // UI5's responsive default — only until they first press the menu button.
  const [navMode, setNavMode] = useState<NavigationLayoutPropTypes["mode"]>(
    () => (localStorage.getItem("navMode") as NavigationLayoutPropTypes["mode"] | null) ?? "Auto");
  // Read the real collapsed state off the ref so the first click is correct on any screen size.
  const toggleNav = () => {
    const next = navLayoutRef.current?.isSideCollapsed() ? "Expanded" : "Collapsed";
    // On small screens an item click collapses the layout itself (its own `mode`), leaving our state
    // at "Expanded": setting the same state again would change nothing, so write the element too.
    if (navLayoutRef.current) navLayoutRef.current.mode = next;
    localStorage.setItem("navMode", next);
    setNavMode(next);
  };
  const i18n = useI18n();
  const ui = useUiI18n(); // @confire/ui's own texts (UI_*), a bundle of their own
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const assistant = useAssistantShell();
  // Off here (the workspace's switch, or no API key on the server): the toggle is disabled and says why.
  const assistantStatus = useQuery(orpc.assistant.status.queryOptions());
  const toggle = assistantToggle(assistantStatus.data, t);
  const { open: assistantOpen, close: closeAssistant } = assistant;
  useEffect(() => { if (toggle.disabled && assistantOpen && assistantStatus.data) closeAssistant(); },
    [toggle.disabled, assistantOpen, assistantStatus.data, closeAssistant]);

  // Identity + org role in one query, already primed by $slug's beforeLoad — a cache read.
  // Role decides the model builder, master data and invitations (roleAreas.ts); `me.sap` decides which
  // SAP pages show. Settings is the admins'; everyone's own settings are the user menu's dialog.
  const me = useQuery(meQuery);
  const user = me.data?.user;
  usePreferencesSync(user?.preferences);
  // The user menu's Settings dialog, mounted while open on this item.
  const [settingsItem, setSettingsItem] = useState<UserSettingsItemKey | null>(null);
  const role = me.data?.role;
  const sap = me.data?.sap;
  const queryClient = useQueryClient();
  // The bell (notifications spec §10): the count polls, the list loads while the popover is open.
  const unread = useUnreadCount(notifications);
  const [bellOpener, setBellOpener] = useState<HTMLElement | null>(null);
  const salesPersonState = orpc.views.getState.queryOptions({ input: { key: SALES_PERSON_KEY } });
  const salesPerson = useQuery(salesPersonState).data as { code: number; name: string } | null | undefined;
  const [pickingSalesPerson, setPickingSalesPerson] = useState(false);
  const pickSalesPerson = async (row: Record<string, unknown>) => {
    setPickingSalesPerson(false);
    await client.views.setState({ key: SALES_PERSON_KEY, value: { code: Number(row.SalesEmployeeCode), name: String(row.SalesEmployeeName ?? "") } });
    void queryClient.invalidateQueries({ queryKey: salesPersonState.queryKey });
    void queryClient.invalidateQueries({ queryKey: orpc.entities.rows.key() });
  };
  const clearSalesPerson = async () => {
    await client.views.setState({ key: SALES_PERSON_KEY, value: null });
    void queryClient.invalidateQueries({ queryKey: salesPersonState.queryKey });
    void queryClient.invalidateQueries({ queryKey: orpc.entities.rows.key() });
  };

  // The side nav, which is also the search's pages: one list, the role and SAP-access cuts made once.
  const home: SearchHit = { text: t("NAV_HOME"), icon: "home", to: "/" };
  const settings: SearchHit = { text: t("NAV_SETTINGS"), icon: "action-settings", to: "/settings" };
  // A workspace that runs without SAP (CRM spec §5.3) has no B1 pages and no model builder.
  const sapOptional = !!me.data?.sapOptional;
  const b1 = (on: (entity: string) => boolean): SearchHit[] => Object.values(B1_FEATURES).filter((f) => !sapOptional && on(f.entity) && !!sap && canRead(sap, f.entity))
    .map((f) => ({ text: b1Label(f.entity, t), icon: f.icon, to: `/${f.entity}` }));
  // Beas' pages (Reclamations) only when the agent serves Beas.
  const beas = (e: string) => BEAS_PAGES.has(e) && !!me.data?.beas;
  const admin = role === "admin" || role === "owner";
  // What the license leaves out is hidden (licensing spec §5.2); an admin sees one locked entry per add-on
  // the workspace lacks, to its page (§5.4); one a demo leaves out is locked like any other.
  const license = me.data?.license;
  const has = (need: ShellNeed) => licensed(license, need);
  const locked = (addon: Addon): SearchHit[] => (admin && license && !license[addon]
    ? [{ text: t(addonName(addon)), icon: "locked", to: `/addons/${addon}` }] : []);
  const groups: { text: string; items: SearchHit[] }[] = [
    // The CRM (CRM spec §5.3), an add-on: locked, it is an entry under Sales.
    ...(has("crm") ? [{
      text: t("NAV_CRM"), items: [
        { text: t("CRM_DESK"), icon: "call", to: "/crm/desk" },
        { text: t("CRM_COMPANIES"), icon: "building", to: "/crm/companies" },
        { text: t("CRM_REVIEW"), icon: "inspection", to: "/crm/review" },
        { text: t("CRM_RUNS"), icon: "search", to: "/crm/runs" },
        { text: t("CRM_PEOPLE"), icon: "group", to: "/crm/people" },
        { text: t("CRM_DEALS"), icon: "opportunity", to: "/crm/deals" },
        ...(admin ? [{ text: t("CRM_PIPELINES"), icon: "process", to: "/crm/pipelines" }] : []),
      ],
    }] : []),
    { text: t("NAV_SALES"), items: [
      // SAP's quotations (quotations spec §5.8), base, and the customers' requests (the Portal's), behind Read on Quotations.
      ...(!sapOptional && !!sap && canRead(sap, "Quotations") ? [
        { text: t("NAV_QUOTATIONS"), icon: "sales-quote", to: "/Quotations" },
        { text: t("NAV_REQUESTS"), icon: "inbox", to: "/Requests" },
      ] : []),
      ...locked("configurator"), ...locked("crm"),
      ...b1((e) => B1_DOCUMENTS.has(e)), ...b1(beas),
    ] },
    {
      text: t("NAV_MASTER_DATA"), items: [
        ...b1((e) => !B1_DOCUMENTS.has(e) && !BEAS_PAGES.has(e)),
        ...(hasArea(role, "models") && !sapOptional ? [{ text: t("NAV_MODELS"), icon: "tree", to: "/models" }] : []),
        ...(hasArea(role, "masterdata") ? [{ text: t("NAV_MASTERDATA"), icon: "table-view", to: "/masterdata" }] : []),
      ],
    },
    // Reports are every member's own; what the assistant costs is for admins (assistant spec §4.7).
    // The assistant itself is the ShellBar's toggle.
    {
      text: t("NAV_AI"), items: [
        { text: t("HOME_REPORTS"), icon: "business-objects-experience", to: "/reports" },
        ...(hasArea(role, "aiUsage") ? [{ text: t("NAV_AI_USAGE"), icon: "area-chart", to: "/usage" }] : []),
      ],
    },
    // The customer portal (spec §10): its quotations are in Quotations; invitations are the admins'.
    {
      text: t("NAV_PORTAL"), items: [
        ...(hasArea(role, "invitations") ? [{ text: t("NAV_INVITATIONS"), icon: "paper-plane", to: "/portal/invitations" }] : []),
        ...locked("portal"),
      ],
    },
  ].map((g) => ({ ...g, items: g.items.filter((i) => pageAllowed(i.to, license)) })).filter((g) => g.items.length);
  const searchPages = [home, ...groups.flatMap((g) => g.items.map((i) => ({ ...i, description: g.text }))), ...(admin ? [settings] : [])];
  // What the search reads besides the pages: the workspace's own lists, models and master data for admins.
  const searchSources = (page: SearchPage): SearchSource[] => [
    // Page 1 of SAP's list, and the customers' requests.
    ...(!sapOptional && !!sap && canRead(sap, "Quotations") ? [{ key: "quotations", header: t("NAV_QUOTATIONS"),
      options: orpc.quotations.rows.queryOptions({ input: { query: page.query }, select: (d) => d.rows.slice(0, page.top).map((r) => ({
        text: quotationName(t, r), description: join(r.CardName as string | null, r.NumAtCard as string | null), icon: "sales-quote",
        to: `/Quotations/${String(r.DocEntry)}`,
      })) }) }] : []),
    ...(!sapOptional && !!sap && canRead(sap, "Quotations") && has("portal") ? [{ key: "requests", header: t("NAV_REQUESTS"),
      options: orpc.requests.rows.queryOptions({ input: { query: page.query, top: page.top }, select: (d) => d.rows.map((r) => ({
        text: requestName(t, r), description: r.CardName ?? undefined, icon: "inbox", to: `/Requests/${r.Key}`,
      })) }) }] : []),
    ...(has("crm") ? [
      { key: "crm:companies", header: t("CRM_COMPANIES"), options: orpc.crm.companies.rows.queryOptions({ input: page, select: (d) => d.rows.map((r) =>
        ({ text: r.name, description: join(r.domain, r.region), icon: "building", to: `/crm/companies/${r.id}` })) }) },
      { key: "crm:deals", header: t("CRM_DEALS"), options: orpc.crm.deals.rows.queryOptions({ input: page, select: (d) => d.rows.map((r) =>
        ({ text: r.name, description: r.companyName, icon: "opportunity", to: `/crm/deals/${r.id}` })) }) },
    ] : []),
    ...(hasArea(role, "models") && !sapOptional && has("configurator") ? [
      { key: "models", header: t("NAV_MODELS"), options: orpc.models.rows.queryOptions({ input: page, select: (d) => d.rows.map((r) =>
        ({ text: r.name, icon: "tree", to: `/models/${r.id}` })) }) },
    ] : []),
    ...(hasArea(role, "masterdata") && has("configurator") ? [
      { key: "masterdata", header: t("NAV_MASTERDATA"), options: orpc.masterdata.rows.queryOptions({ input: page, select: (d) => d.rows.map((r) =>
        ({ text: r.name, description: join(r.source), icon: "table-view", to: `/masterdata/${r.id}` })) }) },
    ] : []),
  ];
  // A fresh object would invalidate ui5-shellbar on every Shell render, and each of its renders measures
  // the bar for overflow (a forced layout on every navigation and query update).
  const bellOpen = bellOpener !== null;
  const shellAria = useMemo(() => ({
    notifications: { expanded: bellOpen, hasPopup: "dialog" as const },
    profile: { expanded: userMenuOpen, hasPopup: "menu" as const },
  }), [bellOpen, userMenuOpen]);
  const assistantAria = useMemo(() => ({ expanded: assistant.open }), [assistant.open]);
  // The item's click, not the nav's selection-change: UI5 fires none for the selected item, so on
  // /Quotations/41 the Quotations entry would not lead back to the list.
  const navItem = (i: SearchHit) => <SideNavigationItem key={i.to} text={i.text} icon={i.icon} selected={at(i.to)} onClick={() => go(i.to)} />;

  // The SAP connection's dot (AgentStatus); a workspace without SAP has no agent to ask.
  const [searchExpanded, setSearchExpanded] = useState(true);
  const agentDot = !sapOptional && me.data ? <AgentStatus beas={!!me.data.beas} admin={admin} /> : null;

  const accounts = useAccounts(authClient.multiSession, user?.id, !!me.data?.impersonating);
  const signOut = async () => {
    await accounts.signOut(() => authClient.signOut());
    queryClient.clear(); // drop session + role caches, not just the session (the redirect is a page load)
  };

  return (
    <NavigationLayout
      ref={navLayoutRef}
      mode={navMode}
      header={
        <>
          <ShellBar
            startButton={
              <>
                <Button icon="nav-back" tooltip={t("SHELL_BACK")} onClick={() => router.history.back()} />
                <Button icon="menu2" tooltip={t("SHELL_MENU")} onClick={toggleNav} />
              </>
            }
            branding={
              <ShellBarBranding logo={<img alt="Confire" src="/confire-logo.png" />} onClick={() => go("/")}>
                Confire
              </ShellBarBranding>
            }
            searchField={<ShellSearch pages={searchPages} sources={searchSources} />}
            content={<>
              {/* The SAP company this workspace works in (CompanyService_GetAdminInfo, cached a day). */}
              {me.data?.companyName && <Text>{me.data.companyName}</Text>}
              {license?.demo && <Tag colorScheme="8" design="Set2" hideStateIcon>{t("SHELL_DEMO")}</Tag>}
              {/* The search collapsed to its icon: the agent's dot goes before it, at the content area's end. */}
              {agentDot && !searchExpanded && <ShellBarSpacer />}
              {!searchExpanded && agentDot}
            </>}
            onSearchFieldToggle={(e) => setSearchExpanded(e.detail.expanded)}
            showSearchField
            profile={<Avatar id="user-menu-opener" initials={initials(user?.name ?? "")}>
              {user?.image ? <img src={user.image} alt={user.name} /> : null}
            </Avatar>}
            onProfileClick={() => setUserMenuOpen((open) => !open)}
            showNotifications
            notificationsCount={unread ? String(unread) : undefined}
            onNotificationsClick={(e) => {
              const target = e.detail.targetRef;
              setBellOpener((cur) => (cur ? null : target));
            }}
            // The search expanded: the agent's dot sits left of the assistant's toggle.
            assistant={<>
              {searchExpanded && agentDot}
              <ToggleButton icon="da" pressed={assistant.open} disabled={toggle.disabled}
                tooltip={toggle.tooltip} accessibleName={toggle.tooltip} accessibilityAttributes={assistantAria}
                onClick={assistant.toggle} />
            </>}
            accessibilityAttributes={shellAria}
          />
          {me.data?.impersonating && <ImpersonationStrip name={user?.name ?? ""} />}
          {/* Mounted only while open, as the bell's popover: closed, the menu kept its 21 items alive on every page. */}
          {userMenuOpen && <UserMenu
            open
            opener="user-menu-opener"
            onClose={() => setUserMenuOpen(false)}
            onSignOutClick={signOut}
            showOtherAccounts={accounts.enabled}
            showEditAccounts={accounts.enabled}
            onEditAccountsClick={accounts.add}
            onChangeAccount={accounts.change}
            accounts={<>
              <UserMenuAccount
                selected
                avatarInitials={initials(user?.name ?? "")}
                avatarSrc={user?.image ?? undefined}
                titleText={user?.name}
                description={user?.email}
              />
              {accounts.others.map((a) => (
                <UserMenuAccount key={a.session.token} data-token={a.session.token}
                  avatarInitials={initials(a.user.name)} avatarSrc={a.user.image ?? undefined}
                  titleText={a.user.name} description={a.user.email} />
              ))}
            </>}
          >
            <UserMenuItem text={ui.getText("UI_SETTINGS_TITLE")} icon="action-settings"
              onClick={() => { setUserMenuOpen(false); setSettingsItem("account"); }} />
            {/* Someone who is also a supplier's customer can switch to that portal (the /login chooser). */}
            {(me.data?.places ?? 0) > 1 ? (
              <UserMenuItem text={t("USER_MENU_SWITCH_PLACE")} icon="switch-views" onClick={() => void hardRedirect(authUrl("/login?choose=1"))} />
            ) : null}
          </UserMenu>}
          {settingsItem && user && (
            <UserSettings item={settingsItem} onClose={() => setSettingsItem(null)} preferences={parsePreferences(user.preferences)}
              user={user}
              save={(p, names) => authClient.updateUser({ preferences: p, ...names }).then(({ error }) => {
                if (error) throw new Error(error.message);
                void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
              })}
              changeEmail={(newEmail) => authClient.changeEmail({ newEmail, callbackURL: location.href })
                .then(({ error }) => { if (error) throw new Error(error.message); })}
              notifications={notifications} getText={t} notificationsIntro={t("NOTIF_PAGE_INTRO")}>
              {/* The user's own B1 sales employee: saved on pick, like the notification switches, not by Save. */}
              <UserSettingsItem icon="customer" text={t("USER_MENU_SALES_PERSON")} headerText={t("USER_MENU_SALES_PERSON")}
                selected={settingsItem === "sales"}>
                <UserSettingsView>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "1rem", flexWrap: "wrap" }}>
                    <Text>{salesPerson?.name ?? t("USER_SETTINGS_SALES_NONE")}</Text>
                    <Button onClick={() => setPickingSalesPerson(true)}>{t("USER_SETTINGS_SALES_CHANGE")}</Button>
                    {salesPerson && <Button design="Transparent" onClick={() => void clearSalesPerson()}>{t("USER_SETTINGS_SALES_CLEAR")}</Button>}
                  </div>
                </UserSettingsView>
              </UserSettingsItem>
            </UserSettings>
          )}
          {pickingSalesPerson && (
            <Suspense fallback={null}>
              <CflDialog config={cfl.salesPersons({ title: t("USER_MENU_SALES_PERSON") })} initialSearch="" multiSelect={false}
                onClose={() => setPickingSalesPerson(false)} onSelect={([row]) => { if (row) void pickSalesPerson(row); }} />
            </Suspense>
          )}
          {bellOpener && <NotificationsPopover api={notifications} opener={bellOpener} open
            onClose={() => setBellOpener(null)} getText={t}
            onNavigate={(path) => void router.navigate({ href: `/${currentSlug()}${path}` })} onSettings={() => setSettingsItem("notifications")} />}
        </>
      }
      sideContent={
        <SideNavigation fixedItems={<>
          {/* The server's OpenAPI docs (Scalar) and spec (/api/openapi/spec.json), signed-in users only (serve.ts). */}
          <SideNavigationItem text={t("NAV_API_DOCS")} icon="syntax" href="/api/openapi" target="_blank" />
          {admin && navItem(settings)}
        </>}>
          {navItem(home)}
          {groups.map((g) => (
            <SideNavigationGroup key={g.text} text={g.text} expanded>{g.items.map(navItem)}</SideNavigationGroup>
          ))}
        </SideNavigation>
      }
    >
      <Outlet />
    </NavigationLayout>
  );
}
