import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Button, DynamicPage, DynamicPageHeader, DynamicPageTitle, MessageStrip } from "@ui5/webcomponents-react";
import { resolveColumns, resolveFilters, udfColumns, type Constraints } from "../metadata.ts";
import {
  buildPool, decodeFilters, encodeFilters, resolveListState, toQuery, useViews,
} from "../views.ts";
import type { ListData } from "../useListView.ts";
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
  /** title bar buttons — a Toolbar, so they overflow */
  headerActions?: ReactElement;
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
  const err = data.error ?? views.error ?? error;

  return (
    <DynamicPage
      hidePinButton
      titleArea={
        <DynamicPageTitle
          heading={<ViewTitle title={feature.title} views={views} />}
          snappedHeading={<ViewTitle title={feature.title} views={views} />}
          style={titleStyle}
          actionsBar={headerActions}
        />
      }
      headerArea={state ? (
        <DynamicPageHeader>
          <FilterHeader pool={pool} state={state} onApply={applyFilters} onRestore={restore}
            showSearch={showSearch} filterTemplates={filterTemplates} />
        </DynamicPageHeader>
      ) : undefined}
    >
      {/* Flex column so the table gets exactly the leftover height and the page never scrolls.
          DynamicPage's content padding is `1rem 1rem 0`, so the bottom gap is ours to add: the top's. */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", height: "100%", paddingBottom: "1rem", boxSizing: "border-box" }}>
        {err ? <MessageStrip design="Negative" hideCloseButton>{err.message}</MessageStrip> : null}
        {/* The leftover height. The Card (global.css) is the table itself, else the frame (the board). */}
        <div className={state && content ? "confire-list-frame confire-list-card" : "confire-list-frame"}>
          {state && content ? content : state ? (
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
                    <Button design="Transparent" icon="add" onClick={data.onCreate} disabled={!!createDisabled} tooltip={createDisabled}>
                      {i18n.getText("UI_CREATE")}
                    </Button>
                  ) : null}
                  {toolbarActions?.(sel)}
                </>
              )}
            />
          ) : null}
        </div>
        {footer}
      </div>
    </DynamicPage>
  );
}
