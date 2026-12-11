import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, Button, CheckBox, Dialog, FlexBox, Form, FormItem, Icon, Input, Label, MessageStrip, ObjectStatus, Option, Select, Title,
} from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { money } from "@confire/ui/format/money.ts";
import { toIsoDay } from "@confire/ui/format/format.ts";
import { sortRows } from "@confire/ui/format/sortRows.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../orpc.ts";
import { eur } from "../features/billing/billing.ts";

// Every workspace at a glance (spec §5.3): its people, who is online now, this month's AI spend against
// its own ceiling (USD, the meter's), its license (licensing spec §5.6) and its unpaid invoices (EUR — the
// two are never converted). A row opens the workspace. Below, the open grants (Allow a new workspace).

export const Route = createFileRoute("/")({ component: Workspaces });

const COLUMNS: ListColumn[] = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug", width: 160 },
  { key: "createdAt", label: "Created", type: "date", width: 130 },
  { key: "staff", label: "Staff", type: "number", width: 90 },
  { key: "clients", label: "Clients", type: "number", width: 90 },
  { key: "online", label: "Online", type: "number", width: 90 },
  { key: "license", label: "License", width: 130 },
  { key: "band", label: "Band", width: 150 },
  { key: "addons", label: "Add-ons", width: 190 },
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
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const hits = (q.data?.rows ?? []).filter((r) => !s || r.name.toLowerCase().includes(s) || r.slug.includes(s));
    return sortRows(hits.map((r) => ({
      ...r, createdAt: toIsoDay(new Date(r.createdAt)), unpaid: r.unpaid.cents, overdue: r.unpaid.overdue, band: r.band.toUpperCase(),
      license: r.demo ? "Demo" : r.active ? "" : "Inactive",
      addons: [r.configurator && "Configurator", r.portal && "Portal", r.crm && "CRM"].filter(Boolean).join(", ") || "—",
    })) as Row[], state.sortBy);
  }, [q.data, search, state.sortBy]);
  const cellTemplates = useMemo(() => ({
    online: (r: Row) => <span>{Number(r.online) || "—"}</span>,
    license: (r: Row) => (r.demo ? <ObjectStatus state="Information">Demo</ObjectStatus>
      : r.active ? <span /> : <ObjectStatus state="Negative" showDefaultIcon>Inactive</ObjectStatus>),
    band: (r: Row) => (r.overBand ? <ObjectStatus state="Critical" showDefaultIcon>{`${r.band} · over band`}</ObjectStatus> : <span>{String(r.band)}</span>),
    aiCost: (r: Row) => <span>{money(Number(r.aiCost), "USD")} / {money(Number(r.ceiling), "USD")}</span>,
    unpaid: (r: Row) => <span>{Number(r.unpaid) ? `${eur(Number(r.unpaid))}${Number(r.overdue) ? ` · ${r.overdue} overdue` : ""}` : "—"}</span>,
  }), []);

  return (
    <FlexBox direction="Column" gap="1rem" style={{ padding: "1rem 1.5rem 2rem", height: "100%", boxSizing: "border-box" }}>
      <FlexBox alignItems="Center" justifyContent="SpaceBetween" gap="1rem">
        <Title level="H3">Workspaces</Title>
        <Input type="Search" placeholder="Search name or slug" accessibleName="Search workspaces" icon={<Icon name="search" />} showClearIcon value={search} onInput={(e) => setSearch(e.target.value)} style={{ width: "18rem" }} />
      </FlexBox>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      {/* The list fills what the open grants below leave. */}
      <div style={{ flex: "1 1 0", minHeight: "16rem" }}>
      <Grid columns={COLUMNS} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows}
        loading={q.isPending} keyOf={(r) => String(r.id)} cellTemplates={cellTemplates} loadAll={async () => rows}
        exportName="Workspaces" noDataText="No workspaces"
        onRowClick={(r) => void navigate({ to: "/workspaces/$id", params: { id: String(r.id) } })} />
      </div>
      <Grants />
    </FlexBox>
  );
}

const ADDONS = [["configurator", "Configurator"], ["portal", "Portal"], ["crm", "CRM"]] as const;

const GRANT_COLUMNS: ListColumn[] = [
  { key: "email", label: "Email" },
  { key: "band", label: "Band", width: 90 },
  { key: "what", label: "Grants", width: 260 },
  { key: "createdAt", label: "Granted", type: "date", width: 130 },
  { key: "revoke", label: "", width: 110, sortable: false },
];

/** Open grants (licensing spec §5.5): an email that may create one workspace, born with what the grant says. */
function Grants() {
  const qc = useQueryClient();
  const q = useQuery(orpc.grants.list.queryOptions());
  const [allowing, setAllowing] = useState(false);
  const [state, setState] = useState<GridState>({
    columns: GRANT_COLUMNS.map((c) => c.key), sortBy: [{ field: "createdAt", direction: "desc" }], groupBy: [], columnWidths: {},
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: orpc.grants.key() });
  const rows = useMemo(() => sortRows((q.data ?? []).map((g) => ({
    id: g.id, email: g.email, band: g.band.toUpperCase(), createdAt: toIsoDay(new Date(g.createdAt)),
    what: [g.demo ? "Demo" : "License", ...ADDONS.filter(([k]) => (g.demo ? !g.demoWithout.includes(k) : g[k])).map(([, l]) => l)].join(", "),
  })) as Row[], state.sortBy), [q.data, state.sortBy]);
  const revoke = useMutation({
    mutationFn: (id: string) => client.grants.revoke({ id }),
    onSuccess: () => { toast("Grant revoked"); refresh(); },
  });
  const cells = useMemo(() => ({
    revoke: (r: Row) => <Button design="Transparent" icon="decline" onClick={() => revoke.mutate(String(r.id))}>Revoke</Button>,
  }), [revoke.mutate]);
  return (
    <FlexBox direction="Column" gap="0.75rem">
      <FlexBox alignItems="Center" justifyContent="SpaceBetween" gap="1rem">
        <Title level="H4">Open grants</Title>
        <Button design="Emphasized" icon="add" onClick={() => setAllowing(true)}>Allow a new workspace</Button>
      </FlexBox>
      {q.error ?? revoke.error ? <MessageStrip design="Negative" hideCloseButton>{(q.error ?? revoke.error)!.message}</MessageStrip> : null}
      <Grid columns={GRANT_COLUMNS} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows} loading={q.isPending}
        keyOf={(r) => String(r.id)} cellTemplates={cells} loadAll={async () => rows} fill={false} noDataText="No open grants" />
      {allowing ? <AllowWorkspace onClose={() => setAllowing(false)} onDone={refresh} /> : null}
    </FlexBox>
  );
}

/** A grant: the address is mailed the sign-in link; its first workspace is born with these licenses, or in a
 *  demo of the add-ons ticked. */
function AllowWorkspace({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ email: "", band: "s" as "s" | "m" | "l", demo: true, configurator: true, portal: true, crm: true });
  const create = useMutation({
    mutationFn: () => client.grants.create({
      ...form, email: form.email.trim(), demoWithout: form.demo ? ADDONS.map(([k]) => k).filter((k) => !form[k]) : [],
    }),
    onSuccess: () => { toast("Grant sent"); onDone(); onClose(); },
  });
  const check = (k: "demo" | "configurator" | "portal" | "crm", text: string) => (
    <CheckBox text={text} checked={form[k]} onChange={(e) => {
      const on = e.target.checked;
      // Demo on ticks every add-on into it; off starts the license from none.
      setForm((f) => (k === "demo" ? { ...f, demo: on, configurator: on, portal: on, crm: on } : { ...f, [k]: on }));
    }} />
  );
  return (
    <Dialog open headerText="Allow a new workspace" onClose={onClose} initialFocus="grant-email" style={{ width: "min(32rem, 90vw)" }}
      footer={<Bar design="Footer" endContent={<>
        <Button design="Emphasized" disabled={create.isPending || !form.email.includes("@")} onClick={() => create.mutate()}>Allow</Button>
        <Button design="Transparent" onClick={onClose}>Cancel</Button>
      </>} />}>
      {create.error ? <MessageStrip design="Negative" hideCloseButton>{create.error.message}</MessageStrip> : null}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label for="grant-email" required showColon>Email</Label>}>
          <Input id="grant-email" type="Email" required value={form.email} onInput={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
        </FormItem>
        <FormItem labelContent={<Label for="grant-band" showColon>Band</Label>}>
          <Select id="grant-band" value={form.band} onChange={(e) => setForm((f) => ({ ...f, band: e.detail.selectedOption.getAttribute("value") as "s" | "m" | "l" }))}>
            <Option value="s">S</Option><Option value="m">M</Option><Option value="l">L</Option>
          </Select>
        </FormItem>
        <FormItem labelContent={<Label showColon>Licenses</Label>}>
          <FlexBox direction="Column">
            {check("demo", "Demo (the add-ons ticked, until an operator turns it off)")}
            {check("configurator", "Configurator")}
            {check("portal", "Portal")}
            {check("crm", "CRM")}
          </FlexBox>
        </FormItem>
      </Form>
    </Dialog>
  );
}
