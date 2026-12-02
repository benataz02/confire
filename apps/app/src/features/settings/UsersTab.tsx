import { useCallback, useDeferredValue, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AnalyticalTable, BusyIndicator, Button, FlexBox, Icon, Input, Label, List, ListItemStandard, MessageStrip, Option, Panel,
  ObjectStatus, SegmentedButton, SegmentedButtonItem, Select, Text, Title,
  type AnalyticalTableCellInstance, type AnalyticalTableColumnDefinition, type AnalyticalTableInstance,
} from "@ui5/webcomponents-react";
import { useViewportRange } from "@ui5/webcomponents-react-base/hooks";
import {
  levelOf, OWNER_ACCESS, resolveAccess, SAP_LEVELS, type SapLevel, type SapPreset,
} from "@confire/db/sap-access";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { InviteDialog } from "@confire/ui/portal/InviteDialog.tsx";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../i18n.ts";
import { client, meQuery, orpc } from "../../orpc.ts";
import { AREA_TEXT, ROLE_AREAS } from "../../roleAreas.ts";
import { Block } from "./Block.tsx";
import { changesOf, setLevel, treeOf, type Row } from "./accessTree.ts";
import { SapMatrix } from "./SapMatrix.tsx";

// Settings → Users (sap-permissions spec, UI): who is admin or member, what each role reaches in Confire,
// and the SAP access matrix of a role preset or of one person (the preset plus their exceptions). Every
// change saves the whole document at once, one save in flight; the server decides who may edit what
// (access.ts) and the page only greys out what it would refuse.

type AccessView = Awaited<ReturnType<typeof client.access.get>>;
type Role = "owner" | "admin" | "member";
type Preset = "admin" | "member";
type UserFilter = "all" | Preset | "changed";

const ROLE_TEXT: Record<Role, string> = { owner: "ACCESS_ROLE_OWNER", admin: "ACCESS_ROLE_ADMIN", member: "ACCESS_ROLE_MEMBER" };
const LEVEL_TEXT: Record<SapLevel, string> = { none: "ACCESS_NONE", read: "ACCESS_READ", write: "ACCESS_WRITE" };
const FILTER_TEXT: Record<UserFilter, string> = {
  all: "ACCESS_FILTER_ALL", admin: "ACCESS_ROLE_ADMIN", member: "ACCESS_ROLE_MEMBER", changed: "ACCESS_FILTER_CHANGED",
};
const muted = { color: "var(--sapContent_LabelColor)" };

export function UsersTab({ who = "role:member", onWho }: { who?: string; onWho: (who: string) => void }) {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const qc = useQueryClient();
  // Below the desktop width the picker folds into a panel above the matrix (the matrix needs the room). On a
  // phone the page scrolls instead of fitting the window (settings.tsx), so the tables get heights of their own.
  const range = useViewportRange();
  const phone = range === "Phone";
  const narrow = phone || range === "Tablet";
  const q = useQuery(orpc.access.get.queryOptions());
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // The table follows the search a beat behind the field, so typing never waits on it.
  const query = useDeferredValue(search);
  const [userSearch, setUserSearch] = useState("");
  const [userFilter, setUserFilter] = useState<UserFilter>("all");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  // Bumped after a refusal: remounts the segmented buttons so they draw what the server kept.
  const [nonce, setNonce] = useState(0);

  const done = (data: AccessView) => {
    qc.setQueryData(orpc.access.get.queryKey(), data);
    toast(t("ACCESS_SAVED"));
  };
  const common = {
    onMutate: () => setError(null),
    // Only a refusal: a kept change redraws the rows it moved by itself (their keys hold the level).
    onError: (e: Error) => { setError(e.message); setNonce((n) => n + 1); },
  };
  const saveRole = useMutation(orpc.access.saveRole.mutationOptions({
    ...common,
    onSuccess: (data, v) => {
      done(data);
      // One's own preset: the side nav follows `me.sap`, read again on the next load.
      if (v.role === data.me.role) void qc.invalidateQueries({ queryKey: meQuery.queryKey });
    },
  }));
  const saveUser = useMutation(orpc.access.saveUser.mutationOptions({ ...common, onSuccess: done }));
  const setRole = useMutation(orpc.access.setRole.mutationOptions({ ...common, onSuccess: done }));
  const reset = useMutation(orpc.access.resetUsers.mutationOptions({ ...common, onSuccess: done }));
  // The dialog shows its own refusal; the page's strip is for the rest.
  const invite = useMutation(orpc.access.invite.mutationOptions({
    onSuccess: (data, v) => {
      qc.setQueryData(orpc.access.get.queryKey(), data);
      setInviting(false);
      toast(t("ACCESS_INVITE_SENT", v.email));
    },
  }));
  const cancelInvite = useMutation(orpc.access.cancelInvite.mutationOptions({ ...common, onSuccess: done }));
  // `mutate` is stable; the mutation results are not, and the matrix's columns depend on onSet.
  const { mutate: mutateRole } = saveRole;
  const { mutate: mutateUser } = saveUser;
  const busy = saveRole.isPending || saveUser.isPending || setRole.isPending || reset.isPending || cancelInvite.isPending;

  // What is drawn: the stored view with the save in flight laid over it.
  const view = useMemo(() => {
    const data = q.data;
    if (!data) return null;
    const presets: Record<Preset, SapPreset> = { ...data.presets };
    const sr = saveRole.isPending ? saveRole.variables : undefined;
    if (sr) presets[sr.role] = { fallback: sr.fallback, levels: sr.levels };
    const users = data.users.map((u) => {
      let { levels, role } = u;
      if (saveUser.isPending && saveUser.variables?.memberId === u.memberId) levels = saveUser.variables.levels;
      if (reset.isPending && reset.variables?.memberIds.includes(u.memberId)) levels = {};
      if (setRole.isPending && setRole.variables?.memberId === u.memberId) role = setRole.variables.role;
      const changes = role === "owner" ? 0 : changesOf(levels, presets[role]);
      return { ...u, levels, role, changes };
    });
    const user = who.startsWith("role:") ? undefined : users.find((u) => u.memberId === who);
    const asRole = who.slice("role:".length) as Role;
    const role: Role = user?.role ?? (Object.hasOwn(ROLE_TEXT, asRole) ? asRole : "member");
    const preset = role === "owner" ? OWNER_ACCESS : presets[role];
    const personal = user && role !== "owner" ? user : undefined;
    const doc = personal ? resolveAccess(role, preset, personal.levels) : preset;
    const base = personal ? preset : null;
    return {
      data, users, user, role, preset, personal, doc, base,
      selected: user ? user.memberId : `role:${role}`,
      readOnly: role === "owner" || (role === "admin" && data.me.role !== "owner"),
      excepted: user ? [] : users.filter((u) => u.role === role && u.changes > 0).map((u) => u.memberId),
    };
  }, [q.data, who, saveRole.isPending, saveRole.variables, saveUser.isPending, saveUser.variables,
    reset.isPending, reset.variables, setRole.isPending, setRole.variables]);

  const tree = useMemo(() => (view?.data.entities ? treeOf(view.data.entities, view.doc, view.base, query) : []),
    [view?.data.entities, view?.doc, view?.base, query]);

  // The people, searched by name or email and filtered by role or by having exceptions. Memoized: the
  // table's data must keep its identity, or it rebuilds every row on each render of this page.
  const found = useMemo(() => {
    const uq = userSearch.trim().toLowerCase();
    return (view?.users ?? []).filter((u) =>
      (userFilter === "all" || (userFilter === "changed" ? u.changes > 0 : u.role === userFilter))
      && (!uq || u.name.toLowerCase().includes(uq) || u.email.toLowerCase().includes(uq)));
  }, [view?.users, userSearch, userFilter]);

  const onSet = useCallback((row: Row, level: SapLevel) => {
    // The level it already shows (a group's selected item clicked off): only draw it again.
    if (row.level === level) return setNonce((n) => n + 1);
    if (!view || busy || view.readOnly) return;
    const names = row.subRows ? row.subRows.map((r) => r.name!) : [row.name!];
    const { personal, preset, role } = view;
    if (personal) {
      const levels = setLevel(personal.levels, names, level, (n) => levelOf(preset, n));
      if (JSON.stringify(levels) === JSON.stringify(personal.levels)) setNonce((n) => n + 1);
      else mutateUser({ memberId: personal.memberId, levels });
    } else if (role !== "owner") {
      const levels = setLevel(preset.levels, names, level, () => preset.fallback);
      if (JSON.stringify(levels) === JSON.stringify(preset.levels)) setNonce((n) => n + 1);
      else mutateRole({ role, fallback: preset.fallback, levels });
    }
  }, [view, busy, mutateUser, mutateRole]);

  // Inviting onto the staff is the owner's (access.invite), like a role change.
  const owner = q.data?.me.role === "owner";
  const block = (content: ReactNode) => (
    <Block id="users-access" title={t("ACCESS_TITLE")} subtitle={t("ACCESS_SUBTITLE")} fill
      actions={owner ? <Button icon="add-employee" onClick={() => { invite.reset(); setInviting(true); }}>{t("ACCESS_INVITE")}</Button> : undefined}>
      {inviting ? (
        <InviteDialog headerText={t("ACCESS_INVITE")} defaultRole="member" busy={invite.isPending} error={invite.error?.message}
          roles={(["member", "admin"] as const).map((r) => ({ value: r, text: t(ROLE_TEXT[r]), help: ROLE_AREAS[r].map((a) => t(AREA_TEXT[a])).join(", ") }))}
          onSubmit={(v) => invite.mutate(v)} onClose={() => setInviting(false)} />
      ) : null}
      {error ? <MessageStrip design="Negative" onClose={() => setError(null)}>{error}</MessageStrip> : null}
      {content}
    </Block>
  );
  if (!view) {
    return block(q.error ? <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip> : <BusyIndicator active />);
  }

  const { data, users, user, role, preset, personal, readOnly, excepted, selected } = view;
  const roleName = (r: Role) => t(ROLE_TEXT[r]);
  const presetTitle = (r: Role) => (r === "owner" ? roleName(r) : t("ACCESS_PRESET", roleName(r)));
  const countText = (n: number, one: string, many: string) => (n === 1 ? t(one) : t(many, String(n)));
  const roleCount = (r: Role) => users.filter((u) => u.role === r).length;
  const pickFrom = (e: { detail: { selectedItems: unknown[] } }) => {
    const el = e.detail.selectedItems[0] as HTMLElement | undefined;
    if (el?.dataset.who && el.dataset.who !== selected) {
      onWho(el.dataset.who);
      setPickerOpen(false);
    }
  };


  const picker = (
    <FlexBox direction="Column" style={{ gap: "0.5rem", height: "100%", minHeight: 0 }}>
      <List selectionMode="Single" separators="Inner" headerText={t("ACCESS_ROLES")} accessibleName={t("ACCESS_ROLES")}
        onSelectionChange={pickFrom} style={{ flexShrink: 0 }}>
        {/* One line each: the people table below gets the height. */}
        <ListItemStandard data-who="role:owner" icon="locked" text={roleName("owner")} additionalText={t("ACCESS_OWNER_DESC")}
          selected={selected === "role:owner"} />
        {(["admin", "member"] as const).map((r) => (
          <ListItemStandard key={r} data-who={`role:${r}`} text={roleName(r)}
            additionalText={countText(roleCount(r), "ACCESS_USER_COUNT_ONE", "ACCESS_USER_COUNT")} selected={selected === `role:${r}`} />
        ))}
      </List>
      {data.invitations.length ? (
        // Pending until accepted; the owner cancels one with its delete button.
        <List selectionMode={owner ? "Delete" : "None"} separators="Inner" headerText={t("ACCESS_INVITED")} style={{ flexShrink: 0 }}
          onItemDelete={(e) => {
            const id = (e.detail.item as HTMLElement).dataset.id;
            if (id && !busy) cancelInvite.mutate({ id });
          }}>
          {data.invitations.map((i) => (
            <ListItemStandard key={i.id} data-id={i.id} text={i.email}
              additionalText={i.expired ? t("ACCESS_INVITE_EXPIRED") : roleName(i.role)} additionalTextState={i.expired ? "Critical" : "None"} />
          ))}
        </List>
      ) : null}
      <Title level="H6" style={{ padding: "0.25rem 1rem 0" }}>{t("ACCESS_USERS")}</Title>
      <Input type="Search" showClearIcon icon={<Icon name="search" />} value={userSearch} placeholder={t("ACCESS_USER_SEARCH")}
        accessibleName={t("ACCESS_USER_SEARCH")} style={{ width: "100%", flexShrink: 0 }}
        onInput={(e) => setUserSearch(e.target.value)} />
      <Select accessibleName={t("ACCESS_USER_FILTER")} style={{ width: "100%", flexShrink: 0 }}
        onChange={(e) => setUserFilter((e.detail.selectedOption as HTMLElement).dataset.filter as UserFilter)}>
        {(["all", "admin", "member", "changed"] as const).map((f) => (
          <Option key={f} data-filter={f} selected={userFilter === f}>{t(FILTER_TEXT[f])}</Option>
        ))}
      </Select>
      {/* The table draws only the rows in sight, so a workspace of hundreds costs what a page does. */}
      <div style={{ flex: 1, minHeight: "10rem" }}>
        <UserTable users={found} selected={selected} onPick={(id) => { onWho(id); setPickerOpen(false); }} />
      </div>
    </FlexBox>
  );

  const levelButtons = (current: SapLevel, onPick: (l: SapLevel) => void, label: string) => (
    <SegmentedButton key={`${current}|${nonce}`} itemsFitContent accessibleName={label}
      onSelectionChange={(e) => {
        const l = (e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.level as SapLevel | undefined;
        if (l && l !== current) onPick(l);
      }}>
      {SAP_LEVELS.map((l) => (
        <SegmentedButtonItem key={l} data-level={l} selected={current === l} disabled={busy || readOnly}>{t(LEVEL_TEXT[l])}</SegmentedButtonItem>
      ))}
    </SegmentedButton>
  );

  const detail = (
    <FlexBox direction="Column" style={{ gap: "0.75rem", minWidth: 0, minHeight: 0, height: "100%" }}>
      <FlexBox alignItems="Baseline" wrap="Wrap" style={{ gap: "0.5rem" }}>
        <Title level="H5">{user ? user.name : presetTitle(role)}</Title>
        {user ? <Text style={muted}>{user.email}</Text> : null}
      </FlexBox>
      {user ? (
        <FlexBox alignItems="Center" style={{ gap: "0.5rem" }}>
          <Label showColon>{t("ACCESS_ROLE")}</Label>
          {data.me.role === "owner" && user.role !== "owner" ? (
            // Remounted after every answer: UI5 keeps a refused pick selected otherwise.
            <Select key={`${user.role}|${nonce}`} accessibleName={t("ACCESS_ROLE")} disabled={busy} style={{ width: "12rem" }}
              onChange={(e) => {
                const next = (e.detail.selectedOption as HTMLElement | undefined)?.dataset.role as Preset | undefined;
                if (next && next !== user.role) setRole.mutate({ memberId: user.memberId, role: next });
              }}>
              {(["admin", "member"] as const).map((r) => (
                <Option key={r} data-role={r} selected={user.role === r}>{roleName(r)}</Option>
              ))}
            </Select>
          ) : <Text>{roleName(user.role)}</Text>}
        </FlexBox>
      ) : null}
      <FlexBox alignItems="Baseline" style={{ gap: "0.5rem" }}>
        <Label showColon style={{ flexShrink: 0 }}>{t("ACCESS_INCLUDES")}</Label>
        <Text style={{ minWidth: 0 }}>{ROLE_AREAS[role].map((a) => t(AREA_TEXT[a])).join(", ")}</Text>
      </FlexBox>
      {/* Not UI5's Toolbar: it lays its items out in its shadow DOM, so the search could not take the
          free width, and at a laptop's width it hid Clear exceptions in its overflow. This wraps. */}
      <FlexBox alignItems="Center" wrap="Wrap" style={{ gap: "0.5rem 1rem" }}>
        {data.entities ? (
          <Input type="Search" icon={<Icon name="search" />} value={search} placeholder={t("ACCESS_SEARCH")}
            accessibleName={t("ACCESS_SEARCH")} style={{ flex: "1 1 14rem" }}
            onInput={(e) => setSearch(e.target.value)} />
        ) : null}
        {!user ? (
          <>
            <FlexBox alignItems="Center" style={{ gap: "0.5rem" }}>
              <Label showColon>{t("ACCESS_FALLBACK")}</Label>
              {levelButtons(preset.fallback, (fallback) => {
                if (role !== "owner") saveRole.mutate({ role, fallback, levels: preset.levels });
              }, t("ACCESS_FALLBACK"))}
            </FlexBox>
            {role !== "owner" ? (
              <FlexBox alignItems="Center" style={{ gap: "0.25rem" }}>
                <Text>{countText(excepted.length, "ACCESS_EXCEPTIONS_ONE", "ACCESS_EXCEPTIONS")}</Text>
                <Button design="Transparent" disabled={busy || readOnly || !excepted.length}
                  onClick={async () => {
                    if (await confirm({ title: t("ACCESS_CLEAR"), message: t("ACCESS_CLEAR_MESSAGE", roleName(role)),
                      actionText: t("ACCESS_CLEAR"), destructive: true })) reset.mutate({ memberIds: excepted });
                  }}>{t("ACCESS_CLEAR")}</Button>
              </FlexBox>
            ) : null}
          </>
        ) : role === "owner" ? null : (
          <Button design="Transparent" icon="reset" disabled={busy || readOnly || !personal?.changes}
            onClick={() => personal && reset.mutate({ memberIds: [personal.memberId] })}>{t("ACCESS_RESET")}</Button>
        )}
      </FlexBox>
      {role === "owner" ? <MessageStrip design="Information" hideCloseButton>{t("ACCESS_OWNER_READONLY")}</MessageStrip>
        : readOnly ? <MessageStrip design="Information" hideCloseButton>{t("ACCESS_ADMIN_READONLY")}</MessageStrip> : null}
      {data.entities ? (
        <div style={phone ? { height: "70dvh" } : { flex: 1, minHeight: "16rem" }}>
          <SapMatrix tree={tree} userView={!!personal} search={query.trim()} disabled={busy || readOnly} nonce={nonce} onSet={onSet} />
        </div>
      ) : role === "owner" ? null : <MessageStrip design="Information" hideCloseButton>{t("ACCESS_NO_ENTITIES")}</MessageStrip>}
    </FlexBox>
  );

  // The split takes what the page leaves under the block's header (the section fits the page): the
  // tables' AutoWithEmptyRows needs a box of fixed height, and the page then has no scroll of its own.
  const fill = { flex: 1, minHeight: "28rem" };
  return block(narrow ? (
    // The people fold away above the matrix, which needs the room; the header says whose access it is.
    // Open, they take the matrix's place until one is picked.
    <FlexBox direction="Column" style={{ gap: "0.75rem", ...fill }}>
      <Panel collapsed={!pickerOpen} onToggle={(e) => setPickerOpen(!e.target.collapsed)} style={{ flexShrink: 0 }}
        headerText={`${t("ACCESS_PICK")}: ${user ? user.name : presetTitle(role)}`}>
        {pickerOpen ? <div style={{ height: phone ? "75dvh" : "min(32rem, 50vh)" }}>{picker}</div> : null}
      </Panel>
      {pickerOpen ? null : <div style={{ flex: 1, minHeight: 0 }}>{detail}</div>}
    </FlexBox>
  ) : (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(18rem, 22rem) 1fr", ...fill }}>
      <div style={{ minHeight: 0, borderInlineEnd: "1px solid var(--sapList_BorderColor)", paddingInlineEnd: "0.5rem" }}>{picker}</div>
      <div style={{ paddingInlineStart: "1rem", minWidth: 0, minHeight: 0 }}>{detail}</div>
    </div>
  ));
}

type UserRow = AccessView["users"][number] & { changes: number };

/** Settings → Users' people: name and email, their role, and how many exceptions they carry. One click
 *  shows their access; clicking the shown one again keeps it shown (a pick, not a toggle). */
function UserTable({ users, selected, onPick }: { users: UserRow[]; selected: string; onPick: (memberId: string) => void }) {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const table = useRef<AnalyticalTableInstance>(null);
  const columns = useMemo<AnalyticalTableColumnDefinition[]>(() => [
    {
      id: "name", Header: t("ACCESS_USERS"), accessor: "name",
      Cell: ({ row }: AnalyticalTableCellInstance) => {
        const u = row.original as UserRow;
        return (
          <FlexBox direction="Column" style={{ minWidth: 0 }}>
            <Text maxLines={1}>{u.name}</Text>
            <Text maxLines={1} style={{ ...muted, fontSize: "var(--sapFontSmallSize)" }}>{u.email}</Text>
          </FlexBox>
        );
      },
    },
    {
      id: "role", Header: t("ACCESS_ROLE"), accessor: "role", width: 112,
      Cell: ({ row }: AnalyticalTableCellInstance) => {
        const u = row.original as UserRow;
        return (
          <FlexBox direction="Column" style={{ minWidth: 0 }}>
            <Text maxLines={1}>{t(ROLE_TEXT[u.role])}</Text>
            {u.changes ? (
              <ObjectStatus state="Information">
                {u.changes === 1 ? t("ACCESS_CHANGES_ONE") : t("ACCESS_CHANGES", String(u.changes))}
              </ObjectStatus>
            ) : null}
          </FlexBox>
        );
      },
    },
  ], [i18n]); // `t` is i18n's own getText
  const selectedRowIds = useMemo(() => ({ [selected]: true }), [selected]);
  const reactTableOptions = useMemo(() => ({ getRowId: (u: UserRow) => u.memberId }), []);
  return (
    <AnalyticalTable data={users} columns={columns} tableInstance={table} reactTableOptions={reactTableOptions}
      selectionMode="Single" selectionBehavior="RowOnly" selectedRowIds={selectedRowIds}
      onRowSelect={(e) => {
        const id = e.detail.row?.id;
        if (!id) return;
        if (e.detail.isSelected) onPick(id);
        else table.current?.toggleRowSelected?.(id, true);
      }}
      visibleRowCountMode="AutoWithEmptyRows" rowHeight={52} headerRowHeight={36}
      noDataText={t("ACCESS_NO_USER")} accessibleName={t("ACCESS_USERS")} style={{ height: "100%" }} />
  );
}
