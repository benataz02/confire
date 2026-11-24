import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { ConfigProcessPage } from "../../../components/configurator/ConfigProcessPage.tsx";

export const Route = createFileRoute("/$slug/configs/new")({
  head: () => title(t("NAV_CONFIGS")),
  // ?project=<id>: the project page's New configuration files it there.
  validateSearch: (s: Record<string, unknown>): { project?: string } => (typeof s.project === "string" ? { project: s.project } : {}),
  component: function NewConfig() {
    const { project } = Route.useSearch();
    return <ConfigProcessPage new projectId={project} />;
  },
});
