import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BusyIndicator, Button, Label, ObjectStatus, ResponsivePopover, Text } from "@ui5/webcomponents-react";
import { formatDateTime } from "@confire/ui/format/format.ts";
import { useEntityNav } from "@confire/ui/shell/EntityLink.tsx";
import { meQuery, orpc } from "../orpc.ts";
import { useI18n } from "../i18n.ts";

const COLOR = { Positive: "--sapPositiveElementColor", Critical: "--sapCriticalElementColor", Negative: "--sapNegativeElementColor" };

/** The ShellBar's SAP connection: a plug off the agent's /health, green when SAP and (if served) Beas answer,
 *  orange when only Beas does not, red and unplugged when SAP does not; plain while unpaired or checking.
 *  Its popover is each service's state; the errors themselves are Settings' (admins). A read also stores the
 *  agent's Beas flag server-side: when it differs from `me.beas`, `me` is re-read and the nav's Beas pages
 *  follow the agent. A Button, as the ShellBar's `assistant` slot takes only buttons; `slot` is the one the
 *  ShellBar's React wrapper hands each child (`assistant`, or `content` while the search is collapsed): an
 *  element without it is never drawn. */
export function AgentStatus({ beas, admin, slot }: { beas: boolean; admin: boolean; slot?: string }) {
  const i18n = useI18n();
  const qc = useQueryClient();
  const go = useEntityNav();
  // Each read is a /health and one SAP read through the agent: every two minutes, and on opening.
  const health = useQuery({ ...orpc.sap.agentHealth.queryOptions(), refetchInterval: 120_000 });
  const h = health.data;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (h?.services && h.services.beas !== beas) void qc.invalidateQueries({ queryKey: meQuery.queryKey });
  }, [h, beas, qc]);

  const title = i18n.getText("SHELL_AGENT_TITLE");
  const state = !h?.paired ? "None" : !h.connected ? "Negative" : h.beasDown ? "Critical" : "Positive";
  // A failed read shows from its first failure, not after the QueryClient's retries.
  const failed = health.error ?? health.failureReason;
  const statusText = !h ? i18n.getText(failed ? "SHELL_AGENT_CHECK_FAILED" : "SHELL_AGENT_CHECKING")
    : !h.paired ? i18n.getText("ADMIN_AGENT_NOT_PAIRED")
    : i18n.getText(!h.connected ? "ADMIN_AGENT_NOT_CONNECTED" : h.beasDown ? "SHELL_AGENT_BEAS_DOWN" : "ADMIN_AGENT_CONNECTED");
  const service = (ok: boolean, down: "Negative" | "Critical") => (
    <ObjectStatus state={ok ? "Positive" : down} showDefaultIcon>
      {i18n.getText(ok ? "ADMIN_AGENT_CONNECTED" : "ADMIN_AGENT_NOT_CONNECTED")}
    </ObjectStatus>
  );
  const printing = [h?.services?.print.gateway && i18n.getText("ADMIN_AGENT_PRINT_GATEWAY"),
    h?.services?.print.crystal && i18n.getText("ADMIN_AGENT_PRINT_DIRECT")].filter(Boolean).join(", ");
  const rows: [string, ReactNode][] = !h?.paired ? [] : [
    [i18n.getText("ADMIN_AGENT_COMPANY_DB"), h.companyDb && <Text>{h.companyDb}</Text>],
    ["SAP Business One", service(h.connected, "Negative")],
    ["Beas", h.connected && h.services?.beas && service(!h.beasDown, "Critical")],
    [i18n.getText("ADMIN_AGENT_PRINTING"), printing && <Text>{printing}</Text>],
    [i18n.getText("SHELL_AGENT_LAST_OK"), h.lastOkAt && <Text>{formatDateTime(h.lastOkAt, "seconds")}</Text>],
  ];
  // The plug takes the state's colour: the ShellBar paints its buttons with --sapShell_TextColor (a collapsed
  // search's content slot, a plain transparent button, with --sapButton_Lite_TextColor).
  const color = state === "None" ? undefined : `var(${COLOR[state]})`;
  const tint = (color ? { "--sapShell_TextColor": color, "--sapButton_Lite_TextColor": color } : undefined) as CSSProperties | undefined;

  return (
    <>
      <Button slot={slot} data-hide-order="100" design="Transparent" style={tint}
        icon={state === "Negative" || (h && !h.paired) ? "disconnected" : "connected"}
        tooltip={`${title}: ${statusText}`} accessibleName={`${title}: ${statusText}`}
        accessibilityAttributes={{ hasPopup: "dialog", expanded: !!opener }}
        onClick={(e) => { setOpener(opener ? null : e.currentTarget as HTMLElement); void health.refetch(); }} />
      {/* Out of the ShellBar: an unslotted child of it is never drawn. */}
      {opener ? createPortal(
        <ResponsivePopover open opener={opener} headerText={title} placement="Bottom" onClose={() => setOpener(null)}
          footer={<Bar design="Footer" endContent={<>
            {/* Pairing, the errors, the print engine and the agent's update are the admins' (Settings → SAP agent). */}
            {admin ? <Button design="Transparent" icon="action-settings" onClick={() => { setOpener(null); go("/settings"); }}>
              {i18n.getText("NAV_SETTINGS")}</Button> : null}
            <Button design="Transparent" icon="refresh" disabled={health.isFetching} onClick={() => void health.refetch()}>
              {i18n.getText("ADMIN_AGENT_CHECK")}</Button>
          </>} />}>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem", minWidth: "17rem", maxWidth: "22rem" }}>
            {!h && !failed ? (
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <BusyIndicator active delay={0} size="S" /><Text>{statusText}</Text>
              </div>
            ) : !h?.paired ? <Text>{statusText}</Text> : (
              <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "0.625rem 1.5rem", alignItems: "center" }}>
                {rows.filter(([, v]) => v).map(([k, v]) => [<Label key={`${k}:k`} showColon>{k}</Label>, <div key={`${k}:v`}>{v}</div>])}
              </div>
            )}
            {state === "Negative" || state === "Critical" ? (
              <Text style={{ color: "var(--sapContent_LabelColor)" }}>
                {i18n.getText(admin ? "SHELL_AGENT_DOWN_ADMIN" : "SHELL_AGENT_DOWN_MEMBER")}
              </Text>
            ) : null}
          </div>
        </ResponsivePopover>,
        document.body,
      ) : null}
    </>
  );
}
