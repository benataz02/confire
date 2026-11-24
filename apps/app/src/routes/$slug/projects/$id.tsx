import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { ProjectPage } from "../../../components/projects/ProjectPage.tsx";

export const Route = createFileRoute("/$slug/projects/$id")({
  head: () => title(t("NAV_PROJECTS")),
  component: function Project() {
    const { id } = Route.useParams();
    return <ProjectPage key={id} id={id} />;
  },
});
