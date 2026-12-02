import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { FlexBox, Icon, Input, MessageStrip, Title } from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { money } from "@confire/ui/format/money.ts";
import { toIsoDay } from "@confire/ui/format/format.ts";
import { sortRows } from "@confire/ui/format/sortRows.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { orpc } from "../orpc.ts";
import { eur } from "../features/billing/billing.ts";

// Every workspace at a glance (spec §5.3): its people, who is online now, this month's AI spend against
// the limit (USD, the meter's) and its unpaid invoices (EUR — the two are never converted). A row opens
// the workspace.

export const Route = createFileRoute("/")({ component: Workspaces });

const COLUMNS: ListColumn[] = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug", width: 160 },
  { key: "createdAt", label: "Created", type: "date", width: 130 },
  { key: "staff", label: "Staff", type: "number", width: 90 },
  { key: "clients", label: "Clients", type: "number", width: 90 },
  { key: "online", label: "Online", type: "number", width: 90 },
  { key: "aiCost", label: "AI this month", type: "number", width: 170 },
  { key: "unpaid", label: "Unpaid", type: "number", width: 200 },
];

function Workspaces() {
  const q = useQuery(orpc.workspaces.list.queryOptions());
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<GridState>({
    columns: COLUMNS.map((c) => c.key), sortBy: [{ field: "name", direction: "asc" }], groupBy: [], columnWidths: {},
  });
  const limit = q.data?.limit ?? 0;
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const hits = (q.data?.rows ?? []).filter((r) => !s || r.name.toLowerCase().includes(s) || r.slug.includes(s));
    return sortRows(hits.map((r) => ({ ...r, createdAt: toIsoDay(new Date(r.createdAt)), unpaid: r.unpaid.cents, overdue: r.unpaid.overdue })) as Row[], state.sortBy);
  }, [q.data, search, state.sortBy]);
  const cellTemplates = useMemo(() => ({
    online: (r: Row) => <span>{Number(r.online) || "—"}</span>,
    aiCost: (r: Row) => <span>{money(Number(r.aiCost), "USD")} / {money(limit, "USD")}</span>,
    unpaid: (r: Row) => <span>{Number(r.unpaid) ? `${eur(Number(r.unpaid))}${Number(r.overdue) ? ` · ${r.overdue} overdue` : ""}` : "—"}</span>,
  }), [limit]);

  return (
    <FlexBox direction="Column" gap="1rem" style={{ padding: "1rem 1.5rem 2rem", height: "100%", boxSizing: "border-box" }}>
      <FlexBox alignItems="Center" justifyContent="SpaceBetween" gap="1rem">
        <Title level="H3">Workspaces</Title>
        <Input type="Search" placeholder="Search name or slug" accessibleName="Search workspaces" icon={<Icon name="search" />} showClearIcon value={search} onInput={(e) => setSearch(e.target.value)} style={{ width: "18rem" }} />
      </FlexBox>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      <Grid columns={COLUMNS} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows}
        loading={q.isPending} keyOf={(r) => String(r.id)} cellTemplates={cellTemplates} loadAll={async () => rows}
        exportName="Workspaces" noDataText="No workspaces"
        onRowClick={(r) => void navigate({ to: "/workspaces/$id", params: { id: String(r.id) } })} />
    </FlexBox>
  );
}
