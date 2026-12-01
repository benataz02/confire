import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Button, FlexBox, Input, Label, MessageStrip, ProgressIndicator, Switch, Text,
} from "@ui5/webcomponents-react";
import { money } from "@confire/ui/money.ts";
import { toast } from "@confire/ui/toast.ts";
import { useI18n } from "../../i18n.ts";
import { orpc } from "../../orpc.ts";
import { Block } from "./Block.tsx";

// Settings → Assistant (assistant spec §4.7): the workspace's switch, saying where the data goes, the
// workspace's half of auto mode for SAP writes (b1-tools spec §5.7), External AI (MCP) with its connector
// address (assistant spec §4.10), and this month's spend against the limit. The operator reads across workspaces with SQL (DEPLOY.md).

export function AssistantSettings() {
  return (
    <>
      <SwitchCard />
      <AutoWriteCard />
      <McpCard />
      <UsageCard />
    </>
  );
}

function SwitchCard() {
  const i18n = useI18n();
  const qc = useQueryClient();
  const q = useQuery(orpc.assistant.settings.queryOptions());
  const save = useMutation(orpc.assistant.saveSettings.mutationOptions({
    onSuccess: () => {
      toast(i18n.getText("ASSISTANT_SAVED"));
      void qc.invalidateQueries({ queryKey: orpc.assistant.key() });
    },
  }));
  return (
    <Block id="assistant-switch" title={i18n.getText("ASSISTANT_SWITCH")} subtitle={i18n.getText("ASSISTANT_SWITCH_SUB")}
      actions={q.data ? (
        <Switch checked={save.isPending ? save.variables?.assistant : q.data.assistant} disabled={save.isPending}
          accessibleName={i18n.getText("ASSISTANT_SWITCH")}
          onChange={(e) => save.mutate({ assistant: e.target.checked })} />
      ) : undefined}>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip>
        : !q.data ? <BusyIndicator active /> : null}
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      {q.data?.assistant && !q.data.available
        ? <MessageStrip design="Critical" hideCloseButton>{i18n.getText("ASSISTANT_SWITCH_NO_KEY")}</MessageStrip> : null}
      <Text>{i18n.getText("ASSISTANT_SWITCH_INFO")}</Text>
    </Block>
  );
}

/** Whether a user may switch the assistant's SAP writes to auto. Off stops it at once for everyone;
 *  each user still turns it on for themselves beside the chat box. */
function AutoWriteCard() {
  const i18n = useI18n();
  const qc = useQueryClient();
  const q = useQuery(orpc.assistant.settings.queryOptions());
  const save = useMutation(orpc.assistant.saveSettings.mutationOptions({
    onSuccess: () => {
      toast(i18n.getText("ASSISTANT_SAVED"));
      void qc.invalidateQueries({ queryKey: orpc.assistant.key() });
    },
  }));
  return (
    <Block id="assistant-auto" title={i18n.getText("ASSISTANT_AUTO")} subtitle={i18n.getText("ASSISTANT_AUTO_SUB")}
      actions={q.data ? (
        <Switch checked={save.isPending ? save.variables?.b1AutoWrite : q.data.b1AutoWrite} disabled={save.isPending}
          accessibleName={i18n.getText("ASSISTANT_AUTO")}
          onChange={(e) => save.mutate({ assistant: q.data.assistant, b1AutoWrite: e.target.checked })} />
      ) : undefined}>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      <Text>{i18n.getText("ASSISTANT_AUTO_INFO")}</Text>
      <Text style={{ color: "var(--sapContent_LabelColor)" }}>{i18n.getText("ASSISTANT_AUTO_SAP_USER")}</Text>
    </Block>
  );
}

/** The users' own Claude or ChatGPT over MCP: off until an admin turns it on. The address is the same
 *  for every workspace; the sign-in says whose. */
function McpCard() {
  const i18n = useI18n();
  const qc = useQueryClient();
  const q = useQuery(orpc.assistant.settings.queryOptions());
  const save = useMutation(orpc.assistant.saveSettings.mutationOptions({
    onSuccess: () => {
      toast(i18n.getText("ASSISTANT_SAVED"));
      void qc.invalidateQueries({ queryKey: orpc.assistant.key() });
    },
  }));
  const on = save.isPending ? save.variables?.mcp : q.data?.mcp;
  return (
    <Block id="assistant-mcp" title={i18n.getText("ASSISTANT_MCP")} subtitle={i18n.getText("ASSISTANT_MCP_SUB")}
      actions={q.data ? (
        <Switch checked={on} disabled={save.isPending} accessibleName={i18n.getText("ASSISTANT_MCP")}
          onChange={(e) => save.mutate({ assistant: q.data.assistant, mcp: e.target.checked })} />
      ) : undefined}>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      <Text>{i18n.getText("ASSISTANT_MCP_INFO")}</Text>
      {q.data && on ? (
        <FlexBox direction="Column" style={{ gap: "0.25rem" }}>
          <Label for="mcp-url">{i18n.getText("ASSISTANT_MCP_ADDRESS")}</Label>
          <FlexBox style={{ gap: "0.5rem" }}>
            <Input id="mcp-url" readonly value={q.data.mcpUrl} style={{ flex: 1 }} />
            <Button icon="copy" onClick={() => void navigator.clipboard.writeText(q.data.mcpUrl).then(() => toast(i18n.getText("ASSISTANT_MCP_COPIED")))}>
              {i18n.getText("ASSISTANT_MCP_COPY")}
            </Button>
          </FlexBox>
          <Text style={{ color: "var(--sapContent_LabelColor)" }}>{i18n.getText("ASSISTANT_MCP_HOW")}</Text>
          <FlexBox wrap="Wrap" style={{ gap: "0.5rem" }}>
            {/* Claude's documented install link opens its add-connector dialog prefilled; the user confirms there. */}
            <Button design="Emphasized" icon="add" onClick={() => window.open(
              `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Confire&connectorUrl=${encodeURIComponent(q.data.mcpUrl)}`,
              "_blank", "noopener")}>
              {i18n.getText("ASSISTANT_MCP_CLAUDE")}
            </Button>
            {/* ChatGPT has no prefill link (openai-apps-sdk-examples#223): copy the address, open its Plugins page. */}
            <Button icon="add" onClick={() => {
              // Copy first: the write is refused once the new tab has taken focus.
              void navigator.clipboard.writeText(q.data.mcpUrl).then(() => toast(i18n.getText("ASSISTANT_MCP_CHATGPT_COPIED")));
              window.open("https://chatgpt.com/plugins", "_blank", "noopener");
            }}>
              {i18n.getText("ASSISTANT_MCP_CHATGPT")}
            </Button>
            <Button icon="command-line-interfaces" onClick={() => void navigator.clipboard
              .writeText(`claude mcp add --transport http confire ${q.data.mcpUrl}`)
              .then(() => toast(i18n.getText("ASSISTANT_MCP_CODE_COPIED")))}>
              {i18n.getText("ASSISTANT_MCP_CODE")}
            </Button>
          </FlexBox>
        </FlexBox>
      ) : null}
    </Block>
  );
}

function UsageCard() {
  const i18n = useI18n();
  const q = useQuery(orpc.assistant.usage.queryOptions());
  const u = q.data;
  const share = u && u.limit > 0 ? (u.cost / u.limit) * 100 : 0;
  return (
    <Block id="assistant-usage" title={i18n.getText("ASSISTANT_USAGE")} subtitle={i18n.getText("ASSISTANT_USAGE_SUB")}>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip>
        : !u ? <BusyIndicator active />
        : (
          <>
            <ProgressIndicator value={Math.min(100, share)} accessibleName={i18n.getText("ASSISTANT_USAGE")}
              valueState={share >= 100 ? "Negative" : share >= 80 ? "Critical" : "None"}
              displayValue={i18n.getText("ASSISTANT_USAGE_OF", money(u.cost, "USD"), money(u.limit, "USD"))} />
            <Label>{i18n.getText("ASSISTANT_ASSISTED", String(u.assisted))}</Label>
            <Text style={{ color: "var(--sapContent_LabelColor)" }}>{i18n.getText("ASSISTANT_MODEL", u.model)}</Text>
          </>
        )}
    </Block>
  );
}
