import { useEffect, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bar, BusyIndicator, Card, Title } from "@ui5/webcomponents-react";
import { lifecycleOf, stepColor, stepState } from "@confire/db/lifecycle";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { money } from "@confire/ui/format/money.ts";
import { stepCountLabel } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { meQuery, orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { quotationTitle } from "./quotation.ts";

// The quotations as a board, behind `?view=board` as on the staff list: the company's quotations Confire has a side
// of (its drafts, and the posted ones SAP proves are its own — quotations.board), a column per step of the one
// lifecycle, declined last. Read-only: a customer's moves (submit, withdraw, accept, ask for changes) have their
// gates and notes on the quotation page; a card opens it.
// ponytail: the board ignores the list's filters and search (quotations.board takes none); give the procedure
// the list's query if a company's board grows past a glance.

export function Board({ title, toggle, onProblem }: {
  title: string;
  toggle: ReactElement;
  /** a failed read, or SAP not answering (only drafts shown): the list reports it */
  onProblem: (problem: Error | null) => void;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  const me = useQuery(meQuery).data;
  const board = useQuery(orpc.quotations.board.queryOptions());
  const problem = board.error ?? (board.data?.sapUnavailable ? new Error(t("PORTAL_QUOTATIONS_SAP_DOWN", me?.tenant.name ?? "")) : null);
  const problemText = problem?.message ?? null;
  useEffect(() => onProblem(problem), [problemText]); // eslint-disable-line react-hooks/exhaustive-deps
  const lifecycle = lifecycleOf({ beas: board.data?.beas ?? false });
  const columns = [...lifecycle.steps.filter((s) => s.outcome !== "lost"), ...lifecycle.steps.filter((s) => s.outcome === "lost")];
  const cards = board.data?.rows ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Bar style={{ boxShadow: "none" }}
        startContent={
          <>
            <Title level="H5">{title} ({cards.length})</Title>
            {board.isFetching ? <BusyIndicator active size="S" delay={300} /> : null}
          </>
        }
        endContent={<div style={{ display: "flex", alignItems: "center" }}>{toggle}</div>}
      />
      <div role="list" aria-label={title}
        style={{ flex: 1, minHeight: 0, display: "flex", gap: "0.75rem", overflow: "auto", padding: "0 0.75rem 0.75rem", alignItems: "stretch" }}>
        {columns.map((s) => {
          const here = cards.filter((c) => c.Step === s.key);
          const label = stepCountLabel(s, here.length, (k) => ui.getText(k));
          return (
            <section key={s.key} role="listitem" aria-label={label}
              style={{ flex: "0 0 18rem", display: "flex", flexDirection: "column", minHeight: 0,
                borderRadius: "var(--sapTile_BorderCornerRadius)", background: "var(--sapBackgroundColor)" }}>
              <header style={{ padding: "0.75rem 0.75rem 0.125rem" }}>
                <StepCell step={{ key: s.key, label, state: stepState(lifecycle, s.key), color: stepColor(s.key) }} />
              </header>
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.375rem 0.5rem 0.5rem" }}>
                {here.map((c) => {
                  const name = quotationTitle(t, c);
                  return (
                    <Card key={c.QuotationId} accessibleName={name}>
                      <div className="confire-board-card confire-board-card-body" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                        <button type="button" className="confire-board-card-open"
                          onClick={() => void navigate({ to: "/$slug/quotations/$id", params: { id: c.QuotationId } })}>
                          {name}
                        </button>
                        {c.NumAtCard ? <span className="confire-board-small">{c.NumAtCard}</span> : null}
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                          <span className="confire-board-small">{c.DocTotal === null ? "" : money(c.DocTotal, c.DocCurrency || me?.currency || undefined)}</span>
                          <span className="confire-board-small">{formatDate(c.updatedAt, "dayMonth")}</span>
                        </div>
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
