import { useCallback, useMemo } from "react";
import {
  keepPreviousData, useInfiniteQuery, useQueryClient,
  type InfiniteData, type InfiniteQueryObserverResult, type QueryKey, type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { useEntityNav } from "../shell/EntityLink.tsx";
import type { Row } from "../types.ts";

// BaseListView (LIST-REPORT-OBJECT-PAGE.md §2): the paged rows a ListReport shows, plus the
// row-click and create navigation every list repeats. One hook instead of the infinite-query
// boilerplate each list page used to carry.

/** ponytail: the .xlsx export loads at most 5 000 rows; a server-side export if a tenant outgrows it. */
export const LOAD_ALL_CAP = 5_000;

type Page = { rows: Row[]; total?: number };

export type ListData = {
  rows: Row[];
  total: number;
  loading: boolean;
  /** no rows yet: the first page is on its way, or its query is not enabled yet */
  pending: boolean;
  error: Error | null;
  hasMore: boolean;
  onLoadMore: () => void;
  /** every page up to the cap — export needs the whole result, not what scrolled in */
  loadAll: () => Promise<Row[]>;
  onRowClick?: (row: Row) => void;
  onCreate?: () => void;
};

const flatten = (data: InfiniteData<Page> | undefined) => (data?.pages ?? []).flatMap((p) => p.rows);

/**
 * `options` is an oRPC `infiniteOptions(...)` (or any infinite-query options whose pages carry
 * `rows`). `nav`: where a row opens (`entityPath(route, keyOf(row))`) and, with `create`, where
 * ListReport's Create goes: `true` is `route#create` (the createModeMatch of Beas), a string a route
 * of its own (`/configurations/new`).
 */
export function useListView(options: object, nav?: { route: string; keyOf: (row: Row) => unknown; create?: true | string }): ListData {
  const open = useEntityNav();
  const page = useInfiniteQuery({
    retry: false,
    placeholderData: keepPreviousData,
    // An infinite refetch re-reads every page scrolled in, in sequence, through the agent.
    refetchOnWindowFocus: false,
    ...options,
  } as never) as UseInfiniteQueryResult<InfiniteData<Page>, Error>;
  const rows = useMemo(() => flatten(page.data), [page.data]);

  const qc = useQueryClient();
  const loadAll = useCallback(async () => {
    const had = page.data?.pages.length ?? 0;
    let res: InfiniteQueryObserverResult<InfiniteData<Page>, Error> = page;
    while (res.hasNextPage && flatten(res.data).length < LOAD_ALL_CAP) res = await res.fetchNextPage();
    const all = flatten(res.data).slice(0, LOAD_ALL_CAP);
    // The export's pages leave the list again: kept, up to 50 pages stayed in memory and in the grid,
    // and every later refetch re-read all of them through the agent.
    const key = (options as { queryKey?: QueryKey }).queryKey;
    if (key && had) qc.setQueryData<InfiniteData<Page>>(key, (d) => d && { pages: d.pages.slice(0, had), pageParams: d.pageParams.slice(0, had) });
    return all;
  }, [page, qc, options]);

  const create = nav?.create;
  return {
    rows,
    total: page.data?.pages[0]?.total ?? rows.length,
    // Busy only while a new query replaces the rows: AnalyticalTable dims loaded rows under its
    // overlay, so a background refetch (remount, invalidate) swaps them in silently instead. Pending,
    // not isLoading: a query still waiting for its view is no rows yet, not "No data".
    loading: page.isPending || page.isPlaceholderData,
    pending: page.isPending,
    error: page.error,
    hasMore: page.hasNextPage,
    // Passed straight through: the table records the row count it fired at whether or not we act,
    // so a swallowed call would disarm the trigger for good — re-entry is guarded here instead.
    // A grouped table fires on every scroll event at the bottom, hence the hasNextPage check too.
    onLoadMore: () => { if (page.hasNextPage && !page.isFetchingNextPage) void page.fetchNextPage(); },
    loadAll,
    ...(nav
      ? {
          onRowClick: (row: Row) => {
            const key = nav.keyOf(row);
            if (key !== undefined && key !== null && key !== "") open(nav.route, key);
          },
          ...(create ? { onCreate: () => (create === true ? open(nav.route, undefined, "create") : open(create)) } : {}),
        }
      : {}),
  };
}
