import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BusyIndicator, MessageStrip } from "@ui5/webcomponents-react";
import { AuthCard, AuthHead, AuthTile } from "@confire/ui/auth/AuthLayout.tsx";
import { authUrl, currentSlug, guardRedirect } from "@confire/ui/host.ts";
import { authClient, sessionQuery } from "../auth-client.ts";
import { AuthLayout } from "../features/auth/AuthLayout.tsx";
import { useI18n } from "../i18n.ts";
import { orpc } from "../orpc.ts";

// MCP's account step (assistant spec §4.10): every authorization with a live session lands here first
// (selectAccount in auth.ts), so reconnecting an AI can switch accounts. "Continue" is Better Auth's
// /oauth2/continue (selected), which goes on to the consent page or, consent already given, back to
// the client. "Use another account" signs out and opens the sign-in page with the same signed query,
// whose sign-in resumes the authorization. oauthProviderClient adds that query to both calls.
export const Route = createFileRoute("/oauth/account")({
  beforeLoad: async ({ context, location, preload }) => {
    if (currentSlug()) return guardRedirect(authUrl(`/oauth/account${location.searchStr}`), preload);
    const data = await context.queryClient.ensureQueryData(sessionQuery);
    if (!data?.session) throw redirect({ href: `/login${location.searchStr}` });
  },
  component: Account,
});

function Account() {
  const i18n = useI18n();
  const query = window.location.search.slice(1);
  const ask = useQuery({ ...orpc.sap.oauthConsent.queryOptions({ input: { query } }), retry: false });
  const go = useMutation({
    mutationFn: async () => {
      const res = await authClient.$fetch<{ url?: string }>("/oauth2/continue", { method: "POST", body: { selected: true } });
      if (res.error) throw new Error(res.error.message ?? i18n.getText("SHELL_OAUTH_INVALID"));
      if (res.data?.url) window.location.assign(res.data.url);
    },
  });
  // The session cookie is the browser's one sign-in, so this signs the staff app out too.
  const other = useMutation({
    mutationFn: async () => {
      await authClient.signOut();
      window.location.assign(`/login?${query}`);
    },
  });

  if (ask.isPending) return <AuthLayout><BusyIndicator active /></AuthLayout>;
  if (ask.error || !ask.data) {
    return (
      <AuthLayout>
        <AuthHead title={i18n.getText("SHELL_OAUTH_INVALID_TITLE")} />
        <AuthCard center>
          <AuthTile icon="error" tone="negative" />
          <p className="text">{i18n.getText("SHELL_OAUTH_INVALID")}</p>
        </AuthCard>
      </AuthLayout>
    );
  }
  const { client, workspace, email } = ask.data;
  const busy = go.isPending || other.isPending;
  return (
    <AuthLayout>
      <AuthHead title={i18n.getText("SHELL_OAUTH_ACCOUNT_TITLE", client.name)} lead={i18n.getText("SHELL_AUTH_SIGNED_IN_AS", email)} />
      <AuthCard>
        <AuthTile icon="person-placeholder" />
        {go.error ? <MessageStrip design="Negative" hideCloseButton>{go.error.message}</MessageStrip> : null}
        {workspace ? (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => go.mutate()}>
            {i18n.getText("SHELL_OAUTH_CONTINUE_AS", email)}
          </button>
        ) : <p className="text">{i18n.getText("SHELL_OAUTH_NO_WORKSPACE")}</p>}
        <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => other.mutate()}>
          {i18n.getText("SHELL_OAUTH_OTHER_ACCOUNT")}
        </button>
      </AuthCard>
    </AuthLayout>
  );
}
