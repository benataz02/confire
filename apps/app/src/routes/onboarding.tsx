import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BusyIndicator, FlexBox, MessageStrip, ShellBar, ShellBarBranding, Text, ToolbarButton } from "@ui5/webcomponents-react";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import type { RecordIssues } from "@confire/ui/object-page/useObjectRecord.ts";
import { useLanguage, useUiI18n } from "@confire/ui/i18n.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { authClient, sessionQuery } from "../auth-client.ts";
import { PairingCode } from "../features/docs/PairingCode.tsx";
import { lobbyQuery, orpc } from "../orpc.ts";
import { authUrl, currentSlug, guardRedirect, hardRedirect, isReserved, siteUrl, tenantUrl } from "@confire/ui/host.ts";
import { useI18n } from "../i18n.ts";

export const Route = createFileRoute("/onboarding")({
  // Outside any workspace. A user with a company and an agent row belongs *in* the tenant;
  // a company without sap_connection stays here on the agent step.
  beforeLoad: async ({ context, preload }) => {
    if (currentSlug()) return guardRedirect(authUrl("/onboarding"), preload);
    const data = await context.queryClient.ensureQueryData(sessionQuery);
    if (!data?.session) throw redirect({ to: "/login" });
    const { workspace, canCreate } = await context.queryClient.fetchQuery(lobbyQuery);
    // Creating a workspace needs an operator's grant (licensing spec §5.2): without one, the invitation page.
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
const NONE: Row = {};
const noSave = async () => {};

function Onboarding() {
  const { agentSetupSlug, resume, canCreate } = Route.useRouteContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<"company" | "billing" | "agent">(resume);
  const [company, setCompany] = useState("");
  const [slug, setSlug] = useState(agentSetupSlug ?? "");
  // Unmount the dirty create form before the window moves: its leave guard would ask on beforeunload.
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => { if (leaving) void hardRedirect(leaving); }, [leaving]);

  // The only way off this page without an org: browser-back just re-runs the dispatcher (/login),
  // which sends a user with no place straight back here.
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    void navigate({ to: "/login" });
  };

  return (
    <Frame>
      {leaving ? <ObjectPageSkeleton />
        : step === "agent" ? <AgentStep slug={slug} signOut={signOut} />
        : step === "billing" ? <BillingStep company={company} signOut={signOut} onDone={() => setStep("agent")} />
        : !canCreate ? <InviteOnly signOut={signOut} />
        : <CompanyStep signOut={signOut} onDone={async (name, s) => {
            setCompany(name);
            setSlug(s);
            // A workspace that runs without SAP (Confire's own) has no billing or agent step: straight in.
            const { workspace } = await queryClient.fetchQuery(lobbyQuery);
            if (workspace && !workspace.needsAgent) setLeaving(workspace.url);
            else setStep("billing");
          }} />}
    </Frame>
  );
}

/** Fixed to the viewport, as the portal's onboarding form: no workspace yet, so no side nav. */
function Frame({ children }: { children: ReactNode }) {
  const { language } = useLanguage();
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column" }}>
      <ShellBar branding={
        <ShellBarBranding logo={<img alt="Confire" src="/confire-logo.png" />} onClick={() => window.location.assign(siteUrl("/", language))}>
          Confire
        </ShellBarBranding>
      } />
      <div style={{ flex: 1, minHeight: 0 }}>{children}</div>
    </div>
  );
}

type StepProps = { signOut: () => Promise<void> };

function useSignOutAction(signOut: () => Promise<void>) {
  const i18n = useI18n();
  return () => <ToolbarButton design="Transparent" icon="log" text={i18n.getText("SHELL_AUTH_SIGN_OUT")} onClick={() => void signOut()} />;
}

const lead = (text: string) => <MessageStrip design="Information" hideCloseButton>{text}</MessageStrip>;

/** No grant, no workspace: Confire is by invitation, the way in is the site's demo form. */
function InviteOnly({ signOut }: StepProps) {
  const i18n = useI18n();
  const { language } = useLanguage();
  const signOutAction = useSignOutAction(signOut);
  const sections = useMemo<Section[]>(() => [{ id: "invite", label: i18n.getText("ONBOARDING_INVITE_ONLY_TITLE") }], [i18n]);
  return (
    <ObjectPage entity="onboarding:invite" localViews readonly noMessages data={NONE} sections={sections} onSave={noSave}
      header={{
        titleField: "", createTitle: i18n.getText("ONBOARDING_INVITE_ONLY_TITLE"),
        actions: () => (
          <>
            <ToolbarButton design="Emphasized" text={i18n.getText("ONBOARDING_INVITE_ONLY_DEMO")}
              onClick={() => window.location.assign(`${siteUrl("/", language)}#demo`)} />
            {signOutAction()}
          </>
        ),
      }}
      sectionTemplates={{ invite: () => <Text>{i18n.getText("ONBOARDING_INVITE_ONLY_BODY")}</Text> }} />
  );
}

function CompanyStep({ signOut, onDone }: StepProps & { onDone: (company: string, slug: string) => Promise<void> }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const signOutAction = useSignOutAction(signOut);
  // The slug Better Auth said is taken: the slug field's rule, until it changes.
  const [taken, setTaken] = useState<string | null>(null);
  const data = useMemo<Row>(() => ({ company: "", slug: "" }), []);
  const sections = useMemo<Section[]>(() => [{
    id: "company", label: i18n.getText("SHELL_AUTH_STEP_COMPANY"), fields: [
      {
        key: "company", label: i18n.getText("SHELL_AUTH_COMPANY_NAME"), required: true, controlType: "input", placeholder: "ACME GmbH",
        // The slug follows the name until edited apart from it.
        onChange: (v, _next, prev) => (prev.slug === toSlug(String(prev.company ?? "")) ? { slug: toSlug(String(v ?? "")) } : undefined),
      },
      {
        key: "slug", label: i18n.getText("SHELL_AUTH_WORKSPACE_URL"), required: true, controlType: "input",
        placeholder: i18n.getText("SHELL_AUTH_SLUG_EXAMPLE"), help: `${i18n.getText("SHELL_AUTH_SLUG_HINT")} ${window.location.host}/…`,
        onChange: (v) => ({ slug: sanitizeSlug(String(v ?? "")) }),
      },
    ],
  }], [i18n]);
  const validate = (r: Row): RecordIssues => {
    const fields: Record<string, string> = {};
    const s = String(r.slug ?? "");
    if (!String(r.company ?? "").trim()) fields.company = ui.getText("UI_ENTER_VALUE");
    if (!SLUG_RE.test(s) || isReserved(s)) fields.slug = i18n.getText("SHELL_AUTH_SLUG_INVALID");
    else if (s === taken) fields.slug = i18n.getText("SHELL_AUTH_SLUG_TAKEN");
    return { fields };
  };
  return (
    <ObjectPage entity="onboarding:company" localViews isNew data={data} sections={sections} validate={validate}
      header={{ titleField: "company", createTitle: i18n.getText("SHELL_AUTH_SETUP_TITLE"), actions: signOutAction }}
      notice={lead(i18n.getText("SHELL_AUTH_SETUP_SUB"))}
      createLabel={i18n.getText("SHELL_AUTH_CREATE_COMPANY")}
      onLeave={signOut}
      onSave={async (_diff, { formData }) => {
        const name = String(formData.company).trim();
        const slug = String(formData.slug);
        // Better Auth's checkSlug is ok when free, a 4xx when taken. Not thrown: validate says it on the field.
        if ((await authClient.organization.checkSlug({ slug })).error) return setTaken(slug);
        const res = await authClient.organization.create({ name, slug });
        if (res.error || !res.data) throw new Error(res.error?.message ?? i18n.getText("SHELL_AUTH_CREATE_FAILED"));
        await onDone(name, slug);
      }} />
  );
}

const BILLING_FIELDS = [
  { key: "legalName", label: "BILLING_LEGAL_NAME" },
  { key: "nif", label: "BILLING_NIF" },
  { key: "street", label: "BILLING_STREET" },
  { key: "postalCode", label: "BILLING_POSTAL_CODE" },
  { key: "city", label: "BILLING_CITY" },
  { key: "province", label: "BILLING_PROVINCE" },
  { key: "email", label: "BILLING_EMAIL" },
] as const;
type BillingForm = Record<(typeof BILLING_FIELDS)[number]["key"], string>;

/** The company's billing details (admin-panel spec §5.4), between the company and the SAP agent: Confire
 *  invoices the workspace with them. The server's rule names each bad field; nothing is checked twice. */
function BillingStep({ company, signOut, onDone }: StepProps & { company: string; onDone: () => void }) {
  const i18n = useI18n();
  const signOutAction = useSignOutAction(signOut);
  const save = useMutation(orpc.billing.saveOnboardingProfile.mutationOptions());
  // What the server refused, per field, while the field still holds what was sent.
  const [refused, setRefused] = useState<{ sent: Row; fields: Partial<BillingForm> } | null>(null);
  const data = useMemo<Row>(() => ({ legalName: company, nif: "", street: "", postalCode: "", city: "", province: "", email: "" }), [company]);
  const sections = useMemo<Section[]>(() => [{
    id: "billing", label: i18n.getText("BILLING_TITLE"),
    fields: BILLING_FIELDS.map((f) => ({ key: f.key, label: i18n.getText(f.label), required: true, controlType: "input" })),
  }], [i18n]);
  const validate = (r: Row): RecordIssues => ({
    fields: Object.fromEntries(Object.entries(refused?.fields ?? {})
      .filter(([k]) => r[k] === refused!.sent[k])
      .map(([k, code]) => [k, i18n.getText(`BILLING_ERR_${code}`)])),
  });
  return (
    <ObjectPage entity="onboarding:billing" localViews isNew data={data} sections={sections} validate={validate}
      header={{ titleField: "legalName", createTitle: i18n.getText("BILLING_TITLE"), actions: signOutAction }}
      notice={lead(i18n.getText("BILLING_SUB"))}
      createLabel={i18n.getText("BILLING_CONTINUE")}
      onLeave={signOut}
      onSave={async (_diff, { formData }) => {
        try {
          await save.mutateAsync(formData as BillingForm);
        } catch (e) {
          const fields = (e as { data?: { fields?: Partial<BillingForm> } }).data?.fields;
          if (!fields) throw e;
          return setRefused({ sent: formData, fields });
        }
        onDone();
      }} />
  );
}

/** Pair the SAP server (spec 2026-10-21 §3): a code on arrival, then wait. The row existing proves
 *  nothing — the page moves on only once SAP answers through the agent. */
function AgentStep({ slug, signOut }: StepProps & { slug: string }) {
  const i18n = useI18n();
  const signOutAction = useSignOutAction(signOut);
  const code = useMutation(orpc.sap.onboardingPairingCode.mutationOptions());
  const issue = code.mutate;
  useEffect(() => issue(undefined), [issue]);
  const status = useQuery({ ...orpc.sap.onboardingAgentStatus.queryOptions(), refetchInterval: 3000 });
  const connected = status.data?.connected === true;
  useEffect(() => { if (connected) void hardRedirect(tenantUrl(slug)); }, [connected, slug]);
  const sections = useMemo<Section[]>(() => [{ id: "agent", label: i18n.getText("SHELL_AUTH_STEP_SAP") }], [i18n]);
  const group = i18n.getText("SHELL_AUTH_CONNECT_TITLE");

  return (
    <ObjectPage entity="onboarding:agent" localViews readonly data={NONE} sections={sections} onSave={noSave}
      header={{ titleField: "", createTitle: group, actions: signOutAction }}
      notice={lead(i18n.getText("SHELL_AUTH_CONNECT_SUB"))}
      messages={[
        ...(code.error ? [{ id: "code", type: "Negative" as const, text: code.error.message, group }] : []),
        // A paired agent whose SAP refuses it: say why rather than wait forever.
        ...(status.data?.paired && status.data.error ? [{ id: "sap", type: "Critical" as const, text: status.data.error, group }] : []),
      ]}
      sectionTemplates={{
        agent: () => (
          <FlexBox direction="Column" style={{ gap: "1.5rem" }}>
            <PairingCode code={code.data ?? null} busy={code.isPending} onNewCode={() => code.mutate(undefined)} />
            <FlexBox alignItems="Center" style={{ gap: "0.5rem" }} role="status">
              <BusyIndicator active size="S" />
              <Text>{i18n.getText(connected ? "SHELL_AUTH_AGENT_CONNECTED" : "SHELL_AUTH_AGENT_WAITING")}</Text>
            </FlexBox>
          </FlexBox>
        ),
      }} />
  );
}
