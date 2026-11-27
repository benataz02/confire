import type { DefaultFor, PipelineStep } from "@confire/db/pipeline";
import { stepOptions } from "@confire/ui/timeline/stepView.ts";
import type { FilterField, ListColumn } from "@confire/ui/types.ts";
import { CELL_TEXT, type CellTemplate } from "@confire/ui/list-report/Grid.tsx";
import { formatValue } from "@confire/ui/format.ts";

type T = (key: string, ...params: string[]) => string;

/** The step columns both lists share (pipelines spec §5.4): Pipeline, Step, Value, In step, and
 *  the hidden Outcome, Turn and Stalled their filters need. `ui` reads the @confire/ui bundle (step words).
 *  `currency` is the tenant's local one (useCurrency): quotedValue is the engine's figure, priced off
 *  the model's price list, so it is in that currency whatever DocCurrency the quotation was posted in.
 *  `page` is the list's own pipeline (Configurations: the internal default, Requests: the portal one, as
 *  Board picks it): the Step filter offers its steps only. */
export function listColumns(t: T, ui: (k: string) => string, pipelines: { id: string; name: string; defaultFor: DefaultFor | null; steps: PipelineStep[] }[], page: DefaultFor, currency?: string): {
  columns: ListColumn[]; filterFields: FilterField[]; cells: Record<string, CellTemplate>;
} {
  const names = new Map(pipelines.map((p) => [p.id, p.name]));
  const own = pipelines.filter((p) => p.defaultFor === page);
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  return {
    columns: [
      { key: "pipeline", label: t("LIST_COL_PIPELINE"), type: "enum", groupable: true, hidden: pipelines.length < 3,
        options: pipelines.map((p) => ({ value: p.id, label: p.name })) },
      { key: "step", label: t("LIST_COL_STEP"), type: "enum", groupable: true, options: stepOptions(own.length ? own : pipelines, ui) },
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
      // The SAP lists' DocTotal + DocCurrency (Grid's unitField), with the unit off the tenant, not the row.
      value: (row) => {
        const text = formatValue(row.value, "number");
        return text ? <span className={CELL_TEXT}>{currency ? `${text} ${currency}` : text}</span> : null;
      },
      inStep: (row) => (row.inStep == null ? null : <>{t("BOARD_DAYS", String(row.inStep))}</>),
    },
  };
}
