import type { ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Bar, BusyIndicator, Card, Title } from "@ui5/webcomponents-react";
import { REQUEST_STATUSES, requestStepView } from "@confire/db/lifecycle";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { stepCountLabel } from "@confire/ui/timeline/stepView.ts";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import type { client } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { requestTitle } from "./quotation.ts";

// The requests as a board, behind `?view=board` (no-quotation-table spec §4.5): the company's requests under the
// list's filters (the list reads them), a column per status, declined last. Read-only: Submit, Accept and the rest
// have their gates and notes on the request page; a card opens it.

/** Beas' statuses only show with a request on them: the portal does not know whether the supplier runs Beas. */
const BEAS = new Set(["in_production", "reclamation"]);
const COLUMNS = [...REQUEST_STATUSES.filter((s) => s !== "declined"), "declined" as const];

type RequestRow = Awaited<ReturnType<typeof client.requests.rows>>["rows"][number];

export function Board({ title, toggle, rows: cards, fetching }: { title: string; toggle: ReactElement; rows: RequestRow[]; fetching: boolean }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  const columns = COLUMNS.filter((s) => !BEAS.has(s) || cards.some((c) => c.Status === s));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Bar style={{ boxShadow: "none" }}
        startContent={
          <>
            <Title level="H5">{title} ({cards.length})</Title>
            {fetching ?<BusyIndicator active size="S" delay={300} /> : null}
          </>
        }
        endContent={<div style={{ display: "flex", alignItems: "center" }}>{toggle}</div>}
      />
      <div role="list" aria-label={title}
        style={{ flex: 1, minHeight: 0, display: "flex", gap: "0.75rem", overflow: "auto", padding: "0 0.75rem 0.75rem", alignItems: "stretch" }}>
        {columns.map((s) => {
          const here = cards.filter((c) => c.Status === s);
          const label = stepCountLabel({ key: s }, here.length, (k) => ui.getText(k));
          return (
            <section key={s} role="listitem" aria-label={label}
              style={{ flex: "0 0 18rem", display: "flex", flexDirection: "column", minHeight: 0,
                borderRadius: "var(--sapTile_BorderCornerRadius)", background: "var(--sapBackgroundColor)" }}>
              <header style={{ padding: "0.75rem 0.75rem 0.125rem" }}>
                <StepCell step={{ ...requestStepView(s), label }} />
              </header>
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.375rem 0.5rem 0.5rem" }}>
                {here.map((c) => {
                  const name = requestTitle(t, c);
                  return (
                    <Card key={c.Key} accessibleName={name}>
                      <div className="confire-board-card confire-board-card-body" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                        <button type="button" className="confire-board-card-open"
                          onClick={() => void navigate({ to: "/$slug/Requests/$id", params: { id: c.Key } })}>
                          {name}
                        </button>
                        <span className="confire-board-small">{formatDate(c.updatedAt, "dayMonth")}</span>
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
