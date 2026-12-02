import { useState, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bar, BusyIndicator, Button, Card, Icon, Menu, MenuItem, MessageStrip, ObjectStatus, Option, Select, Text, Title } from "@ui5/webcomponents-react";
import { dealStepLabel, outcomeOf, pipelineName, type DealStep } from "@confire/db/crm";
import { money } from "@confire/ui/format/money.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { ListQuery } from "@confire/ui/types.ts";
import { orpc, useCurrency } from "../../orpc.ts";
import { useCrmInvalidate, useT } from "./shared.tsx";

// The deals as a board (CRM spec 2026-11-23 §5.3): one pipeline as columns — open and won steps in order,
// lost last — each card with its Move to, the configurations board's pattern (components/board). No drag:
// a move is a menu pick, and any step of the pipeline is a valid target.

/** ponytail: 500 cards, the rows' page cap; paging per column when a pipeline outgrows it. */
const TOP = 500;
const SMALL = { fontSize: "var(--sapFontSmallSize)", color: "var(--sapContent_LabelColor)" };

export type PipelineRow = { id: string; name: string; steps: DealStep[]; isDefault: boolean };

const stepIcon = (s: DealStep) => (outcomeOf(s) === "won" ? "sys-enter-2" : outcomeOf(s) === "lost" ? "sys-cancel-2" : "circle-task");

/** "Move to ▾" over every other step of the pipeline. */
export function DealMoveMenu({ steps, current, onMove, disabled, compact }: {
  steps: DealStep[]; current: string; onMove: (to: string) => void; disabled?: boolean; compact?: boolean;
}) {
  const t = useT();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button design={compact ? "Transparent" : "Default"} icon={compact ? "process" : undefined} endIcon={compact ? undefined : "slim-arrow-down"}
        disabled={disabled} tooltip={compact ? t("CRM_MOVE_TO") : undefined} accessibleName={t("CRM_MOVE_TO")} accessibilityAttributes={{ hasPopup: "menu" }}
        onClick={(e) => { e.stopPropagation(); setOpener(e.currentTarget as HTMLElement); }}>
        {compact ? null : t("CRM_MOVE_TO")}
      </Button>
      {opener ? (
        <Menu open opener={opener} onClose={() => setOpener(null)} onItemClick={(e) => onMove((e.detail.item as HTMLElement).dataset.to!)}>
          {steps.filter((s) => s.key !== current).map((s) => <MenuItem key={s.key} data-to={s.key} icon={stepIcon(s)} text={dealStepLabel(s, t)} />)}
        </Menu>
      ) : null}
    </>
  );
}

export function useMoveDeal() {
  const t = useT();
  const invalidate = useCrmInvalidate();
  return useMutation(orpc.crm.deals.move.mutationOptions({
    onSuccess: (_r, input) => { invalidate(); toast(t("CRM_DEAL_MOVED")); void input; },
  }));
}

export function DealBoard({ query, pipelines, pipelineId, onPipeline, title, toggle }: {
  query: ListQuery | null; pipelines: PipelineRow[]; pipelineId: string; onPipeline: (id: string) => void; title: string; toggle: ReactElement;
}) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const pipeline = pipelines.find((p) => p.id === pipelineId) ?? pipelines[0];
  const input = { query: { ...query!, filter: [...(query?.filter ?? []), { field: "pipelineId", op: "eq" as const, value: pipeline?.id ?? "" }] }, top: TOP };
  const rows = useQuery({ ...orpc.crm.deals.rows.queryOptions({ input }), enabled: !!query && !!pipeline });
  const move = useMoveDeal();
  if (!pipeline) return null;
  const steps = pipeline.steps;
  const columns = [...steps.filter((s) => outcomeOf(s) !== "lost"), ...steps.filter((s) => outcomeOf(s) === "lost")];
  const cards = rows.data?.rows ?? [];
  const error = rows.error ?? move.error;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Bar style={{ boxShadow: "none" }}
        startContent={
          <>
            <Title level="H5">{title} ({rows.data?.total ?? cards.length})</Title>
            {pipelines.length > 1 ? (
              <Select accessibleName={t("CRM_PIPELINE")} onChange={(e) => onPipeline(e.detail.selectedOption.dataset.id!)}>
                {pipelines.map((p) => <Option key={p.id} data-id={p.id} selected={p.id === pipeline.id}>{pipelineName(p.name, t)}</Option>)}
              </Select>
            ) : <Text style={SMALL}>{pipelineName(pipeline.name, t)}</Text>}
            {rows.isFetching ? <BusyIndicator active size="S" delay={300} /> : null}
          </>
        }
        endContent={<div style={{ display: "flex", alignItems: "center" }}>{toggle}</div>}
      />
      {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip> : null}
      <div role="list" aria-label={title}
        style={{ flex: 1, minHeight: 0, display: "flex", gap: "0.75rem", overflow: "auto", padding: "0 0.75rem 0.75rem", alignItems: "stretch" }}>
        {columns.map((s) => {
          const here = cards.filter((c) => c.step === s.key);
          const total = here.reduce((sum, c) => sum + (c.value ?? 0), 0);
          return (
            <section key={s.key} role="listitem" aria-label={dealStepLabel(s, t)}
              style={{ flex: "0 0 18rem", display: "flex", flexDirection: "column", minHeight: 0,
                borderRadius: "var(--sapTile_BorderCornerRadius)", background: "var(--sapBackgroundColor)" }}>
              <header style={{ display: "flex", flexDirection: "column", gap: "0.375rem", padding: "0.75rem 0.75rem 0.125rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <ObjectStatus state={outcomeOf(s) === "won" ? "Positive" : outcomeOf(s) === "lost" ? "Negative" : "None"}
                    icon={<Icon name={stepIcon(s)} mode="Decorative" />}>
                    {dealStepLabel(s, t)} · {here.length}
                  </ObjectStatus>
                  <Title level="H6" size="H5" wrappingType="None" style={{ fontVariantNumeric: "tabular-nums" }}>{money(total, currency)}</Title>
                </div>
                {s.criteria?.length ? <Text style={SMALL} title={s.criteria.join("\n")}>{t("CRM_PASSED_WHEN")}: {s.criteria.join(" · ")}</Text> : null}
              </header>
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.375rem 0.5rem 0.5rem" }}>
                {here.map((c) => (
                  <Card key={c.id} accessibleName={c.name}>
                    <div className="confire-board-card confire-board-card-body" style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem" }}>
                        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
                            <button type="button" className="confire-board-card-open"
                              onClick={() => void navigate({ to: "/$slug/crm/deals/$id", params: { id: c.id } })}>{c.name}</button>
                            {c.value != null ? <span className="confire-board-small" style={{ flex: "none", fontVariantNumeric: "tabular-nums" }}>{money(c.value, currency)}</span> : null}
                          </div>
                          <span className="confire-board-small">{c.companyName}</span>
                        </div>
                        <div className="confire-board-card-action">
                          <DealMoveMenu compact steps={steps} current={c.step} disabled={move.isPending}
                            onMove={(to) => move.mutate({ id: c.id, to })} />
                        </div>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                        {c.stalled === "yes"
                          ? <ObjectStatus state="Critical" icon={<Icon name="lateness" mode="Decorative" />}>{t("CRM_STALLED")}</ObjectStatus>
                          : <span />}
                        <span className="confire-board-small" title={t("BOARD_DAYS_IN_STEP", String(c.inStep))}>{t("BOARD_DAYS", String(c.inStep))}</span>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
