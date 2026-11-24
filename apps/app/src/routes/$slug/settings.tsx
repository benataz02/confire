import { createFileRoute, redirect } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { useEffect, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BusyIndicator, Card, CardHeader, Form, FormGroup, FormItem, Button, Label, MessageStrip, FlexBox, ObjectStatus,
  SegmentedButton, SegmentedButtonItem, Tab, TabContainer, Text,
} from "@ui5/webcomponents-react";
import { NotificationSettings } from "@confire/ui/notifications/Notifications.tsx";
import { formatLocale } from "@confire/ui/format.ts";
import { FORM_LAYOUT } from "@confire/ui/formLayout.ts";
import { useI18n } from "../../i18n.ts";
import { notifications, orpc, useIsAdmin } from "../../orpc.ts";
import { PairingCode } from "../../components/PairingCode.tsx";
import { PortalDocFields } from "../../components/settings/PortalDocFields.tsx";
import { PortalOnboarding } from "../../components/settings/PortalOnboarding.tsx";
import { PortalBranding } from "../../components/settings/PortalBranding.tsx";
import { AssistantSettings } from "../../components/settings/AssistantSettings.tsx";
import { EmailSettings } from "../../components/settings/EmailSettings.tsx";
import { BillingNotice, BillingSettings } from "../../components/settings/BillingSettings.tsx";
import { PipelinesTab } from "../../components/settings/PipelinesTab.tsx";

const TABS = ["agent", "portal", "pipelines", "assistant", "email", "billing", "notifications"] as const;
type SettingsTab = (typeof TABS)[number];

// Notifications is every member's own switches (notifications spec §10). The other tabs are
// admin-only: the route sends anyone else to Notifications, and their procedures are adminProcedure.
export const Route = createFileRoute("/$slug/settings")({
  head: () => title(t("NAV_SETTINGS")),
  // `mail`: where Microsoft's connect flow landed (document-mail.ts), the Email tab's strip.
  validateSearch: (s: Record<string, unknown>): { tab?: SettingsTab; mail?: string } => ({
    tab: TABS.includes(s.tab as SettingsTab) ? (s.tab as SettingsTab) : undefined,
    ...(typeof s.mail === "string" ? { mail: s.mail } : {}),
  }),
  beforeLoad: ({ context, params, search }) => {
    const admin = context.me.role === "admin" || context.me.role === "owner";
    if (!admin && search.tab !== "notifications") {
      throw redirect({ to: "/$slug/settings", params, search: { tab: "notifications" }, replace: true });
    }
  },
  component: Settings,
});

const PAGE = { padding: "1rem", maxWidth: 720, margin: "0 auto", display: "flex", flexDirection: "column", gap: "1rem" } as const;

/** Settings: how Confire reaches SAP and what the customer portal shows (spec §10), and one's own
 *  notifications. The tab is in the URL, so the bell can open Notifications from anywhere. */
function Settings() {
  const i18n = useI18n();
  const isAdmin = useIsAdmin();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const tab = isAdmin ? (search.tab ?? "agent") : "notifications";
  // A tab's content mounts only while it is selected: the Portal tab reads four SAP schemas.
  return (
    <>
    {/* Until the workspace has billing details (admin-panel spec §5.4), every admin tab says so. */}
    {isAdmin && tab !== "billing" ? (
      <div style={{ ...PAGE, paddingBottom: 0 }}><BillingNotice onAdd={() => void navigate({ search: { tab: "billing" }, replace: true })} /></div>
    ) : null}
    <TabContainer contentBackgroundDesign="Transparent"
      onTabSelect={(e) => void navigate({ search: { tab: (e.detail.tab as HTMLElement).dataset.key as SettingsTab }, replace: true })}>
      {isAdmin ? (
        <>
          <Tab text={i18n.getText("ADMIN_TAB_SAP_AGENT")} data-key="agent" selected={tab === "agent"}>
            {tab === "agent" ? <div style={PAGE}><AgentCard /></div> : null}
          </Tab>
          <Tab text={i18n.getText("NAV_PORTAL")} data-key="portal" selected={tab === "portal"}>
            {/* Postgres-only cards first: the last two read SAP and may take a while. */}
            {tab === "portal" ? (
              <div style={PAGE}>
                <PortalBranding /><PortalDocFields /><PortalOnboarding />
              </div>
            ) : null}
          </Tab>
          <Tab text={i18n.getText("PIPELINE_TAB")} data-key="pipelines" selected={tab === "pipelines"}>
            {tab === "pipelines" ? <div style={{ ...PAGE, maxWidth: 960 }}><PipelinesTab /></div> : null}
          </Tab>
          <Tab text={i18n.getText("ASSISTANT_TAB")} data-key="assistant" selected={tab === "assistant"}>
            {tab === "assistant" ? <div style={PAGE}><AssistantSettings /></div> : null}
          </Tab>
          <Tab text={i18n.getText("EMAIL_TAB")} data-key="email" selected={tab === "email"}>
            {tab === "email" ? (
              <div style={PAGE}>
                <EmailSettings result={search.mail} onResultClose={() => void navigate({ search: { tab: "email" }, replace: true })} />
              </div>
            ) : null}
          </Tab>
          <Tab text={i18n.getText("BILLING_TAB")} data-key="billing" selected={tab === "billing"}>
            {tab === "billing" ? <div style={PAGE}><BillingSettings /></div> : null}
          </Tab>
        </>
      ) : null}
      <Tab text={i18n.getText("NOTIF_MENU")} data-key="notifications" selected={tab === "notifications"}>
        {tab === "notifications" ? (
          <NotificationSettings api={notifications} getText={i18n.getText.bind(i18n)} intro={i18n.getText("NOTIF_PAGE_INTRO")} />
        ) : null}
      </Tab>
    </TabContainer>
    </>
  );
}

/** The paired SAP server as Confire sees it now (spec 2026-10-21 §7): reached or not, the agent's
 *  version against the bundled build, what is configured on the box — and a new pairing code, which
 *  is how a server is replaced. SAP settings live on the SAP server; the one thing chosen here is
 *  which of the box's print engines Confire uses (print spec §5.1). */
function AgentCard() {
  const i18n = useI18n();
  const code = useMutation(orpc.sap.pairingCode.mutationOptions());
  // Polls while a code is on screen, so the card turns green when the new server pairs.
  const status = useQuery({ ...orpc.sap.agentStatus.queryOptions(), refetchInterval: code.data ? 3000 : false });
  const s = status.data;
  // The print engine (print spec §5.1): Direct only once the agent reports it set up on the box.
  const engine = useMutation({ ...orpc.sap.setPrintEngine.mutationOptions(), onSuccess: () => void status.refetch() });
  const engines = [
    s?.services?.print.gateway ? i18n.getText("ADMIN_AGENT_PRINT_GATEWAY") : null,
    s?.services?.print.crystal ? i18n.getText("ADMIN_AGENT_PRINT_DIRECT") : null,
  ].filter(Boolean).join(", ");
  // The code is spent once an agent redeems it (or it expires): its row goes, the card drops it.
  const reset = code.reset;
  const wasPending = useRef(false);
  useEffect(() => {
    if (s?.pairingPending) wasPending.current = true;
    else if (s && wasPending.current) { wasPending.current = false; reset(); }
  }, [s, reset]);
  const none = "—";

  return (
    <Card header={<CardHeader titleText={i18n.getText("ADMIN_TAB_SAP_AGENT")} subtitleText={i18n.getText("ADMIN_AGENT_SUBTITLE")}
      action={<Button design="Transparent" icon="refresh" disabled={status.isFetching} onClick={() => void status.refetch()}>
        {i18n.getText("ADMIN_AGENT_CHECK")}</Button>} />}>
      <FlexBox direction="Column" style={{ padding: "1rem", gap: "1rem" }}>
        {!s ? (status.error ? <MessageStrip design="Negative" hideCloseButton>{status.error.message}</MessageStrip> : <BusyIndicator active />)
          : !s.paired ? <MessageStrip design="Information" hideCloseButton>{i18n.getText("ADMIN_AGENT_NOT_PAIRED")}</MessageStrip>
          : (
            <>
              <ObjectStatus state={s.connected ? "Positive" : "Negative"} showDefaultIcon>
                {i18n.getText(s.connected ? "ADMIN_AGENT_CONNECTED" : "ADMIN_AGENT_NOT_CONNECTED")}
              </ObjectStatus>
              {s.error ? <MessageStrip design="Negative" hideCloseButton>{s.error}</MessageStrip> : null}
              {s.updateAvailable ? <MessageStrip design="Information" hideCloseButton>{i18n.getText("ADMIN_AGENT_UPDATE", s.latestVersion ?? "")}</MessageStrip> : null}
              <Form layout={FORM_LAYOUT} accessibleMode="Display" itemSpacing="Large">
                <FormGroup>
                <FormItem labelContent={<Label showColon>{i18n.getText("ADMIN_AGENT_COMPANY")}</Label>}><Text>{s.companyDb ?? none}</Text></FormItem>
                <FormItem labelContent={<Label showColon>{i18n.getText("ADMIN_AGENT_VERSION")}</Label>}><Text>{s.version ?? none}</Text></FormItem>
                <FormItem labelContent={<Label showColon>SAP B1</Label>}><Text>{s.services?.b1 ? "✓" : none}</Text></FormItem>
                <FormItem labelContent={<Label showColon>Beas</Label>}><Text>{s.services?.beas ? "✓" : none}</Text></FormItem>
                <FormItem labelContent={<Label showColon>{i18n.getText("ADMIN_AGENT_PRINTING")}</Label>}>
                  <Text>{engines || none}</Text>
                </FormItem>
                {/* The choice only once there is one: an agent reports Direct after its setup step. */}
                {s.services?.print.crystal || s.printEngine === "crystal" ? (
                  <FormItem labelContent={<Label showColon>{i18n.getText("ADMIN_AGENT_PRINT_ENGINE")}</Label>}>
                    {/* Remounted after a refused switch: UI5 keeps the clicked item selected, and React
                        never rewrites a `selected` prop that did not change. */}
                    <SegmentedButton key={`${s.printEngine}|${engine.error ? engine.submittedAt : 0}`}
                      accessibleName={i18n.getText("ADMIN_AGENT_PRINT_ENGINE")} itemsFitContent
                      onSelectionChange={(e) => {
                        const next = (e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.engine as "gateway" | "crystal" | undefined;
                        if (next && next !== s.printEngine) engine.mutate({ engine: next });
                      }}>
                      <SegmentedButtonItem data-engine="gateway" selected={s.printEngine === "gateway"} disabled={engine.isPending}>
                        {i18n.getText("ADMIN_AGENT_PRINT_GATEWAY")}
                      </SegmentedButtonItem>
                      <SegmentedButtonItem data-engine="crystal" selected={s.printEngine === "crystal"}
                        disabled={engine.isPending || !(s.connected && s.services?.print.crystal)}
                        tooltip={s.connected && s.services?.print.crystal ? undefined : i18n.getText("ADMIN_AGENT_PRINT_DIRECT_HINT")}>
                        {i18n.getText("ADMIN_AGENT_PRINT_DIRECT")}
                      </SegmentedButtonItem>
                    </SegmentedButton>
                  </FormItem>
                ) : null}
                <FormItem labelContent={<Label showColon>{i18n.getText("ADMIN_AGENT_LAST_OK")}</Label>}>
                  <Text>{s.lastOkAt ? s.lastOkAt.toLocaleString(formatLocale()) : none}</Text>
                </FormItem>
                </FormGroup>
              </Form>
            </>
          )}
        {code.data || code.isPending ? (
          <>
            <MessageStrip design="Critical" hideCloseButton>{i18n.getText("ADMIN_AGENT_REPLACES")}</MessageStrip>
            <PairingCode code={code.data ?? null} busy={code.isPending} onNewCode={() => code.mutate(undefined)} />
            <FlexBox alignItems="Center" style={{ gap: "0.5rem" }}>
              <BusyIndicator active size="S" /><Text>{i18n.getText("ADMIN_AGENT_WAITING")}</Text>
            </FlexBox>
          </>
        ) : (
          <Button style={{ alignSelf: "start" }} design={s?.paired ? "Default" : "Emphasized"} onClick={() => code.mutate(undefined)}>
            {i18n.getText("ADMIN_AGENT_NEW_PAIRING")}
          </Button>
        )}
        {code.error ? <MessageStrip design="Negative" hideCloseButton>{code.error.message}</MessageStrip> : null}
        {engine.error ? <MessageStrip design="Negative" hideCloseButton>{engine.error.message}</MessageStrip> : null}
      </FlexBox>
    </Card>
  );
}
