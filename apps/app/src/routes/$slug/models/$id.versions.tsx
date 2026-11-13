import { createFileRoute } from "@tanstack/react-router";
import { VersionsPage, type VersionsSearch } from "../../../components/model-builder/VersionsPage.tsx";

// Inside the $id layout, so the builder's record stays alive here: opening Versions is not leaving
// the model, and a restore writes into that record.
export const Route = createFileRoute("/$slug/models/$id/versions")({
  validateSearch: (s: Record<string, unknown>): VersionsSearch => {
    const v = Number(s.v);
    return {
      ...(Number.isInteger(v) && v > 0 ? { v } : {}),
      ...(s.vs === "current" ? { vs: "current" as const } : {}),
    };
  },
  component: Page,
});

function Page() {
  return <VersionsPage search={Route.useSearch()} />;
}
