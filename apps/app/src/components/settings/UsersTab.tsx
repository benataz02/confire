import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Button, FlexBox, Icon, Input, Label, List, ListItemGroup, ListItemStandard, MessageStrip, Option,
  SegmentedButton, SegmentedButtonItem, Select, Text, Title,
} from "@ui5/webcomponents-react";
import {
  levelOf, OWNER_ACCESS, resolveAccess, SAP_LEVELS, type SapLevel, type SapPreset,
} from "@confire/db/sap-access";
import { confirm } from "@confire/ui/confirm.ts";
import { toast } from "@confire/ui/toast.ts";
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

const ROLE_TEXT: Record<Role, string> = { owner: "ACCESS_ROLE_OWNER", admin: "ACCESS_ROLE_ADMIN", member: "ACCESS_ROLE_MEMBER" };
const LEVEL_TEXT: Record<SapLevel, string> = { none: "ACCESS_NONE", read: "ACCESS_READ", write: "ACCESS_WRITE" };
const muted = { color: "var(--sapContent_LabelColor)" };

// Below the desktop width the list becomes a Select above the matrix (the matrix needs the room).
const NARROW = "(max-width: 1023px)";
const subscribe = (cb: () => void) => {
  const m = matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useNarrow = () => useSyncExternalStore(subscribe, () => matchMedia(NARROW).matches);

export function UsersTab({ who = "role:member", onWho }: { who?: string; onWho: (who: string) => void }) {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const qc = useQueryClient();
  const narrow = useNarrow();
  const q = useQuery(orpc.access.get.queryOptions());
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // Bumped after every answer: remounts the segmented buttons so they draw what the server kept.
  const [nonce, setNonce] = useState(0);

  const done = (data: AccessView) => {
    qc.setQueryData(orpc.access.get.queryKey(), data);
    toast(t("ACCESS_SAVED"));
  };
  const common = {
    onMutate: () => setError(null),
    onError: (e: Error) => setError(e.message),
    onSettled: () => setNonce((n) => n + 1),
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
  // `mutate` is stable; the mutation results are not, and the matrix's columns depend on onSet.
  const { mutate: mutateRole } = saveRole;
  const { mutate: mutateUser } = saveUser;
  const busy = saveRole.isPending || saveUser.isPending || setRole.isPending || reset.isPending;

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

  const tree = useMemo(() => (view?.data.entities ? treeOf(view.data.entities, view.doc, view.base, search) : []),
    [view?.data.entities, view?.doc, view?.base, search]);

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

  const block = (content: ReactNode) => (
    <Block id="users-access" title={t("ACCESS_TITLE")} subtitle={t("ACCESS_SUBTITLE")}>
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
  const pickFrom = (e: { detail: { selectedItems?: unknown[]; selectedOption?: unknown } }) => {
    const el = (e.detail.selectedItems?.[0] ?? e.detail.selectedOption) as HTMLElement | undefined;
    if (el?.dataset.who && el.dataset.who !== selected) onWho(el.dataset.who);
  };

  const picker = narrow ? (
    <Select accessibleName={t("ACCESS_PICK")} onChange={pickFrom} style={{ width: "100%" }}>
      {(["owner", "admin", "member"] as const).map((r) => (
        <Option key={r} data-who={`role:${r}`} selected={selected === `role:${r}`}>{presetTitle(r)}</Option>
      ))}
      {users.map((u) => (
        <Option key={u.memberId} data-who={u.memberId} selected={selected === u.memberId}>
          {t("ACCESS_PICK_USER", u.name, roleName(u.role))}
        </Option>
      ))}
    </Select>
  ) : (
    <List selectionMode="Single" separators="Inner" accessibleName={t("ACCESS_PICK")} onSelectionChange={pickFrom}>
      <ListItemGroup headerText={t("ACCESS_ROLES")}>
        <ListItemStandard data-who="role:owner" icon="locked" text={roleName("owner")} description={t("ACCESS_OWNER_DESC")}
          selected={selected === "role:owner"} />
        {(["admin", "member"] as const).map((r) => (
          <ListItemStandard key={r} data-who={`role:${r}`} text={roleName(r)}
            description={countText(roleCount(r), "ACCESS_USER_COUNT_ONE", "ACCESS_USER_COUNT")} selected={selected === `role:${r}`} />
        ))}
      </ListItemGroup>
      <ListItemGroup headerText={t("ACCESS_USERS")}>
        {users.map((u) => (
          <ListItemStandard key={u.memberId} data-who={u.memberId} text={u.name} description={roleName(u.role)}
            icon={u.role === "owner" ? "locked" : undefined}
            additionalText={u.changes ? countText(u.changes, "ACCESS_CHANGES_ONE", "ACCESS_CHANGES") : undefined}
            additionalTextState="Information" selected={selected === u.memberId} />
        ))}
      </ListItemGroup>
    </List>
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
        <div style={{ flex: 1, minHeight: "16rem" }}>
          <SapMatrix tree={tree} userView={!!personal} search={search.trim()} disabled={busy || readOnly} nonce={nonce} onSet={onSet} />
        </div>
      ) : role === "owner" ? null : <MessageStrip design="Information" hideCloseButton>{t("ACCESS_NO_ENTITIES")}</MessageStrip>}
    </FlexBox>
  );

  // The table fills what is left of the window under the shell, the tab bar and this block's header
  // (AutoWithEmptyRows needs a parent of fixed height).
  const height = "max(28rem, calc(100vh - 16rem))";
  return block(narrow ? (
    <FlexBox direction="Column" style={{ gap: "0.75rem", height }}>{picker}{detail}</FlexBox>
  ) : (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(15rem, 18rem) 1fr", height }}>
      <div style={{ overflow: "auto", borderInlineEnd: "1px solid var(--sapList_BorderColor)", paddingInlineEnd: "0.5rem" }}>{picker}</div>
      <div style={{ paddingInlineStart: "1rem", minWidth: 0, minHeight: 0 }}>{detail}</div>
    </div>
  ));
}
