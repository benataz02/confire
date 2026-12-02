import { createORPCClient } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import type { AdminRouter } from "@confire/server/admin-router";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { rpcLink } from "@confire/ui/client.ts";

// Same-origin with the admin listener. No tenant headers: the panel has no tenant.
export const client: RouterClient<AdminRouter> = createORPCClient(rpcLink({ tenantHeaders: false }));
export const orpc = createTanstackQueryUtils(client);

/** Who is at the panel, and why not (the root's gate). Cached for the page session. */
export const meQuery = orpc.me.queryOptions({ staleTime: Infinity, retry: false });
