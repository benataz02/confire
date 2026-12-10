import { notFound } from "@tanstack/react-router";
import { authUrl, guardRedirect } from "../host.ts";
import type { MultiSession } from "../shell/accounts.ts";

/** An invitation's `invitee` procedure (staff's and the portal's): the invited address, or null when
 *  the invitation is no longer open. */
type Invitee = { email: string; hasAccount: boolean } | null;

/** The invitation links' beforeLoad (staff `/$slug/accept`, the portal's accept and new-client form):
 *  the link prevails over whoever is signed in here. Returns to stay on it as the invitee. Signed in as
 *  someone else, the invitee's own account is made active when this browser has it (the link loads
 *  again), else they sign up or in with the address filled in, `add` keeping the other account signed
 *  in beside them, and come back here. An invitation no longer open stays: the page says why. */
export async function invitationGate(ms: MultiSession, signedIn: string | undefined, invitee: Invitee, preload: boolean) {
  if (signedIn && (!invitee || invitee.email.toLowerCase() === signedIn.toLowerCase())) return;
  if (preload) throw notFound(); // setActive below is no hover's business
  const here = window.location.href;
  if (signedIn && invitee) {
    const { data } = await ms.listDeviceSessions();
    const theirs = data?.find((d) => d.user.email.toLowerCase() === invitee.email.toLowerCase());
    if (theirs && !(await ms.setActive({ sessionToken: theirs.session.token })).error) return guardRedirect(here, false);
  }
  const q = new URLSearchParams({ redirect: here });
  if (invitee) q.set("email", invitee.email);
  if (signedIn) q.set("add", "1");
  return guardRedirect(authUrl(`/${invitee?.hasAccount === false ? "signup" : "login"}?${q}`), false);
}
