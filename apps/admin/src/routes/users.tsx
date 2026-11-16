import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, FlexBox, Input, Label, MessageStrip, Title } from "@ui5/webcomponents-react";
import { Grid, type GridState } from "@confire/ui/list-report/Grid.tsx";
import { toIsoDay } from "@confire/ui/format.ts";
import { sortRows } from "@confire/ui/sortRows.ts";
import { toast } from "@confire/ui/toast.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { authClient } from "../auth-client.ts";
import { UserActions } from "../components/UserActions.tsx";

// Every account on the platform (spec §5.3), through the admin plugin's list-users and create-user.

export const Route = createFileRoute("/users")({ component: Users });

const COLUMNS: ListColumn[] = [
  { key: "name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "role", label: "Platform role", width: 140 },
  { key: "banned", label: "Banned", width: 100 },
  { key: "createdAt", label: "Created", type: "date", width: 130 },
  { key: "actions", label: "", width: 80 },
];
const LIMIT = 100;

function Users() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  // ponytail: the first 100 by newest, narrowed by the search; the plugin's offset paging when that runs short.
  const q = useQuery({
    queryKey: ["admin-users", search],
    queryFn: async () => {
      const { data, error } = await authClient.admin.listUsers({ query: {
        limit: LIMIT, sortBy: "createdAt", sortDirection: "desc",
        ...(search.trim() ? { searchValue: search.trim(), searchField: "email" as const, searchOperator: "contains" as const } : {}),
      } });
      if (error) throw new Error(error.message ?? "Could not list users");
      return data;
    },
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["admin-users"] });
  const [state, setState] = useState<GridState>({ columns: COLUMNS.map((c) => c.key), sortBy: [], groupBy: [], columnWidths: {} });
  const rows = useMemo(() => sortRows((q.data?.users ?? []).map((u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role ?? "user", banned: !!u.banned, createdAt: toIsoDay(new Date(u.createdAt)),
  })) as Row[], state.sortBy), [q.data, state.sortBy]);
  const cells = useMemo(() => ({
    banned: (r: Row) => <span>{r.banned ? "Banned" : ""}</span>,
    actions: (r: Row) => <UserActions user={{ id: String(r.id), name: String(r.name), email: String(r.email), banned: !!r.banned }} onDone={refresh} />,
  }), []);

  return (
    <FlexBox direction="Column" gap="1rem" style={{ padding: "1rem 1.5rem 2rem", height: "100%", boxSizing: "border-box" }}>
      <FlexBox alignItems="Center" justifyContent="SpaceBetween" gap="1rem">
        <Title level="H3">Users</Title>
        <FlexBox gap="0.5rem">
          <Input placeholder="Search email" value={search} onInput={(e) => setSearch(e.target.value)} style={{ width: "18rem" }} />
          <Button design="Emphasized" icon="add" onClick={() => setCreating(true)}>Create user</Button>
        </FlexBox>
      </FlexBox>
      {q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : null}
      <Grid columns={COLUMNS} state={state} onStateChange={(p) => setState((s) => ({ ...s, ...p }))} rows={rows} loading={q.isPending}
        keyOf={(r) => String(r.id)} cellTemplates={cells} loadAll={async () => rows} exportName="Users"
        noDataText={search ? "No user matches" : "No users"} />
      {q.data && q.data.total > LIMIT ? <Label>{`Showing ${LIMIT} of ${q.data.total}: search to narrow it.`}</Label> : null}
      {creating ? <CreateUser onClose={() => setCreating(false)} onCreated={refresh} /> : null}
    </FlexBox>
  );
}

/** A new account with a password. Unverified, like any sign-up: its first sign-in mails the link
 *  (requireEmailVerification, sendOnSignIn). No role: users are users. */
function CreateUser({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof form, label: string, type = "Text") => (
    <FlexBox direction="Column" gap="0.25rem">
      <Label for={`new-${k}`} required>{label}</Label>
      <Input id={`new-${k}`} type={type as "Text"} value={form[k]} onInput={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
    </FlexBox>
  );
  const create = async () => {
    setBusy(true);
    const { error } = await authClient.admin.createUser({ name: form.name.trim(), email: form.email.trim(), password: form.password });
    setBusy(false);
    if (error) return toast(error.message ?? "Could not create the user");
    toast("User created");
    onCreated();
    onClose();
  };
  return (
    <Dialog open headerText="Create user" onClose={onClose} style={{ width: "min(28rem, 90vw)" }}
      footer={<FlexBox justifyContent="End" gap="0.5rem" style={{ width: "100%", padding: "0.5rem 0" }}>
        <Button design="Emphasized" disabled={busy || !form.name.trim() || !form.email.trim() || form.password.length < 8} onClick={() => void create()}>Create</Button>
        <Button design="Transparent" onClick={onClose}>Cancel</Button>
      </FlexBox>}>
      <FlexBox direction="Column" gap="0.75rem">
        {field("name", "Name")}
        {field("email", "Email", "Email")}
        {field("password", "Password (at least 8 characters)", "Password")}
      </FlexBox>
    </Dialog>
  );
}
