import { createFileRoute, redirect } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { useEffect, useRef, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BusyIndicator, Form, FormGroup, FormItem, Button, Label, MessageStrip, FlexBox, ObjectPage, ObjectPageSection, ObjectStatus,
  SegmentedButton, SegmentedButtonItem, Text,
} from "@ui5/webcomponents-react";
import { useViewportRange } from "@ui5/webcomponents-react-base/hooks";
import { formatDateTime } from "@confire/ui/format/format.ts";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { CflField } from "@confire/ui/cfl/CflField.tsx";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { useI18n } from "../../i18n.ts";
import { meQuery, orpc } from "../../orpc.ts";
import { PairingCode } from "../../features/docs/PairingCode.tsx";
import { Block } from "../../features/settings/Block.tsx";
import { PortalDocFields } from "../../features/settings/PortalDocFields.tsx";
import { PortalOnboarding } from "../../features/settings/PortalOnboarding.tsx";
import { PortalBranding } from "../../features/settings/PortalBranding.tsx";
import { AssistantSettings } from "../../features/settings/AssistantSettings.tsx";
import { CrmSettings } from "../../features/settings/CrmSettings.tsx";
import { EmailSettings } from "../../features/settings/EmailSettings.tsx";
import { BillingNotice, BillingSettings } from "../../features/settings/BillingSettings.tsx";
import { UsersTab } from "../../features/settings/UsersTab.tsx";

const TABS = ["agent", "users", "portal", "assistant", "crm", "email", "billing"] as const;
type SettingsTab = (typeof TABS)[number];

// Admins only: the route sends anyone else home, and the procedures are adminProcedure. One's own
// notifications are in the user menu's Settings dialog (user settings spec §8).
export const Route = createFileRoute("/$slug/settings")({
  head: () => title(t("NAV_SETTINGS")),
  // `mail`: where Microsoft's connect flow landed (document-mail.ts), the Email tab's strip.
  // `who`: the Users tab's selection, `role:<role>` or a member id.
  validateSearch: (s: Record<string, unknown>): { tab?: SettingsTab; mail?: string; who?: string } => ({
    tab: TABS.includes(s.tab as SettingsTab) ? (s.tab as SettingsTab) : undefined,
    ...(typeof s.mail === "string" ? { mail: s.mail } : {}),
    ...(typeof s.who === "string" ? { who: s.who } : {}),
  }),
  beforeLoad: ({ context, params }) => {
    const admin = context.me.role === "admin" || context.me.role === "owner";
    if (!admin) throw redirect({ to: "/$slug", params, replace: true });
  },
  component: Settings,
});

/** Settings: how Confire reaches SAP and what the customer portal shows (spec §10). A header-less ObjectPage in IconTabBar mode: one section per tab, which renders only
 *  the selected one (the Portal tab reads four SAP schemas). The tab is in the URL. */
function Settings() {
  const i18n = useI18n();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const tab = search.tab ?? "agent";
  // ObjectPage re-fires the change when handed `selectedSectionId` back: guarded, or a navigate per render.
  const go = (next: string) => {
    if (next !== tab) void navigate({ search: { tab: next as SettingsTab }, replace: true });
  };
  // Until the workspace has billing details (admin-panel spec §5.4), every admin tab says so.
  const billing = useQuery(orpc.billing.profile.queryOptions());
  // CRM: only with its add-on (CRM spec 2026-11-23 §5.4).
  const crm = !!useQuery(meQuery).data?.license.crm;
  // Users fits the page: its matrix fills the window, and the ObjectPage's own spacer below a section
  // (room to scroll the last one up) would add a scroll with nothing in it. Not on a phone: its controls
  // alone fill the window, so the page scrolls and the tables keep heights of their own (UsersTab).
  const phone = useViewportRange() === "Phone";
  const section = (id: SettingsTab, text: string, content: ReactNode) => (
    <ObjectPageSection key={id} id={id} titleText={text} hideTitleText fitContent={id === "users" && !phone}>{content}</ObjectPageSection>
  );
  return (
    <FlexBox direction="Column" style={{ height: "100%" }}>
      {tab !== "billing" && billing.data === null ? (
        <div style={{ padding: "0.5rem 1rem 0" }}><BillingNotice onAdd={() => go("billing")} /></div>
      ) : null}
      <ObjectPage mode="IconTabBar" hidePinButton className="confire-tabs" style={{ flex: 1, minHeight: 0 }}
        selectedSectionId={tab} onSelectedSectionChange={(e) => go(e.detail.selectedSectionId)}>
        {[
            section("agent", i18n.getText("ADMIN_TAB_SAP_AGENT"), <AgentBlocks />),
            section("users", i18n.getText("ACCESS_TAB"),
              <UsersTab who={search.who} onWho={(who) => void navigate({ search: { tab: "users", who }, replace: true })} />),
            // Postgres-only blocks first: the last two read SAP and may take a while.
            section("portal", i18n.getText("NAV_PORTAL"), <><PortalBranding /><PortalDocFields /><PortalOnboarding /></>),
            section("assistant", i18n.getText("ASSISTANT_TAB"), <AssistantSettings />),
            ...(crm ? [section("crm", i18n.getText("NAV_CRM"), <CrmSettings />)] : []),
            section("email", i18n.getText("EMAIL_TAB"),
              <EmailSettings result={search.mail} onResultClose={() => void navigate({ search: { tab: "email" }, replace: true })} />),
            section("billing", i18n.getText("BILLING_TAB"), <BillingSettings />),
        ]}
      </ObjectPage>
    </FlexBox>
  );
}

/** The paired SAP server as Confire sees it now (spec 2026-10-21 §7): reached or not, the agent's
 *  version against the bundled build, what is configured on the box — and a new pairing code, which
 *  is how a server is replaced. SAP settings live on the SAP server; the one thing chosen here is
 *  which of the box's print engines Confire uses (print spec §5.1). */
function AgentBlocks() {
  const i18n = useI18n();
  const code = useMutation(orpc.sap.pairingCode.mutationOptions());
  // Polls while a code is on screen, so the card turns green when the new server pairs.
  const status = useQuery({ ...orpc.sap.agentStatus.queryOptions(), refetchInterval: code.data ? 3000 : false });
  const s = status.data;
  // The print engine (print spec §5.1): Direct only once the agent reports it set up on the box.
  const engine = useMutation({ ...orpc.sap.setPrintEngine.mutationOptions(), onSuccess: () => void status.refetch() });
  // The generic new item a quotation's new-item line posts on (quotations spec §5.2): the server checks it is an item.
  const newItem = useMutation({ ...orpc.sap.setNewItemCode.mutationOptions(), onSuccess: () => void status.refetch() });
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
    <>
      <Block id="agent-connection" title={i18n.getText("ADMIN_AGENT_CONNECTION")} subtitle={i18n.getText("ADMIN_AGENT_SUBTITLE")}
        actions={<Button design="Transparent" icon="refresh" disabled={status.isFetching} onClick={() => void status.refetch()}>
          {i18n.getText("ADMIN_AGENT_CHECK")}</Button>}>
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
                  <Text>{s.lastOkAt ? formatDateTime(s.lastOkAt, "seconds") : none}</Text>
                </FormItem>
                </FormGroup>
              </Form>
            </>
          )}
        {engine.error ? <MessageStrip design="Negative" hideCloseButton>{engine.error.message}</MessageStrip> : null}
      </Block>
      {s?.paired ? (
        <Block id="agent-new-item" title={i18n.getText("ADMIN_GENERIC_NEW_ITEM")} subtitle={i18n.getText("ADMIN_GENERIC_NEW_ITEM_HELP")}>
          <CflField config={{ dialogConfig: cfl.salesItems() }} value={s.newItemCode} commitOnly link
            accessibleName={i18n.getText("ADMIN_GENERIC_NEW_ITEM")} disabled={newItem.isPending}
            onValueChange={(v) => {
              const itemCode = typeof v === "string" && v.trim() ? v.trim() : null;
              if (itemCode !== s.newItemCode) newItem.mutate({ itemCode });
            }} />
          {newItem.error ? <MessageStrip design="Negative" hideCloseButton>{newItem.error.message}</MessageStrip> : null}
        </Block>
      ) : null}
      <Block id="agent-pairing" title={i18n.getText("ADMIN_AGENT_PAIRING")}>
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
      </Block>
    </>
  );
}
