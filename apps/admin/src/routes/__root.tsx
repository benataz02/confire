import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { ORPCError } from "@orpc/client";
import { guardRedirect, loginUrl } from "@confire/ui/host.ts";
import { meQuery } from "../orpc.ts";
import { AdminShell } from "../components/AdminShell.tsx";
import { GoogleRequired, Impersonating, NotOperator } from "../components/Gate.tsx";

export interface RouterContext {
  queryClient: QueryClient;
}

// The gate for every page (spec §5.2): signed out → the sign-in host, back here after; signed in but
// denied → why (UX only: every procedure and the admin plugin check again).
export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ context, preload }) => {
    const me = await context.queryClient.ensureQueryData(meQuery).catch((e: unknown) => {
      if (e instanceof ORPCError && e.code === "UNAUTHORIZED") return null;
      throw e;
    });
    if (!me) return guardRedirect(loginUrl(), preload);
    return { me };
  },
  component: Root,
});

function Root() {
  const { me } = Route.useRouteContext();
  if (me.denial === "impersonating") return <Impersonating name={me.as} />;
  if (me.denial === "google") return <GoogleRequired />;
  if (me.denial === "forbidden") return <NotOperator />;
  return <AdminShell><Outlet /></AdminShell>;
}
