import type { ReactElement } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { PipelineStep } from "@confire/db/pipeline";
import { stepOptions } from "@confire/ui/timeline/stepView.ts";
import type { FilterField, ListColumn } from "@confire/ui/types.ts";
import type { CellTemplate } from "@confire/ui/list-report/Grid.tsx";
import { Board } from "./Board.tsx";
import { ViewToggle } from "./ViewToggle.tsx";
import { useI18n } from "../../i18n.ts";

type T = (key: string, ...params: string[]) => string;

/** The step columns both lists share (pipelines spec §5.4): Project, Pipeline, Step, Value, In step, and
 *  the hidden Outcome, Turn and Stalled their filters need. `ui` reads the @confire/ui bundle (step words). */
export function listColumns(t: T, ui: (k: string) => string, pipelines: { id: string; name: string; steps: PipelineStep[] }[]): {
  columns: ListColumn[]; filterFields: FilterField[]; cells: Record<string, CellTemplate>;
} {
  const names = new Map(pipelines.map((p) => [p.id, p.name]));
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  return {
    columns: [
      { key: "projectName", label: t("LIST_COL_PROJECT"), type: "string", groupable: true },
      { key: "pipeline", label: t("LIST_COL_PIPELINE"), type: "enum", groupable: true, hidden: pipelines.length < 3,
        options: pipelines.map((p) => ({ value: p.id, label: p.name })) },
      { key: "step", label: t("LIST_COL_STEP"), type: "enum", groupable: true, options: stepOptions(pipelines, ui) },
      { key: "value", label: t("LIST_COL_VALUE"), type: "number" },
      { key: "inStep", label: t("LIST_COL_IN_STEP"), type: "number", integer: true },
      { key: "outcome", label: t("LIST_COL_OUTCOME"), type: "enum", hidden: true,
        options: ["open", "won", "lost"].map((o) => ({ value: o, label: t(`LIST_OUTCOME_${o.toUpperCase()}`) })) },
      { key: "turn", label: t("LIST_COL_TURN"), type: "enum", hidden: true,
        options: ["staff", "client"].map((o) => ({ value: o, label: t(`LIST_TURN_${o.toUpperCase()}`) })) },
      { key: "stalled", label: t("LIST_COL_STALLED"), type: "enum", hidden: true, options: yesNo },
      // The home tiles' links filter on these two (server stepFields).
      { key: "first", label: t("LIST_COL_FIRST"), type: "enum", hidden: true, options: yesNo },
      { key: "ours", label: t("LIST_COL_OURS"), type: "enum", hidden: true, options: yesNo },
    ],
    filterFields: [{ key: "step" }, { key: "outcome" }, { key: "turn" }, { key: "stalled" }],
    cells: {
      pipeline: (row) => <>{names.get(String(row.pipelineId)) ?? ""}</>,
      inStep: (row) => (row.inStep == null ? null : <>{t("BOARD_DAYS", String(row.inStep))}</>),
    },
  };
}

/** A list route's body: the list, or its board behind `?view=board`. */
export function ListBoard({ source, list }: { source: "configs" | "requests"; list: ReactElement }) {
  const i18n = useI18n();
  const board = useRouterState({ select: (s) => (s.location.search as { view?: string }).view === "board" });
  if (!board) return list;
  return <Board source={source} title={i18n.getText(source === "configs" ? "CONFIG_LIST_TITLE" : "NAV_REQUESTS")} toggle={<ListBoard.Toggle />} />;
}

/** The switch: the board is `?view=board`, the list its own filters (which ListReport writes back). */
ListBoard.Toggle = function Toggle() {
  const navigate = useNavigate();
  const board = useRouterState({ select: (s) => (s.location.search as { view?: string }).view === "board" });
  return <ViewToggle board={board} onChange={(b) => void navigate({ to: ".", search: (b ? { view: "board" } : {}) as never })} />;
};
