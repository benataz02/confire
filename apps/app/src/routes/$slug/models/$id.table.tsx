import { createFileRoute } from "@tanstack/react-router";
import { TablePage } from "../../../features/model-builder/TablePage.tsx";
import { tableSearch } from "../../../features/model-builder/paramRoute.ts";

export const Route = createFileRoute("/$slug/models/$id/table")({
  validateSearch: tableSearch,
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  return <TablePage key={search.key} search={search} />;
}
