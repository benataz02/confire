import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "../auth-client.ts";
import { AuthCard, AuthHead, AuthTile } from "@confire/ui/auth/AuthLayout.tsx";
import { PortalAuthLayout } from "../shell/AuthChrome.tsx";
import { useI18n } from "../i18n.ts";
import { hardRedirect, loginUrl } from "@confire/ui/host.ts";
import { portalMe } from "../shell/guards.ts";

// The supplier has no Portal license (licensing spec §5.2): every portal page lands here, with the way out.
export const Route = createFileRoute("/$slug_/unavailable")({
  beforeLoad: async ({ context, params, preload }) => {
    const me = await portalMe(context.queryClient, params.slug, preload);
    if (me.available) throw redirect({ to: "/$slug", params });
    return { me };
  },
  component: Unavailable,
});

function Unavailable() {
  const { me } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const i18n = useI18n();

  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    void hardRedirect(loginUrl());
  };

  return (
    <PortalAuthLayout tenant={me.tenant}>
      <AuthHead title={i18n.getText("PORTAL_UNAVAILABLE")} />
      <AuthCard center>
        <AuthTile icon="locked" tone="ai" />
        <p className="note">
          <a href="#" onClick={(e) => { e.preventDefault(); void signOut(); }}>{i18n.getText("PORTAL_SIGN_OUT")}</a>
        </p>
      </AuthCard>
    </PortalAuthLayout>
  );
}
