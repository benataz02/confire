import { useEffect, useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Button, CheckBox, FlexBox, Label, MessageStrip, ObjectPage, ObjectPageSection, ObjectPageTitle, ObjectStatus, Option, Select,
  StepInput, Switch, Text, Title,
} from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { AiUsage, type AiUsageApi } from "@confire/ui/AiUsage.tsx";
import { ago, toIsoDay } from "@confire/ui/format/format.ts";
import { sortRows } from "@confire/ui/format/sortRows.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { money } from "@confire/ui/format/money.ts";
import { origins } from "@confire/ui/host.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../orpc.ts";
import { useI18n } from "../i18n.ts";
import { UserActions } from "../features/users/UserActions.tsx";
import { FieldsForm, PROFILE_FIELDS, problemsOf } from "../features/billing/FieldsForm.tsx";
import { eur, numberOf, statusOf, tbaiOf } from "../features/billing/billing.ts";
import { usePdfPreview } from "../features/billing/PdfPreview.tsx";

// One workspace (spec §5.3): its members' live sessions, its users with the account actions, its AI
// usage and AI action log — the workspace's own /usage page — its invoices and its billing details (§5.4–§5.5).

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

const INVOICE_COLUMNS: ListColumn[] = [
  { key: "number", label: "Number", width: 140 },
  { key: "kind", label: "Kind", width: 110 },
  { key: "status", label: "Status", width: 120 },
  { key: "tbai", label: "TicketBAI", width: 160 },
  { key: "issued", label: "Issued", width: 120 },
  { key: "dueDate", label: "Due", width: 120 },
  { key: "total", label: "Total", width: 140 },
  { key: "pdf", label: "", width: 70, sortable: false },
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
  // The workspace's own /usage page; plain functions, not the oRPC proxy, as AiUsage's props.
  const usageApi = useMemo<AiUsageApi>(() => ({
    assistant: () => client.workspaces.usage({ id }),
    mcp: () => client.workspaces.mcpUsage({ id }),
    actions: (source, before) => client.workspaces.actions({ id, source, before }),
  }), [id]);
  const getText = useMemo(() => (k: string, ...a: string[]) => i18n.getText(k, ...a), [i18n]);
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
      <ObjectPageSection id="workspace" titleText="Workspace">
        <SapOptional id={id} on={d.sapOptional} onDone={refresh} />
      </ObjectPageSection>
      <ObjectPageSection id="license" titleText="License">
        <License id={id} license={d.license} onDone={refresh} />
      </ObjectPageSection>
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
        <AiUsage api={usageApi} scope={id} getText={getText} />
      </ObjectPageSection>
      <ObjectPageSection id="invoices" titleText="Invoices">
        <Invoices tenantId={id} />
      </ObjectPageSection>
      <ObjectPageSection id="billing" titleText="Billing details">
        <BillingDetails tenantId={id} />
      </ObjectPageSection>
    </ObjectPage>
  );
}

/** A workspace that runs without SAP (CRM spec 2026-11-23 §5.3): no pairing, no B1 pages or model builder,
 *  no quoting. Confire's own workspace is the first. */
function SapOptional({ id, on, onDone }: { id: string; on: boolean; onDone: () => void }) {
  const set = useMutation({
    mutationFn: (next: boolean) => client.workspaces.setSapOptional({ id, on: next }),
    onSuccess: (r) => { toast(r.sapOptional ? "Runs without SAP now" : "Needs SAP again"); onDone(); },
  });
  return (
    <FlexBox direction="Column" gap="0.5rem" style={{ maxWidth: 720 }}>
      {set.error ? <MessageStrip design="Negative" hideCloseButton>{set.error.message}</MessageStrip> : null}
      <FlexBox alignItems="Center" gap="0.5rem">
        <Switch id="sap-optional" checked={on} disabled={set.isPending} onChange={(e) => set.mutate(e.target.checked)} />
        <Label for="sap-optional">Runs without SAP</Label>
      </FlexBox>
      <Text style={{ color: "var(--sapContent_LabelColor)" }}>
        Admins are not sent to pair an agent, and the B1 pages, the model builder and quoting leave the workspace.
      </Text>
    </FlexBox>
  );
}

type LicenseView = Awaited<ReturnType<typeof client.workspaces.get>>["license"];
type LicensePatch = Omit<Parameters<typeof client.licenses.set>[0], "id">;
const day = (d: Date | string | null | undefined) => (d ? toIsoDay(new Date(d)) : "");
const MUTED = { color: "var(--sapContent_LabelColor)" };
const ADDONS = [["configurator", "Configurator"], ["portal", "Portal"], ["crm", "CRM"]] as const;

/** What demo off leaves (licensing spec §5.3): the stored license, or nothing at all. */
function demoOffText({ row }: LicenseView): string {
  if (!row?.activeSince) return "Demo off: this workspace has no license and becomes inactive: SAP, the assistant and MCP stop.";
  const addons = ADDONS.filter(([k]) => row[`${k}Since`]).map(([, label]) => label);
  return `Demo off: it falls back to its license, band ${row.band.toUpperCase()}, ${addons.length ? addons.join(" and ") : "no add-ons"}.`;
}

/** The License section (licensing spec §5.6), each control built like SapOptional: a switch, its label, a muted line. */
function License({ id, license: l, onDone }: { id: string; license: LicenseView; onDone: () => void }) {
  const [ceiling, setCeiling] = useState(l.ai.ceiling);
  useEffect(() => setCeiling(l.ai.ceiling), [l.ai.ceiling]);
  // Saved on blur or Enter, not per step click.
  const saveCeiling = () => { if (ceiling > 0 && ceiling !== l.ai.ceiling) set.mutate({ aiCeilingUsd: ceiling }); };
  const set = useMutation({
    mutationFn: (patch: LicensePatch) => client.licenses.set({ id, ...patch }),
    onSuccess: () => { toast("License saved"); onDone(); },
  });
  const row = l.row;
  const busy = set.isPending;
  const toggle = (key: "demo" | "active" | (typeof ADDONS)[number][0], label: string, since: Date | string | null | undefined, note: string) => (
    <FlexBox direction="Column" gap="0.25rem">
      <FlexBox alignItems="Center" gap="0.5rem">
        <Switch id={`license-${key}`} checked={!!since} disabled={busy} onChange={async (e) => {
          const sw = e.target, on = sw.checked;
          // Cancelled: put the switch back by hand (the checked prop did not change, so React won't).
          if (key === "demo" && !on && !(await confirm({ title: "Turn demo off?", message: demoOffText(l), actionText: "Turn off" }))) return void (sw.checked = true);
          set.mutate({ [key]: on });
        }} />
        <Label for={`license-${key}`}>{since ? `${label} since ${day(since)}` : label}</Label>
      </FlexBox>
      <Text style={MUTED}>{note}</Text>
    </FlexBox>
  );
  const requests = ADDONS.filter(([k]) => row?.[`${k}DemoAt`]);
  return (
    <FlexBox direction="Column" gap="1rem" style={{ maxWidth: 720 }}>
      {set.error ? <MessageStrip design="Negative" hideCloseButton>{set.error.message}</MessageStrip> : null}
      {toggle("demo", "Demo", row?.demoSince, "Opens the add-ons ticked below while on; band, staff and the AI ceiling still apply. Off falls back to the license below.")}
      {row?.demoSince ? (
        <FlexBox alignItems="Center" gap="0.5rem" wrap="Wrap">
          <Label showColon>In the demo</Label>
          {ADDONS.map(([k, label]) => (
            <CheckBox key={k} text={label} checked={!row.demoWithout.includes(k)} disabled={busy}
              onChange={(e) => set.mutate({ demoWithout: e.target.checked ? row.demoWithout.filter((a) => a !== k) : [...row.demoWithout, k] })} />
          ))}
        </FlexBox>
      ) : null}
      {toggle("active", "Active", row?.activeSince, "Off stops access (e.g. unpaid); no data is touched. On again tells its admins.")}
      <FlexBox direction="Column" gap="0.25rem">
        <FlexBox alignItems="Center" gap="0.5rem">
          <Label for="license-band" showColon>Band</Label>
          <Select id="license-band" disabled={busy} value={l.effective.band}
            onChange={(e) => set.mutate({ band: e.detail.selectedOption.getAttribute("value") as "s" | "m" | "l" })}>
            <Option value="s">S</Option><Option value="m">M</Option><Option value="l">L</Option>
          </Select>
          {l.overBand
            ? <ObjectStatus state="Critical" showDefaultIcon>{`${l.staff} staff: over band ${l.effective.band.toUpperCase()}`}</ObjectStatus>
            : <Text>{`${l.staff} staff`}</Text>}
        </FlexBox>
        <Text style={MUTED}>Staff users the band allows, and its AI ceiling.</Text>
      </FlexBox>
      {ADDONS.map(([k, label]) => <div key={k}>{toggle(k, label, row?.[`${k}Since`], `Its license: needs Active. On tells its admins "${label} is now on".`)}</div>)}
      <FlexBox direction="Column" gap="0.25rem">
        <FlexBox alignItems="Center" gap="0.5rem">
          <Switch id="license-sales" checked={!!row?.sales} disabled={busy} onChange={(e) => set.mutate({ sales: e.target.checked })} />
          <Label for="license-sales">Confire's sales workspace</Label>
        </FlexBox>
        <Text style={MUTED}>The site's demo form and in-app demo requests land in its CRM, while it has the CRM. One at a time: on here takes it off the other.</Text>
      </FlexBox>
      <FlexBox direction="Column" gap="0.25rem">
        <FlexBox alignItems="Center" gap="0.5rem" wrap="Wrap">
          <Text>{`AI this month: ${money(l.ai.cost, "USD")} · allowance ${money(l.ai.allowance, "USD")} · ceiling`}</Text>
          {/* Whole dollars: valuePrecision would flag them invalid. */}
          <StepInput accessibleName="AI ceiling (USD)" min={1} max={100_000} step={5} value={ceiling} disabled={busy}
            onChange={(e) => setCeiling(Number(e.target.value))} onBlur={saveCeiling}
            onKeyDown={(e) => { if (e.key === "Enter") saveCeiling(); }} />
          {row?.aiCeilingUsd != null ? <Button design="Transparent" disabled={busy} onClick={() => set.mutate({ aiCeilingUsd: null })}>Use the band's</Button> : null}
        </FlexBox>
        <Text style={MUTED}>{row?.aiCeilingUsd != null ? "An override of the band's ceiling." : "The band's ceiling."} Past the allowance is a signal; the ceiling stops the AI.</Text>
      </FlexBox>
      {requests.map(([k, label]) => (
        <FlexBox key={k} alignItems="Center" gap="0.5rem">
          <ObjectStatus state="Information">{`${label} demo requested on ${day(row?.[`${k}DemoAt`])}`}</ObjectStatus>
          <Button design="Transparent" disabled={busy} onClick={() => set.mutate({ clearDemoRequest: k })}>Clear</Button>
        </FlexBox>
      ))}
      {row ? <Text style={MUTED}>{`Last changed by ${l.updatedBy?.name ?? "the system"} on ${day(row.updatedAt)}`}</Text> : <Text style={MUTED}>No license row: not active.</Text>}
    </FlexBox>
  );
}

/** The workspace's invoices, drafts included (§5.5); a row opens the invoice, New invoice a draft. */
function Invoices({ tenantId }: { tenantId: string }) {
  const navigate = useNavigate();
  const q = useQuery(orpc.invoices.list.queryOptions({ input: { tenantId } }));
  const grid = useGrid(INVOICE_COLUMNS, "issued");
  const rows = useMemo(() => (q.data ?? []).map((i) => ({
    id: i.id, number: numberOf(i), kind: i.kind === "corrective" ? "Corrective" : "Invoice", status: statusOf(i).text,
    tbai: i.number === null ? "—" : `${tbaiOf(i).text}${i.environment === "prep" ? " · TEST" : ""}`,
    issued: i.issuedAt ? toIsoDay(new Date(i.issuedAt)) : "", dueDate: i.dueDate, total: eur(i.totalCents), previewable: i.hasPdf || i.lines.length > 0,
  })) as Row[], [q.data]);
  const preview = usePdfPreview();
  const open = preview.open;
  const cells = useMemo(() => ({
    // Its own click: the row's click opens the invoice page.
    // Any invoice with lines: the stored PDF once received, a watermarked preview before.
    pdf: (r: Row) => (r.previewable ? (
      <Button design="Transparent" icon="show" tooltip={`Preview ${r.number}`} accessibleName={`Preview ${r.number}`}
        onClick={(e) => { e.stopPropagation(); open(String(r.id), r.number === "Draft" ? "Factura (borrador) — vista previa" : `Factura ${r.number}`); }} />
    ) : <span />),
  }), [open]);
  const create = useMutation({
    mutationFn: () => client.invoices.create({ tenantId }),
    onSuccess: ({ id }) => void navigate({ to: "/invoices/$id", params: { id } }),
  });
  return (
    <FlexBox direction="Column" gap="0.75rem">
      {q.error ?? create.error ? <MessageStrip design="Negative" hideCloseButton>{(q.error ?? create.error)!.message}</MessageStrip> : null}
      {preview.error ? <MessageStrip design="Negative" hideCloseButton>The PDF could not be opened: {preview.error}</MessageStrip> : null}
      <FlexBox justifyContent="End"><Button design="Emphasized" icon="add" disabled={create.isPending} onClick={() => create.mutate()}>New invoice</Button></FlexBox>
      <Grid columns={INVOICE_COLUMNS} state={grid.state} onStateChange={grid.onStateChange} rows={rows} loading={q.isPending}
        keyOf={(r) => String(r.id)} cellTemplates={cells} loadAll={async () => rows} fill={false} noDataText="No invoices yet"
        onRowClick={(r) => void navigate({ to: "/invoices/$id", params: { id: String(r.id) } })} />
      {preview.dialog}
    </FlexBox>
  );
}

/** Who this workspace's invoices are addressed to (§5.4), editable by the operator too. */
function BillingDetails({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const q = useQuery(orpc.billing.profile.queryOptions({ input: { tenantId } }));
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data) setForm(q.data); }, [q.data]);
  const save = useMutation({
    mutationFn: () => client.billing.saveProfile({ tenantId, profile: Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, form[f.key] ?? ""])) as never }),
    onSuccess: () => { toast("Billing details saved"); void qc.invalidateQueries({ queryKey: orpc.billing.profile.key() }); },
  });
  if (q.isPending) return <BusyIndicator active />;
  return (
    <FlexBox direction="Column" gap="0.75rem" style={{ maxWidth: 720 }}>
      {q.data === null ? <MessageStrip design="Critical" hideCloseButton>No billing details yet: nothing can be issued to this workspace until they exist.</MessageStrip> : null}
      {save.error && !problemsOf(save.error) ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      <FieldsForm id="profile" fields={PROFILE_FIELDS} values={form} problems={problemsOf(save.error)} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} />
      <FlexBox justifyContent="End"><Button design="Emphasized" disabled={save.isPending} onClick={() => save.mutate()}>Save</Button></FlexBox>
    </FlexBox>
  );
}
