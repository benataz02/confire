import { useMemo } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AiUsage, type AiUsageApi } from "@confire/ui/AiUsage.tsx";
import { t, title } from "../../head.ts";
import { client } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// AI usage (admin): this workspace's in-app assistant spend or its MCP calls, and the AI's action log —
// the drawing is @confire/ui's AiUsage, which the admin panel draws for any workspace too.

export const Route = createFileRoute("/$slug/usage")({ head: () => title(t("NAV_AI_USAGE")), component: Usage });

// Plain functions, not the oRPC proxy: a proxy handed down as a prop is read as a procedure path.
const api: AiUsageApi = {
  assistant: () => client.assistant.usageReport(),
  mcp: () => client.assistant.mcpReport(),
  actions: (source, before) => client.assistant.actions({ source, before }),
};

function Usage() {
  const { slug } = Route.useParams();
  const i18n = useI18n();
  const getText = useMemo(() => (k: string, ...a: string[]) => i18n.getText(k, ...a), [i18n]);
  return <AiUsage api={api} scope={slug} getText={getText} />;
}
