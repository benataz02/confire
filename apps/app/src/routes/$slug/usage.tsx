import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { UsageReport } from "@confire/ui/UsageReport.tsx";
import { t, title } from "../../head.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// AI usage (admin): this workspace's assistant spend — the drawing is @confire/ui's UsageReport, which
// the admin panel draws for any workspace too.

export const Route = createFileRoute("/$slug/usage")({ head: () => title(t("NAV_AI_USAGE")), component: Usage });

function Usage() {
  const i18n = useI18n();
  const q = useQuery(orpc.assistant.usageReport.queryOptions());
  return <UsageReport report={q.data} error={q.error} getText={(k, ...a) => i18n.getText(k, ...a)} />;
}
