import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Card, CardHeader, DynamicPage, DynamicPageTitle, Icon, MessageStrip, Option, Select, Text, Title, Toolbar, ToolbarItem,
} from "@ui5/webcomponents-react";
import { movesFor, stepState, type PipelineStep } from "@confire/db/pipeline";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { money } from "@confire/ui/money.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { stepLabel, type StepView } from "@confire/ui/timeline/stepView.ts";
import { orpc, useCurrency } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { MoveMenu, useMoveTo } from "./MoveMenu.tsx";

// A list as a board (pipelines spec §5.4): one pipeline's configurations in a column per step, each card
// with its Move to. Columns are the pipeline's active steps, the lost ones last; a fixed step's cards
// move only with their documents, so they have no menu (quoted aside: staff may reopen or lose it, as
// movesFor says). The configurations list and Portal → Requests each draw one behind `?view=board`.

type BoardCard = {
  id: string; name: string; step: string; portal: boolean; customer: string | null;
  value: number | null; inStep: number | null; stepView: StepView;
};

/** ponytail: 500 cards, the rows' own page cap; a pipeline past it needs paging per column. */
const TOP = 500;

export function Board({ source, title, toggle }: {
  /** whose rows: the workspace's own configurations, or the clients' requests */
  source: "configs" | "requests";
  title: string;
  /** the List | Board switch, in the title bar */
  toggle: ReactElement;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const currency = useCurrency();
  const pipelines = useQuery(orpc.pipelines.list.queryOptions());
  const options = (pipelines.data ?? []).filter((p) => p.kind === "config");
  const [picked, setPicked] = useState<string | null>(null);
  const pipeline = options.find((p) => p.id === picked)
    ?? options.find((p) => p.defaultFor === (source === "configs" ? "internal" : "portal")) ?? options[0];

  const input = { query: { select: [], filter: pipeline ? [{ field: "pipeline", op: "eq" as const, value: pipeline.id }] : [], orderby: [] }, top: TOP };
  const configs = useQuery({ ...orpc.configs.rows.queryOptions({ input }), enabled: source === "configs" && !!pipeline });
  const requests = useQuery({ ...orpc.requests.rows.queryOptions({ input }), enabled: source === "requests" && !!pipeline });
  const rows = source === "configs" ? configs : requests;
  const cards: BoardCard[] = useMemo(() => (rows.data?.rows ?? []).map((r) => ({
    id: r.id, name: r.name, step: r.step, portal: r.portal, value: r.value, inStep: r.inStep, stepView: r.stepView,
    customer: "customerName" in r ? r.customerName : r.cardName,
  })), [rows.data]);

  // SAP, off the board's path: one walk over the cards shown, then the rows again if a step moved.
  const ids = useMemo(() => cards.map((c) => c.id).sort(), [cards]);
  // A minute between walks: refocusing the window does not send every card through the agent again.
  const progress = useQuery({ ...orpc.configs.progressMany.queryOptions({ input: { ids } }), enabled: ids.length > 0, retry: false, staleTime: 60_000 });
  useEffect(() => {
    if (progress.data?.changed) void qc.invalidateQueries({ queryKey: (source === "configs" ? orpc.configs.rows : orpc.requests.rows).key() });
  }, [progress.data]);

  const mover = useMoveTo();
  // The reachable steps, plus any step cards still stand on (a Beas step once Beas is gone).
  const steps: PipelineStep[] = (pipeline?.steps ?? []).filter((s) =>
    pipeline!.active.some((a) => a.key === s.key) || cards.some((c) => c.step === s.key));
  const columns = [...steps.filter((s) => s.outcome !== "lost"), ...steps.filter((s) => s.outcome === "lost")];
  const label = (s: PipelineStep) => stepLabel(s, (k) => ui.getText(k));

  return (
    <DynamicPage
      titleArea={
        <DynamicPageTitle heading={<Title>{title}</Title>} actionsBar={
          <Toolbar design="Transparent">
            <ToolbarItem>
              <Select accessibleName={t("BOARD_PIPELINE")} value={pipeline?.id} onChange={(e) => setPicked(e.detail.selectedOption.value ?? null)}>
                {options.map((p) => <Option key={p.id} value={p.id}>{p.name}</Option>)}
              </Select>
            </ToolbarItem>
            <ToolbarItem>{toggle}</ToolbarItem>
          </Toolbar>
        } />
      }>
      {rows.error ? <MessageStrip design="Negative" hideCloseButton>{rows.error.message}</MessageStrip> : null}
      {mover.error ? <MessageStrip design="Negative" hideCloseButton>{mover.error.message}</MessageStrip> : null}
      <BusyIndicator active={rows.isFetching || pipelines.isPending} delay={300} style={{ display: "block" }}>
        <div role="list" aria-label={title}
          style={{ display: "flex", gap: "0.75rem", overflowX: "auto", alignItems: "flex-start", paddingBlockEnd: "1rem" }}>
          {columns.map((s) => {
            const here = cards.filter((c) => c.step === s.key);
            return (
              <section key={s.key} role="listitem" aria-label={label(s)}
                style={{ flex: "0 0 17rem", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.5rem",
                  borderRadius: "var(--sapElement_BorderCornerRadius)", background: "var(--sapGroup_ContentBackground)",
                  border: "1px solid var(--sapGroup_ContentBorderColor)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <StepCell step={{ key: s.key, label: s.label ?? null, state: stepState(steps, { step: s.key, portal: source === "requests" }) }} />
                  <Text style={{ color: "var(--sapContent_LabelColor)" }}>{String(here.length)}</Text>
                </div>
                {s.criteria?.length ? (
                  <Text style={{ fontSize: "var(--sapFontSmallSize)", color: "var(--sapContent_LabelColor)" }}>{s.criteria.join(" · ")}</Text>
                ) : null}
                {here.map((c) => {
                  const moves = movesFor(steps, { step: c.step, portal: c.portal, clientPrivate: false, entered: null }, "staff");
                  const figures = [c.value != null ? money(c.value, currency) : null, c.inStep != null ? t("BOARD_DAYS", String(c.inStep)) : null]
                    .filter(Boolean).join(" · ");
                  return (
                    <Card key={c.id} header={
                      <CardHeader interactive titleText={c.name || t("CONFIG_NEW")} subtitleText={c.customer ?? ""} additionalText={figures}
                        avatar={c.stepView.stalled ? <Icon name="alert" design="Critical" accessibleName={ui.getText("UI_STEP_STALLED")} showTooltip /> : undefined}
                        onClick={() => void navigate({ to: "/$slug/configs/$id", params: { id: c.id } })}
                        action={moves.length ? (
                          <MoveMenu compact moves={moves} steps={steps} portal={c.portal} disabled={mover.pending}
                            onMove={(to) => void mover.run(c.id, to, { steps, portal: c.portal, cardName: c.customer ?? "" }).catch(() => {})} />
                        ) : undefined} />
                    } />
                  );
                })}
              </section>
            );
          })}
        </div>
      </BusyIndicator>
    </DynamicPage>
  );
}
