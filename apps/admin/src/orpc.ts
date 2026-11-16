import { createORPCClient, onError, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { AdminRouter } from "@confire/server/admin-router";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { hardRedirect, loginUrl } from "@confire/ui/host.ts";

// Same-origin with the admin listener (dev proxy / prod static), so the session cookie rides along. No
// callHeaders: the panel has no tenant, and a path segment like `workspaces` would go out as x-tenant.
const link = new RPCLink({
  url: "/rpc",
  interceptors: [
    onError((error) => {
      if (error instanceof ORPCError && error.code === "UNAUTHORIZED") void hardRedirect(loginUrl());
    }),
  ],
});
export const client: RouterClient<AdminRouter> = createORPCClient(link);
export const orpc = createTanstackQueryUtils(client);

/** Who is at the panel, and why not (the root's gate). Cached for the page session. */
export const meQuery = orpc.me.queryOptions({ staleTime: Infinity, retry: false });
export type Me = Awaited<ReturnType<typeof client.me>>;
