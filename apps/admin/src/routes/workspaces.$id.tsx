import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Button, MessageStrip, ObjectPage, ObjectPageSection, ObjectPageTitle, ObjectStatus, Text, Title,
} from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { UsageReport } from "@confire/ui/UsageReport.tsx";
import { ago, toIsoDay } from "@confire/ui/format.ts";
import { sortRows } from "@confire/ui/sortRows.ts";
import { toast } from "@confire/ui/toast.ts";
import { origins } from "@confire/ui/host.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../orpc.ts";
import { useI18n } from "../i18n.ts";
import { UserActions } from "../components/UserActions.tsx";

// One workspace (spec §5.3): its members' live sessions, its users with the account actions, and its AI
// usage — the workspace's own /usage report.

export const Route = createFileRoute("/workspaces/$id")({ component: Workspace });

const SESSION_COLUMNS: ListColumn[] = [
  { key: "user", label: "User" },
  { key: "kind", label: "Kind", width: 90 },
  { key: "status", label: "Status", width: 220 },
  { key: "where", label: "Last worked", width: 120 },
  { key: "userAgent", label: "Device" },
  { key: "ipAddress", label: "IP", width: 140 },
  { key: "revoke", label: "", width: 110 },
];
const USER_COLUMNS: ListColumn[] = [
  { key: "name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "role", label: "Role", width: 160 },
  { key: "banned", label: "Banned", width: 100 },
  { key: "actions", label: "", width: 80 },
];

const roleLabel = (role: string) => (role.startsWith("portal_") ? `Client · ${role.slice("portal_".length)}` : role);

function useGrid(columns: ListColumn[], field: string) {
  const [state, setState] = useState<GridState>({ columns: columns.map((c) => c.key), sortBy: [{ field, direction: "asc" }], groupBy: [], columnWidths: {} });
  return { state, onStateChange: (p: Partial<GridState>) => setState((s) => ({ ...s, ...p })) };
}

function Workspace() {
  const { id } = Route.useParams();
  const i18n = useI18n();
  const queryClient = useQueryClient();
  const q = useQuery(orpc.workspaces.get.queryOptions({ input: { id } }));
  const usage = useQuery(orpc.workspaces.usage.queryOptions({ input: { id } }));
  const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
  const sessionGrid = useGrid(SESSION_COLUMNS, "user");
  const userGrid = useGrid(USER_COLUMNS, "name");

  const d = q.data;
  const sessionRows = useMemo(() => {
    const people = new Map((d?.members ?? []).map((m) => [m.userId, m]));
    return sortRows((d?.sessions ?? []).map((s) => {
      const who = people.get(s.userId);
      const seen = s.online ? "Online" : s.lastSeenAt ? `Last seen ${ago(new Date(s.lastSeenAt))}` : "Not seen yet";
      return {
        ...s, user: who?.name ?? s.userId, kind: who?.external ? "Client" : "Staff",
        status: s.impersonated ? `${seen} · an operator, signed in as them` : seen, where: s.activeHere ? "Here" : "Elsewhere",
      };
    }) as unknown as Row[], sessionGrid.state.sortBy);
  }, [d, sessionGrid.state.sortBy]);
  const userRows = useMemo(() => sortRows((d?.members ?? []).map((m) => ({ ...m, id: m.userId, role: roleLabel(m.role) })) as unknown as Row[],
    userGrid.state.sortBy), [d, userGrid.state.sortBy]);

  const revoke = async (sessionId: string) => {
    const { revoked } = await client.sessions.revoke({ id: sessionId });
    toast(revoked ? "Session revoked" : "That session had already ended");
    refresh();
  };
  const sessionCells = useMemo(() => ({
    status: (r: Row) => (r.online ? <ObjectStatus state="Positive" showDefaultIcon>{String(r.status)}</ObjectStatus> : <span>{String(r.status)}</span>),
    revoke: (r: Row) => <Button design="Transparent" icon="log" onClick={() => void revoke(String(r.id))}>Revoke</Button>,
  }), []);
  const userCells = useMemo(() => ({
    banned: (r: Row) => (r.banned ? <ObjectStatus state="Negative">Banned</ObjectStatus> : <span />),
    // Sign in as lands in this workspace: the staff app for staff, the portal for a client.
    actions: (r: Row) => <UserActions user={{ id: String(r.userId), name: String(r.name), email: String(r.email), banned: !!r.banned }} onDone={refresh}
      landing={`${r.external ? origins().portal : origins().auth}/${d?.workspace.slug}/`} />,
  }), [d?.workspace.slug]);

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (!d) return <BusyIndicator active style={{ width: "100%", marginTop: "3rem" }} />;

  return (
    <ObjectPage hidePinButton
      titleArea={<ObjectPageTitle header={<Title>{d.workspace.name}</Title>}
        subHeader={<Text>{`${d.workspace.slug} · created ${toIsoDay(new Date(d.workspace.createdAt))}`}</Text>} />}>
      <ObjectPageSection id="sessions" titleText="Sessions">
        <Grid columns={SESSION_COLUMNS} state={sessionGrid.state} onStateChange={sessionGrid.onStateChange}
          rows={sessionRows} keyOf={(r) => String(r.id)} cellTemplates={sessionCells} loadAll={async () => sessionRows}
          fill={false} noDataText="No live sessions" />
      </ObjectPageSection>
      <ObjectPageSection id="users" titleText="Users">
        <Grid columns={USER_COLUMNS} state={userGrid.state} onStateChange={userGrid.onStateChange}
          rows={userRows} keyOf={(r) => String(r.id)} cellTemplates={userCells} loadAll={async () => userRows}
          fill={false} noDataText="No members" />
      </ObjectPageSection>
      <ObjectPageSection id="ai" titleText="AI use">
        <UsageReport report={usage.data} error={usage.error} getText={(k, ...a) => i18n.getText(k, ...a)} />
      </ObjectPageSection>
    </ObjectPage>
  );
}
