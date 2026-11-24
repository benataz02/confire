import { createFileRoute, redirect } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { PipelinePage } from "../../../components/pipeline/PipelinePage.tsx";

// Settings → Pipelines' page (pipelines spec §5.7): admins only, as Settings' admin tabs (pipelines.save
// is adminProcedure; this only keeps others off a page they could not save).
export const Route = createFileRoute("/$slug/pipelines/new")({
  head: () => title(t("NAV_SETTINGS")),
  beforeLoad: ({ context, params }) => {
    if (context.me.role !== "admin" && context.me.role !== "owner") throw redirect({ to: "/$slug/settings", params, replace: true });
  },
  component: () => <PipelinePage />,
});
