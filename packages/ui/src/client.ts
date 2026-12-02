import { onError, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { QueryCache, QueryClient, type MutationCache } from "@tanstack/react-query";
import { connectionErrorBox } from "./feedback/confirm.ts";
import { callHeaders, hardRedirect, loginUrl } from "./host.ts";

// The client bootstrap the staff app, the portal and the admin panel share: one error rule, one link.

/** SAP or Confire out of reach is one error box for the whole page; any other failure is the page's.
 *  A signed-out call is not retried: the link has already sent the browser to sign in. */
export function createQueryClient(mutationCache?: MutationCache): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({ onError: (err) => void connectionErrorBox(err) }),
    mutationCache,
    defaultOptions: {
      queries: { retry: (n, err) => !(err instanceof ORPCError && err.code === "UNAUTHORIZED") && n < 3 },
    },
  });
}

/** `/rpc` on the page's own origin (dev proxy / prod static), so the session cookie rides along. No
 *  `origin`: the URL stays relative and fetch resolves it at call time, and `headers` is a function,
 *  so importing this never touches `window`. `tenantHeaders`: the path's workspace as x-tenant plus
 *  the UI language the server answers in (callHeaders); off for the admin panel, which has no tenant
 *  (a path segment like `workspaces` would go out as x-tenant). */
export const rpcLink = ({ tenantHeaders }: { tenantHeaders: boolean }) => new RPCLink({
  url: "/rpc",
  headers: tenantHeaders ? callHeaders : undefined,
  interceptors: [
    onError((error) => {
      if (error instanceof ORPCError && error.code === "UNAUTHORIZED") void hardRedirect(loginUrl());
    }),
  ],
});
