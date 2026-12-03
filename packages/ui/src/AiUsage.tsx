import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, Card, CardHeader, Dialog, FlexBox, IllustratedMessage, Label, MessageStrip, ObjectStatus,
  SegmentedButton, SegmentedButtonItem, Text, Title,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import { BarChart, ColumnChart, DonutChart } from "@ui5/webcomponents-react-charts";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "@confire/server/router";
import { Grid, type GridState } from "./list-report/Grid.tsx";
import { formatLocale } from "./format/format.ts";
import { sortRows } from "./format/sortRows.ts";
import { CHART, CHART_HEIGHT, grid, Kpi, UsageReport, type UsageReportData } from "./UsageReport.tsx";
import type { ListColumn, Row } from "./types.ts";

// The AI usage page: the in-app assistant or MCP (the users' own Claude or ChatGPT), picked at the top;
// that source's report, then its action log — every tool call the AI made, newest first, a row's
// arguments and answer in a dialog (assistant/actions.ts, `ai_action`). Shared by the staff app's /usage
// and the admin panel's workspace page, each handing in its own procedures as plain functions.

type Api = RouterClient<AppRouter>["assistant"];
export type McpReportData = Awaited<ReturnType<Api["mcpReport"]>>;
type ActionsPage = Awaited<ReturnType<Api["actions"]>>;
type Action = ActionsPage["rows"][number];
export type AiSource = "chat" | "mcp";

export type AiUsageApi = {
  assistant: () => Promise<UsageReportData>;
  mcp: () => Promise<McpReportData>;
  actions: (source: AiSource, before?: { at: Date; id: string }) => Promise<ActionsPage>;
};

type GetText = (key: string, ...args: string[]) => string;
const PAGE: CSSProperties = { padding: "1rem 1.5rem 2rem", fontFamily: "var(--sapFontFamily)" };
const LABEL: CSSProperties = { color: "var(--sapContent_LabelColor)" };

/** `scope` keys the queries: the workspace the page is for. */
export function AiUsage({ api, scope, getText }: { api: AiUsageApi; scope: string; getText: GetText }) {
  const t = getText;
  const [source, setSource] = useState<AiSource>("chat");
  const assistant = useQuery({ queryKey: ["ai-usage", scope, "chat"], queryFn: api.assistant, enabled: source === "chat" });
  const mcp = useQuery({ queryKey: ["ai-usage", scope, "mcp"], queryFn: api.mcp, enabled: source === "mcp" });
  return (
    <FlexBox direction="Column" gap="1rem" style={PAGE}>
      <FlexBox alignItems="Center" justifyContent="SpaceBetween" wrap="Wrap" gap="0.5rem">
        <Title level="H3">{t("USAGE_TITLE")}</Title>
        <SegmentedButton accessibleName={t("USAGE_SOURCE")} itemsFitContent
          onSelectionChange={(e) => setSource(((e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.source ?? "chat") as AiSource)}>
          <SegmentedButtonItem data-source="chat" selected={source === "chat"}>{t("USAGE_SOURCE_CHAT")}</SegmentedButtonItem>
          <SegmentedButtonItem data-source="mcp" selected={source === "mcp"}>{t("USAGE_SOURCE_MCP")}</SegmentedButtonItem>
        </SegmentedButton>
      </FlexBox>
      {source === "chat"
        ? <UsageReport report={assistant.data} error={assistant.error} getText={getText} />
        : <McpReport report={mcp.data} error={mcp.error} getText={getText} />}
      <ActionLog key={source} api={api} scope={scope} source={source} getText={getText} />
    </FlexBox>
  );
}

/** A column chart of calls over time, errors stacked on top. */
function CallsChart({ dataset, at, getText }: { dataset: { at: string; calls: number; errors: number }[]; at: (v: string) => string; getText: GetText }) {
  const rows = dataset.map((d) => ({ ...d, ok: d.calls - d.errors }));
  return (
    <ColumnChart {...CHART} dataset={rows}
      dimensions={[{ accessor: "at", formatter: at }]}
      measures={[
        { accessor: "ok", label: getText("USAGE_MCP_OK"), stackId: "calls", hideDataLabel: true },
        { accessor: "errors", label: getText("USAGE_MCP_ERRORS"), color: "var(--sapNegativeColor)", stackId: "calls", hideDataLabel: true },
      ]} />
  );
}

function McpReport({ report: u, error, getText }: { report: McpReportData | undefined; error: Error | null; getText: GetText }) {
  const t = getText;
  const locale = formatLocale();
  const num = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const monthName = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const columns = useMemo<ListColumn[]>(() => [
    { key: "name", label: getText("USAGE_COL_USER") },
    { key: "calls", label: getText("USAGE_MCP_CALLS"), type: "number", width: 120 },
    { key: "errors", label: getText("USAGE_MCP_ERRORS"), type: "number", width: 110 },
    { key: "tools", label: getText("USAGE_MCP_TOOLS_USED"), type: "number", width: 140 },
  ], [getText]);
  const [state, setState] = useState<GridState>({ columns: columns.map((c) => c.key), sortBy: [{ field: "calls", direction: "desc" }], groupBy: [], columnWidths: {} });
  const rows = useMemo(() => sortRows((u?.users ?? []).map((x) => ({ ...x, name: x.name ?? x.userId })) as Row[], state.sortBy), [u, state.sortBy]);

  if (error) return <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip>;
  if (!u) return <BusyIndicator active style={{ width: "100%", marginTop: "3rem" }} />;
  const { totals } = u;
  const empty = <IllustratedMessage name="NoData" design="Spot" titleText={t("USAGE_MCP_EMPTY")} style={{ height: CHART_HEIGHT }} />;
  const card = (title: string, sub: string, body: ReactNode) => (
    <Card accessibleName={title} header={<CardHeader titleText={title} subtitleText={sub} />}>
      <div style={{ padding: "0 0.5rem 0.5rem" }}>{body}</div>
    </Card>
  );
  return (
    <FlexBox direction="Column" gap="1rem">
      <Text style={LABEL}>{t("USAGE_MCP_SUBTITLE")}</Text>
      <div style={grid("16rem")}>
        <Kpi titleText={t("USAGE_MCP_CALLS")} subtitleText={t("USAGE_THIS_MONTH")} value={num.format(totals.calls)}
          side={[[t("USAGE_MCP_ERRORS"), num.format(totals.errors)], [t("USAGE_LAST_MONTH"), num.format(u.months.at(-2)?.calls ?? 0)]]} />
        <Kpi titleText={t("USAGE_USERS")} subtitleText={t("USAGE_THIS_MONTH")} value={num.format(totals.users)}
          side={[[t("USAGE_MCP_CLIENTS"), num.format(totals.clients)]]} />
        {/* A write over MCP posts only once the user accepts it in their AI's confirmation. */}
        <Kpi titleText={t("USAGE_MCP_POSTED")} subtitleText={t("USAGE_MCP_POSTED_SUB")} value={num.format(totals.posted)}
          side={[[t("USAGE_MCP_NOT_POSTED"), num.format(totals.notPosted)]]} />
      </div>
      {card(t("USAGE_MCP_DAILY"), t("USAGE_THIS_MONTH"), totals.calls
        ? <CallsChart dataset={u.days} at={(d) => String(Number(d.slice(8)))} getText={getText} />
        : empty)}
      <div style={grid("22rem")}>
        {card(t("USAGE_MCP_MONTHLY"), t("USAGE_MCP_MONTHLY_SUB"),
          <CallsChart dataset={u.months} at={(m) => monthName.format(new Date(`${m}-01T00:00:00Z`))} getText={getText} />)}
        {card(t("USAGE_MCP_BY_CLIENT"), t("USAGE_THIS_MONTH"), u.clients.length
          ? <DonutChart {...CHART} dataset={u.clients.map((c) => ({ ...c, client: c.client ?? t("USAGE_MCP_CLIENT_UNKNOWN") }))}
            dimension={{ accessor: "client" }} measure={{ accessor: "calls", hideDataLabel: true }} />
          : empty)}
      </div>
      {card(t("USAGE_MCP_BY_TOOL"), t("USAGE_THIS_MONTH"), u.tools.length
        ? <BarChart {...CHART} style={{ height: `${Math.max(16, u.tools.length * 2)}rem` }} dataset={u.tools.map((x) => ({ ...x, ok: x.calls - x.errors }))} dimensions={[{ accessor: "tool" }]}
          measures={[
            { accessor: "ok", label: t("USAGE_MCP_OK"), stackId: "calls", hideDataLabel: true },
            { accessor: "errors", label: t("USAGE_MCP_ERRORS"), color: "var(--sapNegativeColor)", stackId: "calls", hideDataLabel: true },
          ]} />
        : empty)}
      <Grid title={t("USAGE_BY_USER")} columns={columns} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))}
        rows={rows} loadAll={async () => rows} keyOf={(r) => String(r.userId)}
        exportName={t("USAGE_MCP_TITLE")} fill={false} noDataText={t("USAGE_MCP_EMPTY")} />
    </FlexBox>
  );
}

/** JSON text shown indented; anything else (a cut answer) as it is. */
const pretty = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") return JSON.stringify(v, null, 2);
  try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; }
};
const PRE: CSSProperties = {
  margin: 0, padding: "0.5rem", maxHeight: "18rem", overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word",
  fontFamily: "var(--sapFontFamily_Monospace, monospace)", fontSize: "var(--sapFontSmallSize)",
  background: "var(--sapShell_Background, var(--sapBackgroundColor))", borderRadius: "0.25rem",
};

function ActionLog({ api, scope, source, getText }: { api: AiUsageApi; scope: string; source: AiSource; getText: GetText }) {
  const t = getText;
  const when = new Intl.DateTimeFormat(formatLocale(), { dateStyle: "short", timeStyle: "medium" });
  const q = useInfiniteQuery({
    queryKey: ["ai-actions", scope, source],
    queryFn: ({ pageParam }) => api.actions(source, pageParam),
    initialPageParam: undefined as { at: Date; id: string } | undefined,
    getNextPageParam: (last) => (last.more ? { at: last.rows.at(-1)!.at, id: last.rows.at(-1)!.id } : undefined),
  });
  const columns = useMemo<ListColumn[]>(() => [
    { key: "at", label: getText("USAGE_LOG_AT"), width: 170 },
    { key: "user", label: getText("USAGE_COL_USER") },
    ...(source === "mcp" ? [{ key: "client", label: getText("USAGE_LOG_CLIENT"), width: 150 }] : []),
    { key: "tool", label: getText("USAGE_LOG_TOOL") },
    { key: "status", label: getText("USAGE_LOG_STATUS"), width: 110 },
    { key: "durationMs", label: getText("USAGE_LOG_DURATION"), type: "number", width: 110 },
    { key: "error", label: getText("USAGE_LOG_ERROR"), hidden: true },
  ], [getText, source]);
  const [state, setState] = useState<GridState>({
    columns: columns.filter((c) => !c.hidden).map((c) => c.key), sortBy: [{ field: "at", direction: "desc" }], groupBy: [], columnWidths: {},
  });
  const [open, setOpen] = useState<Action | null>(null);
  const byId = useMemo(() => new Map((q.data?.pages ?? []).flatMap((p) => p.rows).map((r) => [r.id, r])), [q.data]);
  // `at` as ISO text: it sorts as time, and the export writes it whole.
  const rows = useMemo(() => sortRows([...byId.values()].map((r) => ({
    id: r.id, at: new Date(r.at).toISOString(), user: r.userName ?? r.userId, client: r.client ?? r.clientId ?? "",
    tool: r.tool, status: r.ok ? t("USAGE_LOG_OK") : t("USAGE_LOG_FAILED"), ok: r.ok, durationMs: r.durationMs, error: r.error ?? "",
  })) as Row[], state.sortBy), [byId, state.sortBy, t]);
  const cellTemplates = useMemo(() => ({
    at: (r: Row) => <span>{when.format(new Date(String(r.at)))}</span>,
    status: (r: Row) => <ObjectStatus state={r.ok ? "Positive" : "Negative"} showDefaultIcon>{String(r.status)}</ObjectStatus>,
  }), [when]);

  if (q.error) return <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip>;
  return (
    <>
      <Grid title={t("USAGE_LOG_TITLE")} columns={columns} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))}
        rows={rows} loading={q.isFetching} hasMore={q.hasNextPage} onLoadMore={() => void q.fetchNextPage()}
        // ponytail: the export writes the pages loaded so far; a server export if a whole year is ever wanted.
        loadAll={async () => rows} keyOf={(r) => String(r.id)} cellTemplates={cellTemplates}
        onRowClick={(r) => setOpen(byId.get(String(r.id)) ?? null)}
        exportName={t("USAGE_LOG_TITLE")} fill={false} noDataText={t("USAGE_LOG_EMPTY")} />
      <Dialog open={!!open} onClose={() => setOpen(null)} headerText={open?.tool} style={{ width: "min(48rem, 95vw)" }}
        footer={<Bar endContent={<Button design="Emphasized" onClick={() => setOpen(null)}>{t("USAGE_LOG_CLOSE")}</Button>} />}>
        {open && <ActionDetail a={open} when={when} getText={getText} />}
      </Dialog>
    </>
  );
}

function ActionDetail({ a, when, getText: t }: { a: Action; when: Intl.DateTimeFormat; getText: GetText }) {
  const facts: [string, string][] = [
    [t("USAGE_LOG_AT"), when.format(new Date(a.at))],
    [t("USAGE_COL_USER"), a.userName ? `${a.userName} (${a.userId})` : a.userId],
    [t("USAGE_LOG_SOURCE"), a.source === "mcp" ? t("USAGE_SOURCE_MCP") : t("USAGE_SOURCE_CHAT")],
    ...(a.source === "mcp" ? [[t("USAGE_LOG_CLIENT"), a.client ? `${a.client} (${a.clientId})` : a.clientId ?? "—"] as [string, string]] : []),
    [t("USAGE_LOG_STATUS"), a.ok ? t("USAGE_LOG_OK") : t("USAGE_LOG_FAILED")],
    [t("USAGE_LOG_DURATION"), `${a.durationMs} ms`],
    ...(a.threadId ? [[t("USAGE_LOG_THREAD"), a.threadId] as [string, string]] : []),
    ...(a.configurationId ? [[t("USAGE_LOG_CONFIG"), a.configurationId] as [string, string]] : []),
  ];
  const block = (label: string, body: string) => (
    <FlexBox direction="Column" gap="0.25rem"><Label showColon>{label}</Label><pre style={PRE}>{body}</pre></FlexBox>
  );
  return (
    <FlexBox direction="Column" gap="0.75rem">
      <div style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "0.25rem 1rem" }}>
        {facts.map(([k, v]) => [<Label key={`${k}-l`} showColon>{k}</Label>, <Text key={`${k}-v`}>{v}</Text>])}
      </div>
      {block(t("USAGE_LOG_ARGS"), pretty(a.args) || "{}")}
      {a.ok ? block(t("USAGE_LOG_RESULT"), pretty(a.result)) : block(t("USAGE_LOG_ERROR"), a.error ?? "")}
    </FlexBox>
  );
}
