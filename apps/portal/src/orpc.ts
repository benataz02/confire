import { createORPCClient } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import type { PortalRouter } from "@confire/server/portal-router";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { notificationsApi } from "@confire/ui/notifications/api.ts";
import { rpcLink } from "@confire/ui/client.ts";

// The supplier is the page's path segment, sent as x-tenant on every call.
export const client: RouterClient<PortalRouter> = createORPCClient(rpcLink({ tenantHeaders: true }));
export const orpc = createTanstackQueryUtils(client);
/** The bell's and the Notifications page's data source (@confire/ui/notifications). */
export const notifications = notificationsApi(client.notifications);

/** Who am I on this supplier's portal — primed by `$slug`'s beforeLoad, cached for the page
 *  session like the internal app's `me`. The server re-checks on every procedure regardless. */
export const meQuery = orpc.me.queryOptions({ staleTime: Infinity, retry: false });

/** Every supplier this user has a seat at — the shell's "Switch supplier". Uncached: a seat can
 *  appear between two visits. */
export const lobbyQuery = orpc.lobby.queryOptions({ staleTime: 0, retry: false });

export type Me = Awaited<ReturnType<typeof client.me>>;
