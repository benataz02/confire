import { useQuery } from "@tanstack/react-query";
import { createORPCClient, onError, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "@confire/server/router";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { notificationsApi } from "@confire/ui/notifications/api.ts";
import type { SapAccess } from "@confire/db/sap-access";
import { callHeaders, hardRedirect, loginUrl } from "@confire/ui/host.ts";

// Same-origin (dev proxy / prod static) → cookies ride along automatically. The workspace is the
// page's path segment, sent as x-tenant on every call (none on the sign-in pages) beside the UI
// language the server answers in (callHeaders). No `origin`: the URL stays relative and fetch
// resolves it at call time, and `headers` is a function, so the module never touches `window` at
// import time — the pure helpers that sit next to a hook (views.ts, metadata.ts, the CFL modules)
// stay importable from `bun test`.
const link = new RPCLink({
  url: "/rpc",
  headers: callHeaders,
  interceptors: [
    onError((error) => {
      if (error instanceof ORPCError && error.code === "UNAUTHORIZED") void hardRedirect(loginUrl());
    }),
  ],
});
export const client: RouterClient<AppRouter> = createORPCClient(link);
export const orpc = createTanstackQueryUtils(client);
/** The bell's and the Notifications page's data source (@confire/ui/notifications). */
export const notifications = notificationsApi(client.notifications);

/**
 * Identity in the workspace in the path: session + membership + role in one call.
 * `$slug`'s beforeLoad primes it and re-runs on every navigation, so it is cached for the
 * page session — see the note there about why the role is deliberately not revalidated.
 */
export const meQuery = orpc.me.queryOptions({ staleTime: Infinity });

/**
 * The sign-in dispatcher's answer: the user's workspace (null = no company yet; does it still need an
 * agent?) and every supplier portal they have a seat at, each with its URL. Uncached on purpose — a
 * company, an agent row or a seat can appear between visits, and a cached answer would send the user
 * back to a step they already finished.
 */
export const lobbyQuery = orpc.sap.lobby.queryOptions({ staleTime: 0, retry: false });

/**
 * The tenant's B1 local currency, for every money figure in the app. It rides on `me` rather than
 * having a query of its own because B1 gives no way to change a company's local currency once the
 * database exists — so the right staleTime is the Infinity `meQuery` already has, and the right
 * number of fetches is the zero extra this costs.
 *
 * undefined = SAP has never been reachable for this tenant. money() then renders a bare number.
 */
export function useCurrency(): string | undefined {
  return useQuery(meQuery).data?.currency ?? undefined;
}

/** The caller's SAP access (`me.sap`): what the pages hide. The server refuses regardless. */
export function useSapAccess(): SapAccess | undefined {
  return useQuery(meQuery).data?.sap;
}

/** admin/owner: the model builder, portal invitations, and Settings besides Notifications.
 *  Hides those links only — the server's adminProcedure is the boundary. `/b1` is every staff member's. */
export function useIsAdmin(): boolean {
  const role = useQuery(meQuery).data?.role;
  return role === "admin" || role === "owner";
}
