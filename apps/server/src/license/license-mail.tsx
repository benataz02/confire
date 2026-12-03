import type { Addon } from "@confire/db/license";
import { Action, CONFIRE, Fine, H1, Layout, P } from "../platform/mail/layout.tsx";
import type { Mail } from "../platform/mail/mailer.ts";

// Licensing mail (spec 2026-12-03 §5.5), Confire's own and in English (CLAUDE.md, Mail): the grantee's
// invitation, and the admins' "now on".

type GrantProps = { url: string };
const GRANT_SUBJECT = "You can set up Confire now";

function GrantMail({ url }: GrantProps) {
  return (
    <Layout brand={CONFIRE} preview={GRANT_SUBJECT}>
      <H1>{GRANT_SUBJECT}</H1>
      <P>Your Confire workspace is ready to be set up. Sign in, or create your account with this email address, and name your company.</P>
      <Action brand={CONFIRE} href={url}>Set up Confire</Action>
      <Fine>Or open this link: {url}</Fine>
    </Layout>
  );
}

export const grantMail = (p: GrantProps & { to: string }): Mail => ({
  to: p.to, subject: GRANT_SUBJECT, fromName: CONFIRE.name, body: <GrantMail url={p.url} />,
});

type LicenseOnProps = { license: "active" | Addon; workspace: string; url: string };
const ADDON_NAME: Record<Addon, string> = { configurator: "Configurator", portal: "Portal" };
const onSubject = (l: LicenseOnProps["license"]) => (l === "active" ? "Your workspace is active again" : `${ADDON_NAME[l]} is now on`);

function LicenseOnMail({ license, workspace, url }: LicenseOnProps) {
  return (
    <Layout brand={CONFIRE} preview={onSubject(license)}>
      <H1>{onSubject(license)}</H1>
      <P>{license === "active"
        ? `Confire switched ${workspace} back on: everyone can sign in and work again.`
        : `Confire switched ${ADDON_NAME[license]} on for ${workspace}.`}</P>
      <Action brand={CONFIRE} href={url}>Open Confire</Action>
      <Fine>Or open this link: {url}</Fine>
    </Layout>
  );
}

export const licenseOnMail = (p: LicenseOnProps & { to: string }): Mail => ({
  to: p.to, subject: onSubject(p.license), fromName: CONFIRE.name, body: <LicenseOnMail {...p} />,
});

// An admin asked for a demo of an add-on (spec §5.5): to Confire's operators, who answer with Reply.
type UpsellProps = {
  addon: Addon; workspace: string; slug: string; band: string; staff: number; licenses: string; requester: { name: string; email: string }; url: string;
};
export const upsellSubject = (p: Pick<UpsellProps, "addon" | "workspace" | "requester">) => `[upsell] ${ADDON_NAME[p.addon]}: ${p.workspace} (${p.requester.name})`;

function UpsellRequestMail(p: UpsellProps) {
  const rows: [string, string][] = [
    ["Workspace", p.workspace], ["Slug", p.slug], ["Band", p.band.toUpperCase()], ["Staff", String(p.staff)], ["Licenses", p.licenses],
    ["Requested by", `${p.requester.name} <${p.requester.email}>`],
  ];
  return (
    <Layout brand={CONFIRE} preview={upsellSubject(p)} replyable>
      <H1>{ADDON_NAME[p.addon]} demo requested</H1>
      {rows.map(([k, v]) => <P key={k}><b>{k}:</b> {v}</P>)}
      <Action brand={CONFIRE} href={p.url}>Open in the admin panel</Action>
      <Fine>Or open this link: {p.url}</Fine>
    </Layout>
  );
}

export const upsellRequestMail = (p: UpsellProps & { to: string }): Mail => ({
  to: p.to, subject: upsellSubject(p), fromName: CONFIRE.name, replyTo: p.requester.email, body: <UpsellRequestMail {...p} />,
});
