import { Action, CONFIRE, Fine, H1, Layout, P, type Brand } from "./mail/layout.tsx";
import { sendMailInBackground } from "./mail/mailer.ts";

// Account mail (spec §12 "fixed", not configurable): verification and password reset. One typed
// props object per template (spec §17), so a future designer can list exactly these variables.

export type AuthMailProps = { brand: Brand; name: string; url: string };

export function VerifyEmail({ brand, name, url }: AuthMailProps) {
  return (
    <Layout brand={brand} preview={`Confirm your email address for ${brand.name}`}>
      <H1>Confirm your email address</H1>
      <P>Hi {name},</P>
      <P>Confirm that this is your email address to finish setting up your {brand.name} account.</P>
      <Action brand={brand} href={url}>Confirm email address</Action>
      <Fine>Or open this link: {url}</Fine>
      <Fine>If you didn't create an account, you can ignore this email.</Fine>
    </Layout>
  );
}

function ResetPassword({ brand, name, url }: AuthMailProps) {
  return (
    <Layout brand={brand} preview={`Reset your ${brand.name} password`}>
      <H1>Reset your password</H1>
      <P>Hi {name},</P>
      <P>Someone asked to reset the password for your account. The link works once, for one hour.</P>
      <Action brand={brand} href={url}>Choose a new password</Action>
      <Fine>Or open this link: {url}</Fine>
      <Fine>If it wasn't you, ignore this email: your password stays as it is.</Fine>
    </Layout>
  );
}

/** The new address's link of an email change (Better Auth sends it through sendVerificationEmail). */
function VerifyNewEmail({ brand, name, url }: AuthMailProps) {
  return (
    <Layout brand={brand} preview={`Confirm your new email address for ${brand.name}`}>
      <H1>Confirm your new email address</H1>
      <P>Hi {name},</P>
      <P>Confirm this address to make it the one you sign in to {brand.name} with.</P>
      <Action brand={brand} href={url}>Confirm email address</Action>
      <Fine>Or open this link: {url}</Fine>
      <Fine>If you didn't ask for this, ignore this email: nothing changes.</Fine>
    </Layout>
  );
}

/** To the current address, before anything goes to the new one. */
function ApproveEmailChange({ brand, name, url, newEmail }: AuthMailProps & { newEmail: string }) {
  return (
    <Layout brand={brand} preview={`Approve your new email address for ${brand.name}`}>
      <H1>Approve your new email address</H1>
      <P>Hi {name},</P>
      <P>Someone asked to change your {brand.name} account's email address to {newEmail}. Approve it, and we'll send a link to that address to confirm it.</P>
      <Action brand={brand} href={url}>Approve the change</Action>
      <Fine>Or open this link: {url}</Fine>
      <Fine>If it wasn't you, ignore this email: your address stays as it is.</Fine>
    </Layout>
  );
}

/** An email change's verification token names the new address (`updateTo`); a sign-up's does not. */
const isEmailChange = (token: string): boolean => {
  try {
    return !!JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")).updateTo;
  } catch {
    return false;
  }
};

type User = { name: string; email: string };

/**
 * The two Better Auth senders, always in Confire's colours: the sign-in host serves every tenant, so
 * there is no supplier to brand them with. Both return at once: a send is never awaited by the
 * endpoint, so the response time of sign-up or reset-request cannot tell anyone whether an address
 * has an account.
 */
export function authMail() {
  const send = (subject: string, Template: typeof VerifyEmail) => async ({ user, url }: { user: User; url: string }) => {
    sendMailInBackground({ to: user.email, subject, fromName: CONFIRE.name, body: <Template brand={CONFIRE} name={user.name} url={url} /> });
  };
  const verify = send("Verify your email address", VerifyEmail);
  const verifyNew = send("Confirm your new email address", VerifyNewEmail);
  return {
    sendVerificationEmail: async (d: { user: User; url: string; token: string }) => (isEmailChange(d.token) ? verifyNew : verify)(d),
    sendResetPassword: send("Reset your password", ResetPassword),
    sendChangeEmailConfirmation: async ({ user, newEmail, url }: { user: User; newEmail: string; url: string }) => {
      sendMailInBackground({
        to: user.email, subject: "Approve your new email address", fromName: CONFIRE.name,
        body: <ApproveEmailChange brand={CONFIRE} name={user.name} url={url} newEmail={newEmail} />,
      });
    },
  };
}

export type StaffInvitationProps = { brand: Brand; inviterName: string; workspace: string; role: "admin" | "member"; url: string; expiresAt: Date };

/** A workspace's owner invites someone onto its staff (staff-invitations.tsx): Confire's mail, English. */
export function StaffInvitation({ brand, inviterName, workspace, role, url, expiresAt }: StaffInvitationProps) {
  const until = expiresAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  return (
    <Layout brand={brand} preview={`${inviterName} invited you to ${workspace} on ${brand.name}`}>
      <H1>Join {workspace} on {brand.name}</H1>
      <P>{inviterName} invited you to work in {workspace}'s {brand.name} workspace as {role === "admin" ? "an admin" : "a member"}.</P>
      <Action brand={brand} href={url}>Accept the invitation</Action>
      <Fine>Or open this link: {url}</Fine>
      <Fine>The invitation is valid until {until}. If you weren't expecting it, you can ignore this email.</Fine>
    </Layout>
  );
}
