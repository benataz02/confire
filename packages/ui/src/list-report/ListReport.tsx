import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DynamicPage, DynamicPageHeader, DynamicPageTitle, Toolbar, ToolbarButton } from "@ui5/webcomponents-react";
import { Bar } from "../object-page/ObjectPageSkeleton.tsx";
import { resolveColumns, resolveFilters, udfColumns, type Constraints } from "../views/metadata.ts";
import {
  buildPool, decodeFilters, encodeFilters, resolveListState, toQuery, useViews, viewLabel,
} from "../views/views.ts";
import { useUiSource } from "../source.tsx";
import { usePhone } from "../format/phone.ts";
import { HOME_KEY, type HomeLayout } from "../home/homeLayout.ts";
import { toast } from "../feedback/toast.ts";
import { connectionError, connectionErrorBox, errorBox } from "../feedback/confirm.ts";
import type { ListData } from "../views/useListView.ts";
import { FilterHeader, ViewTitle, type FilterTemplate } from "./FilterHeader.tsx";
import { Grid, type CellTemplate, type GridState, type Selection } from "./Grid.tsx";
import { useUiI18n } from "../i18n.ts";
import type { ListFeature, ListQuery, Row, ViewState } from "../types.ts";

// app-list-report (LIST-REPORT-OBJECT-PAGE.md §3): a declared list — columns, filters, system
// views — over whatever the page pages. The view state (one combined variant: layout + filters)
// lives here; the page only hears the query it implies (`onQuery`) and hands back the rows.

// Trims the title bar to a Toolbar's height; the default padding and 4rem min-height leave dead
// space above and below it. A Toolbar, not the view selector: a list with `headerActions` is that
// tall, and every list's title must be, or its filters and table sit lower than the next list's.
// The height is ui5-toolbar's own expression (cozy or compact, by the document's density).
// ponytail: private theme vars, revisit if they get renamed.
const titleStyle = {
  "--_ui5_dynamic_page_title_padding_top": "0.25rem",
  "--_ui5_dynamic_page_title_padding_bottom": "0.25rem",
  "--_ui5_dynamic_page_title_min_height":
    "var(--_ui5-compact-size, var(--sapElement_Compact_LineHeight)) var(--_ui5-cozy-size, var(--sapElement_LineHeight))",
  "--_ui5_dynamic_page_title_heading_padding_top": "0",
} as CSSProperties;
// The heading sits at the top of a box as tall as the toolbar: give it that height and centre it
// (align-items for the view selector, a flex row; align-content for a plain title, a block).
const headingStyle: CSSProperties = {
  minHeight: "var(--_ui5_dynamic_page_title_min_height)", alignItems: "center", alignContent: "center",
};

export function ListReport({
  feature, constraints, data, onQuery, keyOf, toolbarActions, headerActions, readOnly, createDisabled, localViews,
  showSearch = true, cellTemplates, filterTemplates, footer, error, viewSwitch, content,
}: {
  feature: ListFeature;
  /** B1 lists: metadata fills the columns and adds the UDFs as hidden columns */
  constraints?: Constraints;
  data: ListData;
  /** the query the active view implies, re-sent whenever it changes */
  onQuery: (q: ListQuery) => void;
  keyOf?: (row: Row) => string;
  toolbarActions?: (selection: Selection) => ReactNode;
  /** title bar ToolbarButtons, before Save as Tile — a Toolbar, so they overflow */
  headerActions?: ReactNode;
  /** hides Create */
  readOnly?: boolean;
  /** Create stays but is off, and this says why (its tooltip) */
  createDisabled?: string;
  /** system views only, no server calls */
  localViews?: boolean;
  showSearch?: boolean;
  cellTemplates?: Record<string, CellTemplate>;
  filterTemplates?: Record<string, FilterTemplate>;
  /** listReportFooter: a pane under the grid */
  footer?: ReactNode;
  /** an action's failure, shown with the list's own */
  error?: Error | null;
  /** the grid bar's last item, right of the settings gear: the page's List | Board switch */
  viewSwitch?: ReactNode;
  /** drawn in the grid's place under the same filter bar (the board, `?view=board`); the page
   *  draws it off the query `onQuery` hands it */
  content?: ReactNode;
}) {
  const navigate = useNavigate();
  const i18n = useUiI18n();
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });

  const columns = useMemo(() => {
    const declared = resolveColumns(feature.columns, constraints);
    return [...declared, ...udfColumns(constraints, declared.map((c) => c.key))];
  }, [feature.columns, constraints]);
  const pool = useMemo(
    () => buildPool(resolveFilters(feature.filterFields ?? [], constraints), columns),
    [feature.filterFields, constraints, columns],
  );

  const resolve = useCallback((s: Partial<ViewState> | null) => resolveListState(s, columns, pool), [columns, pool]);
  // On first load the URL wins over the view's own filter values — a shared link or a Back from a
  // record restores what was on screen — and the view then shows as changed.
  const searchAtMount = useRef(search);
  const initial = useCallback((s: ViewState) => {
    const fromUrl = decodeFilters(searchAtMount.current, pool);
    return fromUrl ? { ...s, ...fromUrl } : s;
  }, [pool]);
  const views = useViews<ViewState>({ tableId: feature.tableId, systemViews: feature.systemViews, resolve, initial, local: localViews });
  const state = views.state;

  // The page refetches only when the query changes — not on a resize, a rename or a reorder.
  // A visible column's unit is read too, column or not.
  const queryJson = useMemo(() => {
    if (!state) return null;
    const q = toQuery(state, pool);
    const units = columns.flatMap((c) => (c.unitField && state.columns.includes(c.key) ? [c.unitField] : []));
    return JSON.stringify({ ...q, select: [...new Set([...q.select, ...units])].sort() });
  }, [state, pool, columns]);
  useEffect(() => {
    if (queryJson) onQuery(JSON.parse(queryJson) as ListQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryJson]);

  // Go, Clear, a view switch and Restore all land here: the URL follows the applied filters. `view`
  // is not a filter but the page's List | Board switch, so it stays.
  const urlJson = state ? JSON.stringify(encodeFilters(state, pool)) : null;
  useEffect(() => {
    if (!urlJson) return;
    void navigate({
      to: ".", replace: true,
      search: ((prev: Record<string, unknown>) => ({ ...(prev.view ? { view: prev.view } : {}), ...JSON.parse(urlJson) })) as never,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlJson]);

  const setGrid = useCallback((patch: Partial<GridState>) => views.setState((s) => ({ ...s, ...patch })), [views.setState]);
  const applyFilters = useCallback(
    (next: Pick<ViewState, "adaptFilterKeys" | "filterValues" | "searchTerm">) => views.setState((s) => ({ ...s, ...next })),
    [views.setState],
  );

  const restore = views.dirty && views.active?.visibility === "system" ? views.restore : undefined;

  // Save as Tile: the view's name, its applied filters (the URL's, so the tile opens the list on
  // them) and its query (the home counts with it), appended to the home's pinned tiles.
  const source = useUiSource();
  const qc = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const homeOpts = source.orpc.views.getState.queryOptions({ input: { key: HOME_KEY } });
  const pin = useMutation({
    mutationFn: async () => {
      if (!state || !views.active) return;
      const home = ((await qc.fetchQuery({ ...homeOpts, staleTime: 0 })) ?? {}) as HomeLayout;
      const search = Object.fromEntries(Object.entries(encodeFilters(state, pool)).map(([k, v]) => [k, String(v)]));
      const next: HomeLayout = {
        ...home,
        pinned: [...(home.pinned ?? []), {
          id: crypto.randomUUID(), title: viewLabel(views.active, (k) => i18n.getText(k)), subtitle: feature.title,
          // the path under the tenant: `/<slug>/Orders` → `/Orders`
          to: pathname.replace(/^\/[^/]+/, ""), search, query: toQuery(state, pool),
        }],
      };
      await source.orpc.views.setState.call({ key: HOME_KEY, value: next });
      qc.setQueryData(homeOpts.queryKey, next as never);
    },
    onSuccess: () => toast(i18n.getText("UI_TILE_SAVED")),
  });

  const err = data.error ?? views.error ?? pin.error ?? error;
  // A message box, not a strip (CLAUDE.md: never a red strip). A connection failure is the one box the
  // QueryCache already opens for a query (connectionErrorBox shows one at a time); anything else is the list's.
  useEffect(() => {
    if (!err) return;
    void (connectionError(err, (k) => i18n.getText(k)) ? connectionErrorBox(err) : errorBox({ title: feature.title, message: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [err]);

  // On a phone the filter bar, expanded, fills the first screen and leaves the rows below the fold: it
  // starts snapped (the title's arrow expands it) and then stays as the user leaves it.
  const phone = usePhone();
  const [snapped, setSnapped] = useState(phone);

  // One placeholder until the view and its first rows are in, then the whole page at once — not a
  // title, then a filter bar, then an empty table, then rows. A board (`content`) loads its own. The
  // placeholder lives in this very DynamicPage: a fresh one has not drawn when the table mounts, and
  // the table would count its rows off a zero height and fill in a beat later.
  const loading = !state || (data.pending && !content);

  return (
    <DynamicPage
      hidePinButton
      headerSnapped={snapped}
      onTitleToggle={(e) => setSnapped(e.target.headerSnapped)}
      titleArea={
        <DynamicPageTitle
          heading={loading ? <SkeletonHeading /> : <ViewTitle title={feature.title} views={views} style={headingStyle} />}
          snappedHeading={loading ? <SkeletonHeading /> : <ViewTitle title={feature.title} views={views} style={headingStyle} />}
          style={titleStyle}
          actionsBar={headerActions || source.homeTiles ? (
            <Toolbar design="Transparent">
              {headerActions}
              {source.homeTiles ? (
                <ToolbarButton design="Transparent" icon="add-favorite"
                  tooltip={i18n.getText("UI_SAVE_AS_TILE")} accessibleName={i18n.getText("UI_SAVE_AS_TILE")}
                  disabled={!state || pin.isPending} onClick={() => pin.mutate()} />
              ) : null}
            </Toolbar>
          ) : undefined}
        />
      }
      headerArea={
        <DynamicPageHeader>
          {loading || !state ? <SkeletonFilters /> : (
            <FilterHeader pool={pool} state={state} onApply={applyFilters} onRestore={restore}
              showSearch={showSearch} filterTemplates={filterTemplates} />
          )}
        </DynamicPageHeader>
      }
    >
      {/* Flex column so the table gets exactly the leftover height and the page never scrolls.
          DynamicPage's content padding is `1rem 1rem 0`, so the bottom gap is ours to add: the top's. */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", height: "100%", paddingBottom: "1rem", boxSizing: "border-box" }}>
        {/* The leftover height. The Card (global.css) is the table itself, else the frame (the placeholder, the board). */}
        <div className={loading || content ? "confire-list-frame confire-list-card" : "confire-list-frame"}>
          {loading || !state ? <SkeletonTable /> : content ? content : (
            <Grid
              title={feature.title}
              className="confire-list-card"
              columns={columns}
              state={state}
              onStateChange={setGrid}
              epoch={views.epoch}
              rows={data.rows}
              total={data.total}
              loading={data.loading}
              hasMore={data.hasMore}
              onLoadMore={data.onLoadMore}
              loadAll={data.loadAll}
              keyOf={keyOf}
              selectionMode={toolbarActions ? "Multiple" : "None"}
              onRowClick={data.onRowClick}
              cellTemplates={cellTemplates}
              exportName={feature.title}
              endActions={viewSwitch}
              toolbarActions={(sel) => (
                <>
                  {data.onCreate && !readOnly ? (
                    <ToolbarButton design="Transparent" icon="add" onClick={data.onCreate} disabled={!!createDisabled} tooltip={createDisabled} text={i18n.getText("UI_CREATE")} />
                  ) : null}
                  {toolbarActions?.(sel)}
                </>
              )}
            />
          )}
        </div>
        {footer}
      </div>
    </DynamicPage>
  );
}

// The placeholder's parts, the real page's geometry: the view selector's line, the filter bar's row
// of 16.5rem fields and its Go / Clear / Adapt Filters row, the table card's toolbar and rows (enough for
// any height: the card clips them). Bars are ObjectPageSkeleton's (global.css confire-op-skel-*, confire-lr-skel-*).
const SkeletonHeading = ({ slot }: { slot?: string }) => (
  <div slot={slot} style={{ ...headingStyle, display: "flex" }}><Bar w="7rem" h="1.25rem" /></div>
);

const SkeletonFilters = () => (
  <div className="confire-lr-skel-filters" aria-hidden="true">
    {[0, 1, 2, 3].map((i) => (
      <div key={i} className="confire-lr-skel-field">
        {i ? <span className="confire-lr-skel-label"><Bar w={`${4 + i}rem`} /></span> : null}
        <span className="confire-op-skel-bar confire-lr-skel-control" style={{ width: "100%" }} />
      </div>
    ))}
    <div className="confire-lr-skel-buttons">
      {["2.5rem", "3rem", "6rem"].map((w) => <span key={w} className="confire-op-skel-bar confire-lr-skel-control" style={{ width: w }} />)}
    </div>
  </div>
);

function SkeletonTable() {
  const i18n = useUiI18n();
  return (
    <div role="progressbar" aria-valuetext={i18n.getText("UI_BUSY")} title={i18n.getText("UI_PLEASE_WAIT")}>
      <div aria-hidden="true">
        <div className="confire-lr-skel-row confire-lr-skel-toolbar"><Bar w="10rem" h="1.125rem" /></div>
        {Array.from({ length: 20 }, (_, r) => (
          <div key={r} className="confire-lr-skel-row">
            {[5, 8, 5, 6, 7].map((w, c) => <Bar key={c} w={`${r ? w : w - 1}rem`} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A list page before its ListReport can mount (its metadata on the way): the placeholder ListReport
 *  itself draws while its view and first rows load, so the hand-over shows nothing new. */
export const ListReportSkeleton = () => (
  <DynamicPage
    hidePinButton
    titleArea={<DynamicPageTitle heading={<SkeletonHeading />} snappedHeading={<SkeletonHeading />} style={titleStyle} />}
    headerArea={<DynamicPageHeader><SkeletonFilters /></DynamicPageHeader>}
  >
    <div style={{ display: "flex", flexDirection: "column", height: "100%", paddingBottom: "1rem", boxSizing: "border-box" }}>
      <div className="confire-list-frame confire-list-card"><SkeletonTable /></div>
    </div>
  </DynamicPage>
);
