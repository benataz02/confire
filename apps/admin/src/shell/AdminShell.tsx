import { useState, type ReactNode } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Avatar, NavigationLayout, ShellBar, ShellBarBranding, SideNavigation, SideNavigationItem, UserMenu, UserMenuAccount,
} from "@ui5/webcomponents-react";
import { authUrl, hardRedirect } from "@confire/ui/host.ts";
import { initials } from "@confire/ui/format/format.ts";
import { authClient } from "../auth-client.ts";
import { meQuery } from "../orpc.ts";

/** The panel's chrome: the apps' NavigationLayout + ShellBar + SideNavigation, Confire's own. */
export function AdminShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const user = useQuery(meQuery).data?.user;
  const [menuOpen, setMenuOpen] = useState(false);
  const go = (to: string) => router.history.push(to);
  const signOut = async () => {
    await authClient.signOut();
    void hardRedirect(authUrl("/login"));
  };
  return (
    <NavigationLayout
      header={
        <>
          <ShellBar
            branding={<ShellBarBranding logo={<img alt="Confire" src="/confire-logo.png" />} onClick={() => go("/")}>Confire admin</ShellBarBranding>}
            profile={<Avatar id="admin-user-menu" initials={initials(user?.name ?? "")}>{user?.image ? <img src={user.image} alt={user.name} /> : null}</Avatar>}
            onProfileClick={() => setMenuOpen((open) => !open)}
            accessibilityAttributes={{ profile: { expanded: menuOpen, hasPopup: "menu" } }}
          />
          <UserMenu open={menuOpen} opener="admin-user-menu" onClose={() => setMenuOpen(false)} onSignOutClick={() => void signOut()}
            accounts={<UserMenuAccount avatarInitials={initials(user?.name ?? "")} avatarSrc={user?.image ?? undefined} titleText={user?.name} description={user?.email} />} />
        </>
      }
      sideContent={
        <SideNavigation onSelectionChange={(e) => { const to = (e.detail.item as HTMLElement).dataset.to; if (to) go(to); }}>
          <SideNavigationItem text="Workspaces" icon="building" data-to="/" selected={pathname === "/" || pathname.startsWith("/workspaces/") || pathname.startsWith("/invoices/")} />
          <SideNavigationItem text="Users" icon="group" data-to="/users" selected={pathname === "/users"} />
          <SideNavigationItem text="Settings" icon="action-settings" data-to="/settings" selected={pathname === "/settings"} />
        </SideNavigation>
      }
    >
      {children}
    </NavigationLayout>
  );
}
