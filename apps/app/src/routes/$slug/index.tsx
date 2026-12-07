import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { t, title } from "../../head.ts";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  Button, ObjectPage, ObjectPageHeader, ObjectPageSection, ObjectPageTitle, Text, Title, Toolbar, ToolbarButton,
} from "@ui5/webcomponents-react";
import { BillingNotice } from "../../features/settings/BillingSettings.tsx";
import { Tile, type TileProps } from "@confire/ui/home/Tile.tsx";
import { useGreeting } from "@confire/ui/home/greeting.ts";
import { HOME_KEY, type HomeLayout, type PinnedTile } from "@confire/ui/home/homeLayout.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { ListQuery } from "@confire/ui/types.ts";
import { meQuery, orpc, useCurrency, useIsAdmin } from "../../orpc.ts";
import { canRead } from "@confire/db/sap-access";
import { hasArea } from "../../roleAreas.ts";
import { useI18n } from "../../i18n.ts";
import { B1_DOCUMENTS, B1_FEATURES, BEAS_PAGES } from "../../features/b1/index.ts";
import { b1Label } from "../../features/b1/localize.ts";
import { formatValue } from "../../features/reports/widgets.ts";
import { pageAllowed, type ShellLicense } from "../../features/license/license.ts";

// The workspace home, the portal home's layout: the caller's own figures first, then the side nav's
// groups, each a section of launchpad tiles. A tile's count is a to-do, and the tile opens its list
// filtered to exactly those rows (the list reads its filters off the URL), so the number and the list
// never disagree. Each user edits their own home (B1 Web Client's Edit Home Page): the tiles pinned
// from a list (Save as Tile), which built-in ones show, and the order (homeLayout.ts).
export const Route = createFileRoute("/$slug/")({
  head: () => title(t("NAV_HOME")),
  // What the page waits on (Postgres only, so a hover may warm it too), started with the route's
  // code rather than once it has mounted. Not awaited: a click never waits for it. Only what is not
  // cached yet (staleTime here decides the prefetch alone); the page's own reads refresh the rest.
  loader: ({ context: { queryClient } }) => {
    for (const q of [orpc.home.overview.queryOptions(), orpc.reports.tiles.queryOptions(), orpc.views.getState.queryOptions({ input: { key: HOME_KEY } })])
      void queryClient.prefetchQuery({ ...q, staleTime: Infinity } as never);
  },
  component: Home,
});

const flag = (n: number | undefined, state: "Critical" | "Negative") => (n ? state : undefined);

type HomeTile = TileProps & { id?: string };
const idOf = (tile: HomeTile) => tile.id ?? `${tile.to}${tile.search ? `?${new URLSearchParams(tile.search)}` : ""}`;

/** A pinned tile's count: its list's own read (the same fence), one row, the total. */
const COUNTS: Record<string, (query: ListQuery) => object> = {
  // Page 1 counts SAP's and the drafts together (a step filter counts Confire's sides alone).
  "/quotations": (query) => orpc.quotations.rows.queryOptions({ input: { query, count: true } }),
  "/models": (query) => orpc.models.rows.queryOptions({ input: { query, top: 1 } }),
  "/reports": (query) => orpc.reports.rows.queryOptions({ input: { query, top: 1 } }),
  "/masterdata": (query) => orpc.masterdata.rows.queryOptions({ input: { query, top: 1 } }),
  "/portal/invitations": (query) => orpc.portalInvitations.rows.queryOptions({ input: { query, top: 1 } }),
};
const countQuery = (p: PinnedTile, license: ShellLicense | undefined): object | null => {
  // A list the license leaves out is neither counted nor shown.
  if (!pageAllowed(p.to, license)) return null;
  const entity = /^\/b1\/([^/]+)$/.exec(p.to)?.[1];
  if (entity) return orpc.entities.rows.queryOptions({ input: { entity, query: p.query, count: true } });
  return COUNTS[p.to]?.(p.query) ?? null;
};

function Home() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const isAdmin = useIsAdmin();
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const billing = useQuery({ ...orpc.billing.profile.queryOptions(), enabled: isAdmin });
  const billingMissing = isAdmin && billing.data === null;
  const currency = useCurrency();
  const me = useQuery(meQuery).data;
  const { greeting, today } = useGreeting(me?.user);
  // Quotations need Read on SAP's Quotations (every quotations procedure checks it); a workspace without SAP has none.
  const quotations = !!me?.sap && canRead(me.sap, "Quotations") && !me.sapOptional;
  const overview = useQuery(orpc.home.overview.queryOptions());
  const o = overview.data;
  // The user's saved reports, each its last run's headline: no SAP call here (reports spec §6.1).
  const reportTiles = useQuery(orpc.reports.tiles.queryOptions());
  const reports = reportTiles.data;
  // Open documents per SAP list: one read through the agent, its own query, so the page never waits
  // on it and an agent that is down just leaves the tiles without a number. Once per sign-in: neither
  // coming back home nor refocusing the window reads it again (sign-out clears the cache), and the
  // server shares one SAP read across the workspace for ten minutes.
  const openCounts = useQuery({ ...orpc.home.openCounts.queryOptions(), staleTime: Infinity, gcTime: Infinity, retry: false });

  const homeOpts = orpc.views.getState.queryOptions({ input: { key: HOME_KEY } });
  const saved = useQuery(homeOpts);
  // Edit Home Page works on a draft; Save writes it whole, Cancel drops it.
  const [draft, setDraft] = useState<HomeLayout | null>(null);
  const editing = draft !== null;
  const layout: HomeLayout = draft ?? (saved.data as HomeLayout | null) ?? {};
  const save = useMutation({
    ...orpc.views.setState.mutationOptions(),
    onSuccess: (_r, v) => { qc.setQueryData(homeOpts.queryKey, v.value as never); setDraft(null); },
    // The draft stays, so nothing edited is lost; Save again or Cancel.
    onError: (e) => toast(`${ui.getText("UI_SAVE_FAILED")}: ${e.message}`),
  });
  const edit = (f: (l: HomeLayout) => HomeLayout) => setDraft((d) => f(d ?? layout));

  // Each pinned tile counts once per sign-in, as the open counts do: an SAP list's count is a read
  // through the agent. A list it cannot count (gone, or no longer readable) leaves it a link.
  const pinned = layout.pinned ?? [];
  const counts = useQueries({
    queries: pinned.map((p) => {
      const q = countQuery(p, me?.license);
      return { ...(q ?? { queryKey: ["home-pinned", p.id], queryFn: () => null }), enabled: !!q,
        select: (d: { total?: number } | null) => d?.total, staleTime: Infinity, gcTime: Infinity, retry: false };
    }) as never[],
  }) as { data?: number; isLoading: boolean }[];

  const groups: { id: string; title: string; tiles: HomeTile[] }[] = [
    {
      id: "pinned", title: t("HOME_PINNED"),
      tiles: pinned.map((p, i) => ({
        id: p.id, title: p.title, subtitle: p.subtitle, icon: "add-favorite", to: p.to, search: p.search,
        value: counts[i]?.data, loading: counts[i]?.isLoading,
      })),
    },
    {
      id: "actions", title: t("HOME_QUICK_ACTIONS"),
      tiles: [
        // The caller's own quotations: their sales employee's (`mine`), each tile its list filtered.
        ...(quotations ? [
          { title: t("QUOTATION_NEW"), icon: "add", to: "/quotations/new" },
          { title: t("HOME_MY_DRAFTS"), subtitle: t("HOME_MY_DRAFTS_SUB"), icon: "edit", value: o?.myDrafts, to: "/quotations", search: { Step: "draft", mine: "yes" } },
          { title: t("HOME_AWAITING"), subtitle: t("HOME_AWAITING_SUB"), icon: "pending", value: o?.awaitingCustomer, to: "/quotations", search: { Step: "quoted", mine: "yes" } },
          { title: t("HOME_ACCEPTED"), subtitle: t("HOME_ACCEPTED_SUB"), icon: "accept", value: o?.accepted, state: flag(o?.accepted, "Critical"), to: "/quotations", search: { Step: "accepted", mine: "yes" } },
        ] : []),
        // A figure, not a link: the report tiles' compact money ("€12.3K"), on a 2×1 — a square's
        // number has no room for "123,5 mil €" beside the icon.
        {
          id: "myQuoted", title: t("HOME_MY_QUOTED"), icon: "sales-document", wide: true,
          subtitle: o && t(o.myQuoted === 1 ? "HOME_QUOTATIONS_ONE" : "HOME_QUOTATIONS_MANY", String(o.myQuoted)),
          value: o && formatValue(o.myQuotedValue, "money", currency ?? null),
        },
      ],
    },
    {
      id: "configurator", title: t("NAV_CONFIGURATOR"),
      tiles: [
        ...(hasArea(me?.role, "models") ? [{ title: t("NAV_MODELS"), icon: "tree", value: o?.models, to: "/models" }] : []),
        ...(hasArea(me?.role, "masterdata") ? [{ title: t("NAV_MASTERDATA"), subtitle: t("HOME_SYNC_ERRORS"), icon: "table-view", value: o?.syncErrors, state: flag(o?.syncErrors, "Negative"), to: "/masterdata" }] : []),
      ],
    },
    {
      id: "reports", title: t("HOME_REPORTS"),
      tiles: [
        // The 11rem square holds the title and the figure; a money figure ("450,1 mil €") gets the
        // wide tile, as My quoted value does. The report's subtitle stays on its page.
        ...(reports ?? []).map((r): TileProps => ({
          title: r.title || t("REPORT_UNTITLED"), icon: "business-objects-experience", wide: r.format === "money",
          value: r.value === null ? undefined : formatValue(r.value, r.format, r.currency),
          to: `/reports/${r.id}`,
        })),
      ],
    },
    {
      id: "portal", title: t("NAV_PORTAL"),
      tiles: [
        // Drafts customers submitted, waiting on staff (quotations from the portal).
        ...(quotations ? [{
          title: t("NAV_QUOTATIONS"), subtitle: t("HOME_NEW_FROM_PORTAL"), icon: "inbox", value: o?.newFromPortal, state: flag(o?.newFromPortal, "Critical"),
          to: "/quotations", search: { Step: "draft", FromPortal: "yes" },
        }] : []),
        ...(hasArea(me?.role, "invitations") ? [
          { title: t("NAV_INVITATIONS"), subtitle: t("HOME_OPEN"), icon: "paper-plane", value: o?.openInvitations, to: "/portal/invitations", search: { state: "pending" } },
        ] : []),
      ],
    },
    // A document's tile counts its open ones and opens its list on them; master data has no to-do.
    {
      id: "sap", title: t("NAV_SAP"),
      tiles: [
        // Quotations first: the drafts, and SAP's open ones (the open count is SAP's).
        ...(quotations ? [
          { title: t("NAV_QUOTATIONS"), subtitle: t("HOME_DRAFTS"), icon: "sales-quote", value: o?.drafts, to: "/quotations", search: { Step: "draft" } },
          { id: "quotations:open", title: t("NAV_QUOTATIONS"), subtitle: t("HOME_OPEN"), icon: "sales-quote", value: openCounts.data?.Quotations,
            loading: openCounts.isPending, to: "/quotations", search: { DocumentStatus: "bost_Open" } },
        ] : []),
        ...Object.values(B1_FEATURES).filter((f) => (!BEAS_PAGES.has(f.entity) || me?.beas) && !!me?.sap && canRead(me.sap, f.entity)).map((f) => ({
        title: b1Label(f.entity, t), icon: f.icon, to: `/b1/${f.entity}`,
        ...(B1_DOCUMENTS.has(f.entity) ? { subtitle: t("HOME_OPEN"), value: openCounts.data?.[f.entity], loading: openCounts.isPending, search: { DocumentStatus: "bost_Open" } } : {}),
      })),
      ],
    },
  ];

  // The user's order, a tile it does not list keeping its place after the listed ones; hidden tiles
  // only while editing, to show them again. A section with no tiles (Reports, before a report is
  // saved) is left out.
  const hidden = new Set(layout.hidden ?? []);
  const rank = (tile: HomeTile) => {
    const i = layout.order?.indexOf(idOf(tile)) ?? -1;
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const shown = groups
    .map((g) => ({ ...g, tiles: [...g.tiles].sort((a, b) => rank(a) - rank(b)).filter((tile) => pageAllowed(tile.to, me?.license) && (editing || !hidden.has(idOf(tile)))) }))
    .filter((g) => g.tiles.length);

  // Within its section: the section's ids go to the end of `order` in their new order.
  const move = (ids: string[], id: string, to: number) => {
    if (to < 0 || to >= ids.length) return;
    const next = ids.filter((x) => x !== id);
    next.splice(to, 0, id);
    edit((l) => ({ ...l, order: [...(l.order ?? []).filter((x) => !ids.includes(x)), ...next] }));
  };
  // A pinned tile is removed; a built-in one is hidden, and can be shown again.
  const toggle = (section: string, id: string) => edit((l) => section === "pinned"
    ? { ...l, pinned: l.pinned?.filter((p) => p.id !== id), order: l.order?.filter((x) => x !== id) }
    : { ...l, hidden: l.hidden?.includes(id) ? l.hidden.filter((x) => x !== id) : [...(l.hidden ?? []), id] });
  const drag = useRef<string | null>(null);

  // The tiles appear together once the Postgres reads that decide them are in (which tiles, their
  // order, their figures), not tile by tile with the layout shuffling them after. The SAP counts
  // still come later, each tile already in its place with its own shimmer.
  const ready = !saved.isPending && !overview.isPending && !reportTiles.isPending && !(isAdmin && billing.isPending);

  return (
    <ObjectPage hidePinButton
      titleArea={
        <ObjectPageTitle header={<Title>{greeting}</Title>} subHeader={<Text>{today}</Text>}
          actionsBar={
            <Toolbar design="Transparent">
              {editing ? (
                <>
                  <ToolbarButton design="Emphasized" text={ui.getText("UI_SAVE")} disabled={save.isPending}
                    onClick={() => save.mutate({ key: HOME_KEY, value: draft })} />
                  <ToolbarButton design="Transparent" text={ui.getText("UI_CANCEL")} onClick={() => setDraft(null)} />
                </>
              ) : (
                <ToolbarButton design="Transparent" icon="edit" tooltip={t("HOME_EDIT")} accessibleName={t("HOME_EDIT")} disabled={!ready} onClick={() => setDraft(layout)} />
              )}
            </Toolbar>
          } />
      }
      // Admins, until the workspace has billing details (admin-panel spec §5.4).
      headerArea={ready && billingMissing ? <ObjectPageHeader><BillingNotice onAdd={() => void navigate({ to: "/$slug/settings", search: { tab: "billing" } })} /></ObjectPageHeader> : undefined}>
      {!ready ? undefined : shown.map((g) => {
        const ids = g.tiles.map(idOf);
        return (
          <ObjectPageSection key={g.id} id={g.id} titleText={g.title}>
            <div className="cf-tiles">
              {g.tiles.map((tile, i) => {
                const id = ids[i]!;
                if (!editing) return <Tile key={id} {...tile} />;
                const off = hidden.has(id);
                const action = off ? "HOME_TILE_SHOW" : g.id === "pinned" ? "HOME_TILE_REMOVE" : "HOME_TILE_HIDE";
                return (
                  <div key={id} className={off ? "cf-tile-edit cf-tile-off" : "cf-tile-edit"} tabIndex={0} draggable
                    title={t("HOME_TILE_MOVE")} aria-label={`${tile.title}. ${t("HOME_TILE_MOVE")}`}
                    onDragStart={() => { drag.current = id; }}
                    onDragOver={(e) => { if (drag.current && ids.includes(drag.current)) e.preventDefault(); }}
                    onDrop={() => { if (drag.current) move(ids, drag.current, i); drag.current = null; }}
                    onKeyDown={(e) => {
                      const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                      if (e.ctrlKey && step) { e.preventDefault(); move(ids, id, i + step); }
                    }}>
                    <Tile {...tile} to={undefined} />
                    <Button className="cf-tile-edit-btn" design="Transparent" icon={off ? "add" : "decline"}
                      tooltip={t(action)} accessibleName={`${t(action)}: ${tile.title}`} onClick={() => toggle(g.id, id)} />
                  </div>
                );
              })}
            </div>
          </ObjectPageSection>
        );
      })}
    </ObjectPage>
  );
}
