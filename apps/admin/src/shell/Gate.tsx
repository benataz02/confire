import type { ReactNode } from "react";
import { AuthCard, AuthHead, AuthLayout } from "@confire/ui/auth/AuthLayout.tsx";
import { toast } from "@confire/ui/feedback/toast.ts";
import { authUrl, hardRedirect, loginUrl } from "@confire/ui/host.ts";
import { authClient } from "../auth-client.ts";

// What the panel shows a session that may not use it (auth.ts operatorDenial, spec §5.2), in the
// sign-in pages' frame.

function Frame({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <AuthLayout brand={<span className="brand"><img src="/confire-logo.png" alt="" /><span>Confire admin</span></span>} foot={<span>Confire</span>}>
      <AuthHead title={title} lead={lead} />
      <AuthCard center>{children}</AuthCard>
    </AuthLayout>
  );
}

/** An operator signed in some other way. Signed in, the sign-in page would follow its redirect straight
 *  back here, so this signs out first; the sign-in page then comes back with the Google session. */
export function GoogleRequired() {
  const go = async () => {
    await authClient.signOut();
    void hardRedirect(loginUrl());
  };
  return (
    <Frame title="Sign in with Google Workspace."
      lead="The admin panel opens only for a Google Workspace sign-in on your own domain: its 2-Step Verification is the panel's second factor.">
      <button type="button" className="btn btn--primary" onClick={() => void go()}>Sign out and continue with Google</button>
    </Frame>
  );
}

/** The operator is still signed in as a user — Sign in as may have left them on a page with no strip
 *  (onboarding, Where to?, a portal page before a seat). Back to admin restores their own session;
 *  signing out here would leave it alive in its admin_session cookie. */
export function Impersonating({ name }: { name: string }) {
  const back = async () => {
    const { error } = await authClient.admin.stopImpersonating();
    if (error) return toast(error.message ?? "Could not return to your own session");
    window.location.reload();
  };
  return (
    <Frame title={`Signed in as ${name}.`} lead="You are still signed in as this user. Go back to your own session to use the panel.">
      <button type="button" className="btn btn--primary" onClick={() => void back()}>Back to admin</button>
    </Frame>
  );
}

/** Anyone else: not an operator, or banned. */
export function NotOperator() {
  const signOut = async () => {
    await authClient.signOut();
    void hardRedirect(authUrl("/login"));
  };
  return (
    <Frame title="This panel is for Confire's operators." lead="Your account cannot open it. Your own workspace is on the sign-in page.">
      <button type="button" className="btn btn--quiet" onClick={() => void signOut()}>Sign out</button>
    </Frame>
  );
}
