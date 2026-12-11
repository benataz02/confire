import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BusyIndicator, Button, Label, ObjectStatus, ResponsivePopover, Text } from "@ui5/webcomponents-react";
import { formatDateTime } from "@confire/ui/format/format.ts";
import { useEntityNav } from "@confire/ui/shell/EntityLink.tsx";
import { meQuery, orpc } from "../orpc.ts";
import { useI18n } from "../i18n.ts";

/** The ShellBar's SAP connection: a plug with a green or red badge off the agent's /health (unplugged while
 *  SAP is unreachable, so the state is not colour alone), and a popover with what the agent serves this
 *  workspace. A read also stores the agent's Beas flag server-side: when it differs from `me.beas`, `me` is
 *  re-read and the nav's Beas pages follow the agent. A Button, as the ShellBar's `assistant` slot takes only
 *  buttons; `slot` is the one the ShellBar's React wrapper hands each child (`assistant`, or `content` while
 *  the search is collapsed): an element without it is never drawn. */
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
  const state = !h?.paired ? "None" : h.connected ? "Positive" : "Negative";
  // A failed read shows from its first failure, not after the QueryClient's retries.
  const failed = health.error ?? health.failureReason;
  const statusText = !h ? failed?.message ?? i18n.getText("SHELL_AGENT_CHECKING")
    : !h.paired ? i18n.getText("ADMIN_AGENT_NOT_PAIRED")
    : i18n.getText(h.connected ? "ADMIN_AGENT_CONNECTED" : "ADMIN_AGENT_NOT_CONNECTED");
  // Only what this workspace has: what the agent says it serves.
  const list = (...v: (string | false | undefined)[]) => v.filter(Boolean).join(", ");
  const services = list(h?.services?.b1 && "SAP Business One", h?.services?.beas && "Beas");
  const printing = list(h?.services?.print.gateway && i18n.getText("ADMIN_AGENT_PRINT_GATEWAY"),
    h?.services?.print.crystal && i18n.getText("ADMIN_AGENT_PRINT_DIRECT"));
  const rows: [string, string][] = [
    [i18n.getText("ADMIN_AGENT_COMPANY"), h?.companyDb ?? ""],
    [i18n.getText("SHELL_AGENT_SERVICES"), services],
    [i18n.getText("ADMIN_AGENT_PRINTING"), printing],
    [i18n.getText("SHELL_AGENT_LAST_OK"), h?.lastOkAt ? formatDateTime(h.lastOkAt, "seconds") : ""],
  ];

  return (
    <>
      {/* The plug and its badge take the state's colour (global.css confire-agent-dot). */}
      <Button slot={slot} data-hide-order="100" design="Transparent" icon={state === "Negative" ? "disconnected" : "connected"}
        className={`confire-agent-dot confire-agent-dot-${state}`}
        tooltip={`${title}: ${statusText}`} accessibleName={`${title}: ${statusText}`}
        accessibilityAttributes={{ hasPopup: "dialog", expanded: !!opener }}
        onClick={(e) => { setOpener(opener ? null : e.currentTarget as HTMLElement); void health.refetch(); }} />
      {/* Out of the ShellBar: an unslotted child of it is never drawn. */}
      {opener ? createPortal(
        <ResponsivePopover open opener={opener} headerText={title} placement="Bottom" onClose={() => setOpener(null)}
          footer={<Bar design="Footer" endContent={<>
            {/* Pairing, the print engine and the agent's update are the admins' (Settings → SAP agent). */}
            {admin ? <Button design="Transparent" icon="action-settings" onClick={() => { setOpener(null); go("/settings"); }}>
              {i18n.getText("NAV_SETTINGS")}</Button> : null}
            <Button design="Transparent" icon="refresh" disabled={health.isFetching} onClick={() => void health.refetch()}>
              {i18n.getText("ADMIN_AGENT_CHECK")}</Button>
          </>} />}>
          <div className="confire-agent-pop">
            {!h ? (failed ? <Text>{statusText}</Text>
              : <div className="confire-agent-checking"><BusyIndicator active delay={0} size="S" /><Text>{statusText}</Text></div>)
              : !h.paired ? <Text>{statusText}</Text>
              : <>
                <ObjectStatus state={state} showDefaultIcon>{statusText}</ObjectStatus>
                {/* The state above is the red; the error is its detail (CLAUDE.md: never a red strip). */}
                {h.error ? <Text>{h.error}</Text> : null}
                <dl>
                  {rows.filter(([, v]) => v).map(([k, v]) => (
                    <div key={k}><dt><Label showColon>{k}</Label></dt><dd><Text>{v}</Text></dd></div>
                  ))}
                </dl>
              </>}
          </div>
        </ResponsivePopover>,
        document.body,
      ) : null}
    </>
  );
}
