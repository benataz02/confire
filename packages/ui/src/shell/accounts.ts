import { useQuery } from "@tanstack/react-query";
import { authUrl, hardRedirect } from "../host.ts";

type DeviceSession = {
  session: { token: string };
  user: { id: string; name: string; email: string; image?: string | null };
};

/** Better Auth's multiSessionClient calls (both apps' `authClient.multiSession`). */
export type MultiSession = {
  listDeviceSessions: () => Promise<{ data: DeviceSession[] | null }>;
  setActive: (body: { sessionToken: string }) => Promise<{ error: unknown }>;
  revoke: (body: { sessionToken: string }) => Promise<{ error: unknown }>;
};

/** The other accounts signed in in this browser (multi-session plugin, auth.ts), for the user menu.
 *  Every move is a page load through /login, the dispatcher: nothing of one account's caches survives
 *  into the next. Off while impersonating — the operator's own session is in the list, and switching to
 *  it would leave the impersonation session alive until it expires. */
export function useAccounts(ms: MultiSession, userId: string | undefined, impersonating: boolean) {
  const list = useQuery({
    queryKey: ["deviceSessions"],
    queryFn: async () => (await ms.listDeviceSessions()).data ?? [],
    enabled: !!userId && !impersonating,
    staleTime: Infinity,
  });
  const all = list.data ?? [];
  return {
    /** UserMenu `showOtherAccounts`/`showEditAccounts`: its "Accounts (n)" panel lists every account
     *  (the current one checked) and its header button adds one. */
    enabled: !impersonating,
    /** The other accounts, rendered after the current (`selected`) one, each with `data-token`. */
    others: all.filter((d) => d.user.id !== userId),
    /** UserMenu `onEditAccountsClick`. */
    add: () => void hardRedirect(authUrl("/login?add=1")),
    /** UserMenu `onChangeAccount`. Prevented: UserMenu would move the check mark itself, and a failed
     *  switch must not; a good one is a page load anyway. The current account has no token: a no-op. */
    change: (e: { preventDefault: () => void; detail: { selectedAccount: HTMLElement } }) => {
      e.preventDefault();
      const token = e.detail.selectedAccount.dataset.token;
      if (!token) return;
      void ms.setActive({ sessionToken: token }).then(({ error }) =>
        // An expired one: the server dropped its cookie, so the list just loses it. ?choose: the other
        // account's places to pick from (its one place is just gone to), not its last-used one.
        error ? void list.refetch() : void hardRedirect(authUrl("/login?choose=1")));
    },
    /** Signs out of this account only, onto the sign-in form. Revoking it makes the server set the next
     *  account in this browser active, which plain /login would dispatch into: `?add` shows the form
     *  over it instead. `signOutAll` (Better Auth's signOut, every account) when this session has no
     *  multi-session cookie (signed in before the plugin) or is an impersonation. */
    signOut: async (signOutAll: () => Promise<unknown>) => {
      const current = all.find((d) => d.user.id === userId);
      if (current && !impersonating) await ms.revoke({ sessionToken: current.session.token });
      else await signOutAll();
      void hardRedirect(authUrl("/login?add=1"));
    },
  };
}
