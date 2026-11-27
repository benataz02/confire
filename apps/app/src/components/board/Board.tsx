import { useEffect, useMemo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BusyIndicator, Card, Icon, MessageStrip, ObjectStatus, Text, Title } from "@ui5/webcomponents-react";
import { movesFor, stepColor, stepState, type PipelineStep } from "@confire/db/pipeline";
import { retryError } from "@confire/ui/confirm.ts";
import { formatLocale, parseIsoDate } from "@confire/ui/format.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { money } from "@confire/ui/money.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { stepCountLabel, stepLabel, type StepView } from "@confire/ui/timeline/stepView.ts";
import type { ListQuery } from "@confire/ui/types.ts";
import { orpc, useCurrency } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { MoveMenu, useMoveTo } from "./MoveMenu.tsx";

// A list as a board (pipelines spec §5.4): one pipeline's configurations in a column per step, each card
// with its Move to. Columns are the pipeline's active steps, the lost ones last; a fixed step's cards
// move only with their documents, so they have no menu (quoted aside: staff may reopen or lose it, as
// movesFor says). The configurations list and Portal → Requests each draw one behind `?view=board`, in
// the grid's place under the list's own filter bar: the rows are the list's query.
// The pipeline is the page's (Configurations: the internal default, Requests: the portal one), unless
// the filter bar narrows to another — a board's columns are one pipeline's steps.

type BoardCard = {
  id: string; name: string; step: string; portal: boolean; customer: string | null;
  value: number | null; inStep: number | null; stepView: StepView;
};

/** ponytail: 500 cards, the rows' own page cap; a pipeline past it needs paging per column. */
const TOP = 500;
/** A due date this close is Critical. ponytail: one week for everyone; a workspace setting if lead times differ. */
const DUE_SOON_DAYS = 7;
const SMALL = { fontSize: "var(--sapFontSmallSize)", color: "var(--sapContent_LabelColor)" };

/** An ordered or in-production card's due date (progressMany's `due`: SAP's ShipDate, Beas's DeliveryDate)
 *  as its status: past it Negative, within DUE_SOON_DAYS Critical. */
function dueStatus(iso: string | undefined) {
  const d = iso ? parseIsoDate(iso) : null;
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  const label = d.toLocaleDateString(formatLocale(), { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  return { label, state: days < 0 ? "Negative" as const : days <= DUE_SOON_DAYS ? "Critical" as const : "None" as const };
}

export function Board({ source, title, query, toggle }: {
  /** whose rows: the workspace's own configurations, or the clients' requests */
  source: "configs" | "requests";
  title: string;
  /** the list's query (filter bar, search, sort); null until its view resolves */
  query: ListQuery | null;
  /** the List | Board switch, last in the bar as on the grid */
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
  const narrowed = query?.filter.find((c) => c.field === "pipeline");
  const wanted = narrowed ? [narrowed.value].flat()[0] : undefined;
  const pipeline = options.find((p) => p.id === wanted)
    ?? options.find((p) => p.defaultFor === (source === "configs" ? "internal" : "portal")) ?? options[0];

  const input = {
    query: { ...query!, filter: [...(query?.filter ?? []).filter((c) => c.field !== "pipeline"), { field: "pipeline", op: "eq" as const, value: pipeline?.id ?? "" }] },
    top: TOP,
  };
  const ready = !!query && !!pipeline;
  const configs = useQuery({ ...orpc.configs.rows.queryOptions({ input }), enabled: source === "configs" && ready });
  const requests = useQuery({ ...orpc.requests.rows.queryOptions({ input }), enabled: source === "requests" && ready });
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
  // A failed walk is said, once per failure, with a Retry; the board's cards stand as they were.
  useEffect(() => {
    if (!progress.error) return;
    void retryError({ title: t("BOARD_PROGRESS_FAILED"), message: progress.error.message })
      .then((retry) => { if (retry) void progress.refetch(); });
  }, [progress.errorUpdatedAt]);

  const mover = useMoveTo();
  // The reachable steps, plus any step cards still stand on (a Beas step once Beas is gone).
  const steps: PipelineStep[] = (pipeline?.steps ?? []).filter((s) =>
    pipeline!.active.some((a) => a.key === s.key) || cards.some((c) => c.step === s.key));
  const columns = [...steps.filter((s) => s.outcome !== "lost"), ...steps.filter((s) => s.outcome === "lost")];
  const label = (s: PipelineStep) => stepLabel(s, (k) => ui.getText(k));
  const error = rows.error ?? mover.error;

  return (
    // The list frame's whole height: the bar, then the columns, which scroll sideways as a strip and
    // each down on its own, so the bar and every column's totals stay put.
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* No Header shadow (the Bar's own separator): the columns flow on from the bar. */}
      <Bar style={{ boxShadow: "none" }}
        startContent={
          <>
            <Title level="H5">{title} ({rows.data?.total ?? cards.length})</Title>
            {rows.isFetching || pipelines.isPending ? <BusyIndicator active size="S" delay={300} /> : null}
          </>
        }
        // A component child of a Bar slot drops its `slot` (Grid's toolbar says why): the div keeps it.
        endContent={<div style={{ display: "flex", alignItems: "center" }}>{toggle}</div>}
      />
      {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip> : null}
      {/* No top padding: the bar's own centring gap (its height less its controls') is the gap above
          the columns too, so the title and switch sit as far from the columns as from the top. */}
      <div role="list" aria-label={title}
        style={{ flex: 1, minHeight: 0, display: "flex", gap: "0.75rem", overflow: "auto", padding: "0 0.75rem 0.75rem", alignItems: "stretch" }}>
        {columns.map((s) => {
          const here = cards.filter((c) => c.step === s.key);
          const total = here.reduce((sum, c) => sum + (c.value ?? 0), 0);
          return (
            <section key={s.key} role="listitem" aria-label={label(s)}
              style={{ flex: "0 0 18rem", display: "flex", flexDirection: "column", minHeight: 0,
                borderRadius: "var(--sapTile_BorderCornerRadius)", background: "var(--sapBackgroundColor)" }}>
              <header style={{ display: "flex", flexDirection: "column", gap: "0.375rem", padding: "0.75rem 0.75rem 0.125rem" }}>
                {/* "3 Drafts" in the step's colour, the column's value where a count tag stood. */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <StepCell step={{ key: s.key, label: stepCountLabel(s, here.length, (k) => ui.getText(k)), state: stepState(steps, { step: s.key, portal: source === "requests" }), color: stepColor(steps, s.key) }} />
                  <Title level="H6" size="H5" wrappingType="None">{money(total, currency)}</Title>
                </div>
                {s.criteria?.length ? (
                  <Text style={{ fontSize: "var(--sapFontSmallSize)", color: "var(--sapContent_LabelColor)" }}>{s.criteria.join(" · ")}</Text>
                ) : null}
              </header>
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.375rem 0.5rem 0.5rem" }}>
                {here.map((c) => {
                  const moves = movesFor(steps, { step: c.step, portal: c.portal, clientPrivate: false, entered: null }, "staff");
                  const stalled = !!c.stepView.stalled;
                  const due = dueStatus(progress.data?.due[c.id]);
                  // The walk still out: a shimmer where an ordered or in-production card's date will land (dueOf's steps).
                  const dating = progress.isLoading && (c.step === "ordered" || c.step === "in_production");
                  return (
                    // One part: the title is the card's button, stretched over it (global.css' confire-board-card),
                    // the Move menu above. Who and how much, then when it is due and days in step; a stalled
                    // card wears the alert.
                    <Card key={c.id} accessibleName={c.name || t("CONFIG_NEW")}>
                      <div className="confire-board-card" style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                        <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem" }}>
                          {stalled ? (
                            <Icon name="alert" accessibleName={ui.getText("UI_STEP_STALLED")} showTooltip
                              style={{ color: "var(--sapCriticalElementColor)", flex: "none", marginTop: "0.0625rem" }} />
                          ) : null}
                          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
                              <button type="button" className="confire-board-card-open"
                                onClick={() => void navigate({ to: "/$slug/configurations/$id", params: { id: c.id } })}>
                                {c.name || t("CONFIG_NEW")}
                              </button>
                              {c.value != null ? <Text style={{ ...SMALL, flex: "none" }}>{money(c.value, currency)}</Text> : null}
                            </div>
                            {c.customer ? <Text style={SMALL}>{c.customer}</Text> : null}
                          </div>
                          {moves.length ? (
                            <div className="confire-board-card-action">
                              <MoveMenu compact moves={moves} steps={steps} portal={c.portal} disabled={mover.pending}
                                onMove={(to) => void mover.run(c.id, to, { steps, portal: c.portal, cardName: c.customer ?? "" }).catch(() => {})} />
                            </div>
                          ) : null}
                        </div>
                        {due || dating || c.inStep != null ? (
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                            {due ? (
                              // Overdue is inverted, the one loud mark on a column; due soon is Critical text.
                              <ObjectStatus state={due.state} inverted={due.state === "Negative"}
                                icon={<Icon name={due.state === "Negative" ? "alert" : "appointment-2"} mode="Decorative" />}
                                stateAnnouncementText={due.state === "Critical" ? t("BOARD_DUE_SOON") : undefined}>
                                {t(due.state === "Negative" ? "BOARD_OVERDUE" : "BOARD_DUE", due.label)}
                              </ObjectStatus>
                            ) : dating ? (
                              // ObjectPageSkeleton's bar at the ObjectStatus' own height (its 1rem icon and line box).
                              <span aria-hidden="true" className="confire-op-skel-bar" style={{ width: "6rem", height: "1rem" }} />
                            ) : <span />}
                            {c.inStep != null ? (
                              <Text title={t("BOARD_DAYS_IN_STEP", String(c.inStep))} style={SMALL}>{t("BOARD_DAYS", String(c.inStep))}</Text>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
