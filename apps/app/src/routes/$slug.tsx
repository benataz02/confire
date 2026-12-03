import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ORPCError } from "@orpc/client";
import { meQuery, orpc } from "../orpc.ts";
import { authUrl, guardRedirect, isSlug, loginUrl } from "@confire/ui/host.ts";
import { AppShell } from "../shell/AppShell.tsx";
import { InactivePage } from "../features/license/InactivePage.tsx";

// The workspace `/<slug>/…`, and the app shell for every signed-in page. The sign-in pages are static
// routes, which outrank this one; the bare origin is `index.tsx`. A link carries `slug` over from the
// current params and never changes it: another workspace is always a hardRedirect.
export const Route = createFileRoute("/$slug")({
  beforeLoad: async ({ context, params, preload }) => {
    // A reserved name is never a workspace (and the oRPC link sends no x-tenant for one).
    if (!isSlug(params.slug)) throw redirect({ to: "/login" });

    // One call covers signed-in, member-of-this-workspace, and role.
    // beforeLoad re-runs on every navigation, so it's cached — an in-app route change costs
    // no network. Retry is off so a rejection bounces immediately.
    // The server re-checks membership on every procedure regardless — this is UX, not the boundary.
    const [me] = await Promise.all([
      context.queryClient
        .ensureQueryData({ ...meQuery, retry: false })
        .catch((e: unknown) => {
          const code = e instanceof ORPCError ? e.code : undefined;
          // Auth lives on the sign-in host. FORBIDDEN means this workspace isn't theirs (a customer
          // of it, say), so the dispatcher sends them to a place that is — it only ever picks a
          // workspace they are a member of, which is what keeps this from ping-ponging. Anything else
          // (a 500, a dead server) is a real failure: let it hit the error boundary rather than loop.
          if (code === "UNAUTHORIZED") return loginUrl();
          if (code === "FORBIDDEN") return authUrl("/login");
          throw e;
        }),
      // Beside it, not after: whether the ShellBar's assistant toggle is on, so the shell's first
      // frame has it. A failure only leaves the toggle to the shell's own read; no retry, so a
      // refused `me` (redirected above) is not held up by this one's retries.
      context.queryClient.ensureQueryData({ ...orpc.assistant.status.queryOptions(), retry: false }).catch(() => {}),
    ]);
    if (typeof me === "string") return guardRedirect(me, preload);
    return { me };
  },
  component: Workspace,
});

// A workspace that is not active gets one page, not the shell: its procedures refuse (licensing spec §5.2).
function Workspace() {
  const me = useQuery(meQuery).data;
  return me && !me.license.active ? <InactivePage /> : <AppShell />;
}
