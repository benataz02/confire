import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ListReport } from "@confire/ui/list-report/ListReport.tsx";
import { useListView } from "@confire/ui/views/useListView.ts";
import { stepOptions } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { ListFeature, ListQuery, Row } from "@confire/ui/types.ts";
import type { TextFn } from "../../../features/documents/labels.ts";
import { useI18n } from "../../../i18n.ts";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { meQuery, orpc } from "../../../orpc.ts";
import { useBoardView, ViewToggle } from "@confire/ui/list-report/ViewToggle.tsx";
import { Board } from "../../../features/projects/Board.tsx";

// Projects (spec §9): the company's projects, one configuration each, with personal views on top of
// the declared ones. Buyers and owners start new ones from the catalog.

export const Route = createFileRoute("/$slug/requests/")({
  // A hovered link warms the views the list waits on; not awaited, so a click never waits for it.
  loader: ({ context }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, "portal:projects")),
  component: Projects,
});

/** journeyOf's next moves (@confire/db/lifecycle), in its order: the home tiles open this list on them. */
const NEXT = ["finish", "changes", "answer", "review", "progress", "done", "lost"];

/** Not yet quoted or closed: a draft, or with either side before the quote. "Created by me" is the same, the user's own. */
const OPEN = ["finish", "changes", "review"];

/** `steps`: the Step filter's options, the company's (projects.steps). */
const projectsFeature = (t: TextFn, supplier: string, steps: { value: string; label: string }[]): ListFeature => ({
  tableId: "portal:projects",
  title: t("PORTAL_PROJECTS"),
  columns: [
    { key: "name", label: t("PORTAL_PROJECT") },
    { key: "modelName", label: t("PORTAL_PRODUCT"), groupable: true },
    {
      key: "step", label: t("PORTAL_STATUS"), type: "enum", width: 180, groupable: true,
      options: steps,
    },
    { key: "createdBy", label: t("PORTAL_CREATED_BY"), groupable: true },
    { key: "updatedAt", label: t("PORTAL_LAST_CHANGED"), type: "date", width: 150 },
  ],
  // `mine` is no column: the server computes it per caller, for "Created by me".
  filterFields: [
    { key: "name" }, { key: "step" }, { key: "modelName" },
    { key: "mine", label: t("PORTAL_VIEW_MINE"), type: "enum", visible: false, options: [{ value: "yes", label: t("PORTAL_VIEW_MINE") }] },
    {
      key: "next", label: t("PORTAL_HOME_COL_NEXT"), type: "enum", visible: false,
      options: NEXT.map((n) => ({ value: n, label: t(`PORTAL_LIST_NEXT_${n.toUpperCase()}`, supplier) })),
    },
  ],
  // Code, not seeded rows: the portal shows personal views only (spec §9), never the tenant's shared ones.
  systemViews: [
    { key: "all", name: t("PORTAL_VIEW_ALL"), state: null, isDefault: true },
    { key: "open", name: t("PORTAL_VIEW_OPEN"), state: { filterValues: { next: OPEN } } },
    { key: "mine", name: t("PORTAL_VIEW_MINE"), state: { filterValues: { next: OPEN, mine: ["yes"] } } },
  ],
});

function Projects() {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const ui = useUiI18n();
  const me = useQuery(meQuery).data;
  const steps = useQuery(orpc.projects.steps.queryOptions());
  const role = me?.company?.role;
  const [query, setQuery] = useState<ListQuery | null>(null);
  const board = useBoardView();
  const data = useListView(
    {
      ...orpc.projects.rows.infiniteOptions({
        input: (skip: number | undefined) => ({ query: query!, top: 100, ...(skip ? { skip } : {}) }),
        initialPageParam: undefined as number | undefined,
        getNextPageParam: (last) => last.nextSkip,
      }),
      enabled: !!query && !board,
    },
    // A viewer may not start a project.
    { route: "/requests", keyOf: (r) => r.id, ...(role === "viewer" ? {} : { create: "/requests/new" }) },
  );
  return (
    <ListReport feature={projectsFeature(t, me?.tenant.name ?? "", stepOptions(steps.data ?? [], (k) => ui.getText(k)))} data={data} onQuery={setQuery}
      keyOf={(r) => String(r.id)} cellTemplates={{ step: (row: Row) => <StepCell step={row.stepView as never} /> }}
      viewSwitch={<ViewToggle />}
      content={board ? <Board title={t("PORTAL_PROJECTS")} query={query} toggle={<ViewToggle />} /> : undefined} />
  );
}
