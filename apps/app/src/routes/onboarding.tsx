import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon, MessageStrip } from "@ui5/webcomponents-react";
import { AuthCard, AuthChip, AuthField, AuthHead, AuthSteps } from "@confire/ui/auth/AuthLayout.tsx";
import { formatLocale } from "@confire/ui/format/format.ts";
import { authClient, sessionQuery } from "../auth-client.ts";
import { AuthLayout } from "../features/auth/AuthLayout.tsx";
import { DOWNLOAD, useExpired } from "../features/b1/PairingCode.tsx";
import { lobbyQuery, orpc } from "../orpc.ts";
import { authUrl, currentSlug, guardRedirect, hardRedirect, isReserved, siteUrl, tenantUrl } from "@confire/ui/host.ts";
import { useLanguage } from "@confire/ui/i18n.ts";
import { useI18n } from "../i18n.ts";

export const Route = createFileRoute("/onboarding")({
  // Outside any workspace. A user with a company and an agent row belongs *in* the tenant;
  // a company without sap_connection stays here on the agent step.
  beforeLoad: async ({ context, preload }) => {
    if (currentSlug()) return guardRedirect(authUrl("/onboarding"), preload);
    const data = await context.queryClient.ensureQueryData(sessionQuery);
    if (!data?.session) throw redirect({ to: "/login" });
    const { workspace, canCreate } = await context.queryClient.fetchQuery(lobbyQuery);
    // Creating a workspace needs an operator's grant (licensing spec §5.2): without one, the invitation card.
    if (!workspace) return { agentSetupSlug: null as string | null, resume: "company" as const, canCreate };
    // A half-finished setup resumes where it stopped: billing details, then the SAP agent.
    if (workspace.needsBilling) return { agentSetupSlug: workspace.slug, resume: "billing" as const, canCreate };
    if (workspace.needsAgent) return { agentSetupSlug: workspace.slug, resume: "agent" as const, canCreate };
    return guardRedirect(workspace.url, preload);
  },
  component: Onboarding,
});

const sanitizeSlug = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 31);
/** Clean a company name into a slug candidate (no random suffix — it's the permanent URL). */
const toSlug = (name: string) =>
  name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 30);
const SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;

function Onboarding() {
  const i18n = useI18n();
  const { agentSetupSlug, resume, canCreate: granted } = Route.useRouteContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<"company" | "billing" | "agent">(resume);
  const [company, setCompany] = useState("");
  const [slug, setSlug] = useState(agentSetupSlug ?? "");
  const [slugEdited, setSlugEdited] = useState(false);

  const onCompany = (v: string) => {
    setCompany(v);
    if (!slugEdited) setSlug(toSlug(v));
  };

  const slugValid = SLUG_RE.test(slug) && !isReserved(slug);

  // Live availability. ponytail: treat any error as "unavailable" — Better Auth's checkSlug
  // returns ok when free and a 4xx when taken; that's the only signal we need here.
  const avail = useQuery({
    queryKey: ["slug-check", slug],
    enabled: step === "company" && slugValid,
    queryFn: async () => !(await authClient.organization.checkSlug({ slug })).error,
  });
  const available = slugValid && avail.data === true;

  // ponytail: no invitation list — nothing in the app sends one, and Better Auth refuses to list
  //           them for an unverified email, which every password account is until a mailer
  //           exists. Add it back with the member-invite UI.

  const create = useMutation({
    mutationFn: async () => {
      const res = await authClient.organization.create({ name: company.trim(), slug });
      if (res.error || !res.data) throw new Error(res.error?.message ?? i18n.getText("SHELL_AUTH_CREATE_FAILED"));
    },
    // A workspace that runs without SAP (Confire's own) has no billing or agent step: straight in.
    onSuccess: async () => {
      const { workspace } = await queryClient.fetchQuery(lobbyQuery);
      if (workspace && !workspace.needsAgent) return void hardRedirect(workspace.url);
      setStep("billing");
    },
  });

  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    navigate({ to: "/login" });
  };

  const busy = create.isPending;
  const error = create.error;
  const canCreate = company.trim().length > 0 && available && !busy;
  const errMsg = error instanceof Error ? error.message : error ? String(error) : null;

  if (step === "billing") return <BillingStep company={company} signOut={signOut} onDone={() => setStep("agent")} />;
  if (step === "agent") return <AgentStep slug={slug} signOut={signOut} />;
  if (!granted) return <InviteOnly signOut={signOut} />;

  const slugChip = slug && !slugValid ? <AuthChip tone="negative" icon="error">{i18n.getText("SHELL_AUTH_SLUG_INVALID")}</AuthChip>
    : slugValid && avail.isFetching ? <AuthChip tone="neutral">{i18n.getText("SHELL_AUTH_SLUG_CHECKING")}</AuthChip>
    : available ? <AuthChip tone="positive" icon="sys-enter-2">{i18n.getText("SHELL_AUTH_SLUG_AVAILABLE")}</AuthChip>
    : slugValid && avail.data === false ? <AuthChip tone="negative" icon="error">{i18n.getText("SHELL_AUTH_SLUG_TAKEN")}</AuthChip>
    : null;

  return (
    <AuthLayout>
      <SetupSteps current={0} />
      <AuthHead title={i18n.getText("SHELL_AUTH_SETUP_TITLE")} lead={i18n.getText("SHELL_AUTH_SETUP_SUB")} />
      <AuthCard onSubmit={() => canCreate && create.mutate()}>
        {errMsg ? <MessageStrip design="Negative" hideCloseButton>{errMsg}</MessageStrip> : null}
        <AuthField
          label={i18n.getText("SHELL_AUTH_COMPANY_NAME")} name="organization" autoComplete="organization" required
          placeholder="ACME GmbH" value={company} onChange={(e) => onCompany(e.target.value)}
        />
        <AuthField
          label={i18n.getText("SHELL_AUTH_WORKSPACE_URL")} prefix={`${window.location.host}/`} autoComplete="off" spellCheck={false} required
          placeholder={i18n.getText("SHELL_AUTH_SLUG_EXAMPLE")} value={slug}
          onChange={(e) => { setSlugEdited(true); setSlug(sanitizeSlug(e.target.value)); }}
          hint={<><span>{i18n.getText("SHELL_AUTH_SLUG_HINT")}</span>{slugChip}</>}
        />
        <button type="submit" className="btn btn--primary" disabled={!canCreate}>
          {create.isPending ? i18n.getText("SHELL_AUTH_SETTING_UP") : i18n.getText("SHELL_AUTH_CREATE_COMPANY")}
        </button>
      </AuthCard>
      <NotNow signOut={signOut} />
    </AuthLayout>
  );
}

/** No grant, no workspace: Confire is by invitation, the way in is the site's demo form. */
function InviteOnly({ signOut }: { signOut: () => Promise<void> }) {
  const i18n = useI18n();
  const { language } = useLanguage();
  return (
    <AuthLayout>
      <AuthHead title={i18n.getText("ONBOARDING_INVITE_ONLY_TITLE")} lead={i18n.getText("ONBOARDING_INVITE_ONLY_BODY")} />
      <a className="btn btn--primary" href={`${siteUrl("/", language)}#demo`}>{i18n.getText("ONBOARDING_INVITE_ONLY_DEMO")}</a>
      <NotNow signOut={signOut} />
    </AuthLayout>
  );
}

function SetupSteps({ current }: { current: number }) {
  const i18n = useI18n();
  return <AuthSteps steps={[i18n.getText("SHELL_AUTH_STEP_COMPANY"), i18n.getText("BILLING_STEP"), i18n.getText("SHELL_AUTH_STEP_SAP")]} current={current} />;
}

// The only way off this page without an org: browser-back just re-runs the dispatcher (/login),
// which sends a user with no place straight back here.
function NotNow({ signOut }: { signOut: () => Promise<void> }) {
  const i18n = useI18n();
  return (
    <p className="note">
      {i18n.getText("SHELL_AUTH_NOT_NOW")} <a href="/login" onClick={(e) => { e.preventDefault(); void signOut(); }}>{i18n.getText("SHELL_AUTH_SIGN_OUT")}</a>
    </p>
  );
}

const BILLING_FIELDS = [
  { key: "legalName", label: "BILLING_LEGAL_NAME", autoComplete: "organization" },
  { key: "nif", label: "BILLING_NIF", autoComplete: "off" },
  { key: "street", label: "BILLING_STREET", autoComplete: "street-address" },
  { key: "postalCode", label: "BILLING_POSTAL_CODE", autoComplete: "postal-code", inputMode: "numeric" },
  { key: "city", label: "BILLING_CITY", autoComplete: "address-level2" },
  { key: "province", label: "BILLING_PROVINCE", autoComplete: "address-level1" },
  { key: "email", label: "BILLING_EMAIL", autoComplete: "email", type: "email" },
] as const;
type BillingForm = Record<(typeof BILLING_FIELDS)[number]["key"], string>;

/** The company's billing details (admin-panel spec §5.4), between the company and the SAP agent: Confire
 *  invoices the workspace with them. The server's rule names each bad field; nothing is checked twice. */
function BillingStep({ company, signOut, onDone }: { company: string; signOut: () => Promise<void>; onDone: () => void }) {
  const i18n = useI18n();
  const [form, setForm] = useState<BillingForm>({ legalName: company, nif: "", street: "", postalCode: "", city: "", province: "", email: "" });
  const save = useMutation({ ...orpc.billing.saveOnboardingProfile.mutationOptions(), onSuccess: onDone });
  const fields = (save.error as { data?: { fields?: Partial<BillingForm> } } | null)?.data?.fields;
  const ready = BILLING_FIELDS.every((f) => form[f.key].trim()) && !save.isPending;
  return (
    <AuthLayout>
      <SetupSteps current={1} />
      <AuthHead title={i18n.getText("BILLING_TITLE")} lead={i18n.getText("BILLING_SUB")} />
      <AuthCard onSubmit={() => ready && save.mutate(form)}>
        {save.error && !fields ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
        {BILLING_FIELDS.map(({ key, label, ...input }) => (
          <AuthField key={key} label={i18n.getText(label)} name={key} required {...input} value={form[key]}
            error={fields?.[key] ? i18n.getText(`BILLING_ERR_${fields[key]}`) : null}
            onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
        ))}
        <button type="submit" className="btn btn--primary" disabled={!ready}>
          {i18n.getText(save.isPending ? "BILLING_SAVING" : "BILLING_CONTINUE")}
        </button>
      </AuthCard>
      <NotNow signOut={signOut} />
    </AuthLayout>
  );
}

/** Pair the SAP server (spec 2026-10-21 §3): a code on arrival, then wait. The row existing proves
 *  nothing — the page moves on only once SAP answers through the agent. */
function AgentStep({ slug, signOut }: { slug: string; signOut: () => Promise<void> }) {
  const i18n = useI18n();
  const code = useMutation(orpc.sap.onboardingPairingCode.mutationOptions());
  const issue = code.mutate;
  useEffect(() => issue(undefined), [issue]);
  const status = useQuery({ ...orpc.sap.onboardingAgentStatus.queryOptions(), refetchInterval: 3000 });
  const connected = status.data?.connected === true;
  useEffect(() => { if (connected) hardRedirect(tenantUrl(slug)); }, [connected, slug]);
  const expired = useExpired(code.data ?? null);
  // The SAP server is another machine: a copy is for a remote desktop's shared clipboard.
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(DOWNLOAD).then(() => setCopied(true));

  return (
    <AuthLayout wide>
      <SetupSteps current={2} />
      <AuthHead title={i18n.getText("SHELL_AUTH_CONNECT_TITLE")} lead={i18n.getText("SHELL_AUTH_CONNECT_SUB")} />
      <AuthCard>
        {code.error ? <MessageStrip design="Negative" hideCloseButton>{code.error.message}</MessageStrip> : null}
        {/* A paired agent whose SAP refuses it: say why rather than wait forever. */}
        {status.data?.paired && status.data.error ? <MessageStrip design="Critical" hideCloseButton>{status.data.error}</MessageStrip> : null}
        <ol className="numbered">
          <li>
            <div>
              <b>{i18n.getText("ADMIN_PAIR_DOWNLOAD")}</b>
              <div className="download">
                <Icon name="download" />
                <a href={DOWNLOAD}>{DOWNLOAD}</a>
                <button type="button" className="btn btn--quiet btn--sm" onClick={copy}>
                  <Icon name={copied ? "accept" : "copy"} />{i18n.getText(copied ? "SHELL_AUTH_COPIED" : "SHELL_AUTH_COPY")}
                </button>
              </div>
              <p className="note">{i18n.getText("ADMIN_PAIR_SMARTSCREEN")}</p>
            </div>
          </li>
          <li>
            <div>
              <b>{i18n.getText("ADMIN_PAIR_CODE")}</b>
              <div className="code">
                <code aria-live="polite" className={expired ? "expired" : undefined}>{code.data?.code ?? "····-····"}</code>
                <button type="button" className="btn btn--quiet btn--fit" disabled={code.isPending} onClick={() => code.mutate(undefined)}>
                  <Icon name="refresh" />{i18n.getText("ADMIN_PAIR_NEW_CODE")}
                </button>
              </div>
              {code.data ? (
                <p className="note">{expired ? i18n.getText("ADMIN_PAIR_EXPIRED")
                  : i18n.getText("ADMIN_PAIR_VALID", code.data.expiresAt.toLocaleTimeString(formatLocale(), { hour: "2-digit", minute: "2-digit" }))}</p>
              ) : null}
            </div>
          </li>
        </ol>
        <div className="wait" role="status">
          <span className={connected ? "pulse pulse--done" : "pulse"} />
          {connected ? i18n.getText("SHELL_AUTH_AGENT_CONNECTED") : i18n.getText("SHELL_AUTH_AGENT_WAITING")}
        </div>
      </AuthCard>
      <NotNow signOut={signOut} />
    </AuthLayout>
  );
}
