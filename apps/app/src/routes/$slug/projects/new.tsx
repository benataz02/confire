import { createFileRoute } from "@tanstack/react-router";
import { t, title } from "../../../head.ts";
import { ProjectPage } from "../../../components/projects/ProjectPage.tsx";

export const Route = createFileRoute("/$slug/projects/new")({ head: () => title(t("NAV_PROJECTS")), component: () => <ProjectPage /> });
