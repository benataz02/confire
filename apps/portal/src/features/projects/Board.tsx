import { type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bar, BusyIndicator, Card, MessageStrip, Title } from "@ui5/webcomponents-react";
import { lifecycleOf, stepColor, stepState } from "@confire/db/lifecycle";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { stepCountLabel } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import type { ListQuery } from "@confire/ui/types.ts";
import { orpc } from "../../orpc.ts";

// The projects list as a board, behind `?view=board` as on the staff lists (apps/app's configurator
// Board): a column per step of the request lifecycle, the lost ones last, under the list's own filters.
// Read-only: a client's moves (submit, withdraw, accept, decline) have gates and notes, so they stay on
// the project page; a card opens it.

/** ponytail: 500 cards, the rows' own page cap; a list past it needs paging per column. */
const TOP = 500;

export function Board({ title, query, toggle }: {
  title: string;
  /** the list's query (filter bar, search, sort); null until its view resolves */
  query: ListQuery | null;
  toggle: ReactElement;
}) {
  const ui = useUiI18n();
  const navigate = useNavigate({ from: "/$slug" });
  const rows = useQuery({ ...orpc.projects.rows.queryOptions({ input: { query: query!, top: TOP } }), enabled: !!query });
  // The company's steps (Beas's only with Beas), in the lifecycle's order with its rules.
  const keys = useQuery(orpc.projects.steps.queryOptions()).data?.map((s) => s.key);
  const all = lifecycleOf(true, { beas: true });
  const lifecycle = { ...all, steps: all.steps.filter((s) => keys?.includes(s.key)) };
  const columns = [...lifecycle.steps.filter((s) => s.outcome !== "lost"), ...lifecycle.steps.filter((s) => s.outcome === "lost")];
  const cards = rows.data?.rows ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Bar style={{ boxShadow: "none" }}
        startContent={
          <>
            <Title level="H5">{title} ({rows.data?.total ?? cards.length})</Title>
            {rows.isFetching ? <BusyIndicator active size="S" delay={300} /> : null}
          </>
        }
        endContent={<div style={{ display: "flex", alignItems: "center" }}>{toggle}</div>}
      />
      {rows.error ? <MessageStrip design="Negative" hideCloseButton>{rows.error.message}</MessageStrip> : null}
      <div role="list" aria-label={title}
        style={{ flex: 1, minHeight: 0, display: "flex", gap: "0.75rem", overflow: "auto", padding: "0 0.75rem 0.75rem", alignItems: "stretch" }}>
        {columns.map((s) => {
          const here = cards.filter((c) => c.step === s.key);
          const label = stepCountLabel(s, here.length, (k) => ui.getText(k));
          return (
            <section key={s.key} role="listitem" aria-label={label}
              style={{ flex: "0 0 18rem", display: "flex", flexDirection: "column", minHeight: 0,
                borderRadius: "var(--sapTile_BorderCornerRadius)", background: "var(--sapBackgroundColor)" }}>
              <header style={{ padding: "0.75rem 0.75rem 0.125rem" }}>
                <StepCell step={{ key: s.key, label, state: stepState(lifecycle, s.key), color: stepColor(s.key) }} />
              </header>
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.375rem 0.5rem 0.5rem" }}>
                {here.map((c) => (
                  <Card key={c.id} accessibleName={c.name}>
                    <div className="confire-board-card confire-board-card-body" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                      <button type="button" className="confire-board-card-open"
                        onClick={() => void navigate({ to: "/$slug/requests/$id", params: { id: c.id } })}>
                        {c.name}
                      </button>
                      <span className="confire-board-small">{c.modelName}</span>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                        <span className="confire-board-small">{c.createdBy}</span>
                        <span className="confire-board-small">{formatDate(c.updatedAt, "dayMonth")}</span>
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
