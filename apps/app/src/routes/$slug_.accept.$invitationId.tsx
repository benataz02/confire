import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BusyIndicator, MessageStrip } from "@ui5/webcomponents-react";
import { AuthCard, AuthChip, AuthHead, initials } from "@confire/ui/auth/AuthLayout.tsx";
import { authUrl, hardRedirect, tenantUrl } from "@confire/ui/host.ts";
import { invitationGate } from "@confire/ui/auth/invitation.ts";
import { authClient, sessionQuery } from "../auth-client.ts";
import { AuthLayout } from "../features/auth/AuthLayout.tsx";
import { useI18n } from "../i18n.ts";
import { client, orpc } from "../orpc.ts";

// A staff invitation's link (staff-invitations.tsx): `app.<domain>/<slug>/accept/<id>`, outside the
// `$slug` shell, whose guard refuses anyone not yet staff. Signed out or as someone else, it goes to
// sign-up or sign-in as the invitee and back here (invitationGate). The server checks everything
// again on accept; this page only says what joining means, or why it can't.
export const Route = createFileRoute("/$slug_/accept/$invitationId")({
  beforeLoad: async ({ context, params, preload }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery);
    const invitee = await client.invitations.invitee({ id: params.invitationId }).catch(() => null);
    await invitationGate(authClient.multiSession, session?.user.email, invitee, preload);
    return { email: session!.user.email };
  },
  component: Accept,
});

function Accept() {
  const { invitationId, slug } = Route.useParams();
  const { email } = Route.useRouteContext();
  const i18n = useI18n();
  const qc = useQueryClient();
  const inv = useQuery(orpc.invitations.get.queryOptions({ input: { id: invitationId }, retry: false }));
  // Another tenant is always a full page load: the query cache never holds two.
  const accept = useMutation(orpc.invitations.accept.mutationOptions({ onSuccess: (r) => void hardRedirect(tenantUrl(r.slug)) }));

  // Signed in with the wrong address: out, and back to this link with another one.
  const switchAccount = async () => {
    await authClient.signOut();
    qc.clear();
    void hardRedirect(window.location.href);
  };
  const signedInAs = (
    <p className="note">
      {i18n.getText("SHELL_AUTH_SIGNED_IN_AS", email)}{" "}
      <a href="#" onClick={(e) => { e.preventDefault(); void switchAccount(); }}>{i18n.getText("ACCESS_JOIN_OTHER_ACCOUNT")}</a>
    </p>
  );

  if (inv.isPending) {
    return (
      <AuthLayout>
        <AuthCard center><BusyIndicator active /></AuthCard>
      </AuthLayout>
    );
  }
  if (inv.error) {
    return (
      <AuthLayout>
        <AuthHead title={i18n.getText("ACCESS_JOIN_UNUSABLE")} />
        <AuthCard>
          <MessageStrip design="Negative" hideCloseButton>{inv.error.message}</MessageStrip>
          <a className="btn btn--quiet" href={authUrl("/login")}>{i18n.getText("ACCESS_JOIN_CONTINUE")}</a>
        </AuthCard>
        {signedInAs}
      </AuthLayout>
    );
  }

  const d = inv.data;
  const role = i18n.getText(d.role === "admin" ? "ACCESS_ROLE_ADMIN" : "ACCESS_ROLE_MEMBER");
  return (
    <AuthLayout>
      <AuthHead
        title={i18n.getText("ACCESS_JOIN_TITLE", d.workspace)}
        lead={d.inviterName ? i18n.getText("ACCESS_JOIN_LEAD", d.inviterName) : undefined}
      />
      <AuthCard onSubmit={() => accept.mutate({ id: d.id })}>
        {accept.error ? <MessageStrip design="Negative" hideCloseButton>{accept.error.message}</MessageStrip> : null}
        <div className="who">
          <span className="avatar" aria-hidden="true">{initials(d.workspace)}</span>
          <b>{d.workspace}</b>
          <AuthChip tone="info">{role}</AuthChip>
        </div>
        <button type="submit" className="btn btn--primary" disabled={accept.isPending}>
          {accept.isPending ? i18n.getText("ACCESS_JOINING") : i18n.getText("ACCESS_JOIN_ACCEPT")}
        </button>
      </AuthCard>
      {signedInAs}
    </AuthLayout>
  );
}
