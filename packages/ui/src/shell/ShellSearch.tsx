import { useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, useQueries, type UseQueryOptions } from "@tanstack/react-query";
import {
  SearchItem, SearchItemGroup, SearchItemShowMore, SearchMessageArea, SearchScope, ShellBarSearch,
} from "@ui5/webcomponents-react";
import { useEntityNav } from "./EntityLink.tsx";
import { currentSlug } from "../host.ts";
import { useUiI18n } from "../i18n.ts";
import { parseRecent, recentKey, type Recent } from "./searchRecent.ts";
import type { ListQuery } from "../types.ts";

/** One thing the search opens: `to` is a path inside the tenant, as the side nav's `data-to`. */
export type SearchHit = { text: string; description?: string; icon: string; to: string };
/** What a source's list procedure is asked: the list's own search, one page. */
export type SearchPage = { query: ListQuery; top: number };
/** One list searched, its own scope (`key`) and group. `options` are the app's query options for
 *  its list procedure over the page, with `select` turning the answer into hits (the `any`s: each
 *  procedure answers its own shape, and `select` is what makes them one). */
export type SearchSource = { key: string; header: string; options: UseQueryOptions<any, any, SearchHit[], any> };
type Group = { key: string; header: string; hits: SearchHit[] };

const ALL = "all";
// Unscoped, one group cannot bury the others; scoped, there is one list, so let it breathe.
const CAP = { all: 5, scoped: 20 };
// The empty field's list: this many first, as many more per Show more, never more than KEEP.
const RECENT = { step: 5, keep: 20 };

// The shellbar's search, for both apps: the pages (the side nav), then each source — its list's own
// procedure with `query.search`, so the server's permission (staff role, portal seat) is the list's.
// The data source is injected like UiSource: the app hands `sources` its oRPC query options per page,
// and leaves out what the user may not search. SAP is not searched: a record is found on its list.
// ponytail: one call per source per settled term; a server `search` procedure once that fan-out costs.
export function ShellSearch({ pages, sources: sourcesFor }: {
  pages: SearchHit[];
  sources: (page: SearchPage) => SearchSource[];
}) {
  const ui = useUiI18n();
  const t = (key: string) => ui.getText(key);
  const go = useEntityNav();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const id = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState(ALL);
  const cap = scope === ALL ? CAP.all : CAP.scoped;
  const sources = sourcesFor({ query: { select: [], filter: [], orderby: [], search: term }, top: cap });

  const slug = currentSlug() ?? "";
  const [recent, setRecent] = useState(() =>
    parseRecent(localStorage.getItem(recentKey(slug)), new Set(["pages", ...sources.map((s) => s.key)])));
  const remember = (hit: Recent) => {
    const next = [hit, ...recent.filter((r) => r.to !== hit.to)].slice(0, RECENT.keep);
    localStorage.setItem(recentKey(slug), JSON.stringify(next));
    setRecent(next);
  };
  // How many of the empty field's list are drawn; each opening starts again at one step.
  const [shown, setShown] = useState(RECENT.step);
  useEffect(() => { if (!open) setShown(RECENT.step); }, [open]);

  const inScope = (s: string) => scope === ALL || scope === s;
  // keepPreviousData: the last term's hits stay up while the next one loads, instead of a blink.
  const answers = useQueries({
    queries: sources.map((s) => ({ ...s.options, enabled: !!term && inScope(s.key), placeholderData: keepPreviousData, retry: false })),
  });

  const needle = q.trim().toLowerCase();
  // A disabled source still holds its placeholder, so the scope gates what is drawn as well as what is read.
  const results: Group[] = [
    {
      key: "pages", header: t("UI_SEARCH_PAGES"),
      hits: needle && inScope("pages")
        ? pages.filter((p) => `${p.text} ${p.description ?? ""}`.toLowerCase().includes(needle)).slice(0, cap) : [],
    },
    ...sources.map((s, i) => ({
      key: s.key, header: s.header,
      hits: term && inScope(s.key) ? (answers[i]?.data ?? []).slice(0, cap) : [],
    })),
  ].filter((g) => g.hits.length);
  // The empty field: what was picked here last under this scope.
  const latest = recent.filter((r) => inScope(r.scope));
  const groups: Group[] = needle ? results
    : latest.length ? [{ key: "recent", header: t("UI_SEARCH_RECENT"), hits: latest }] : [];
  // A picked hit keeps the scope it was found under; a recent one already carries its own.
  const pick = (to: string): Recent | undefined =>
    groups.flatMap((g) => g.hits.map((h) => ({ scope: g.key, ...h }))).find((h) => h.to === to);

  // Show more takes focus to the first item it revealed, as Fiori asks — and the row itself goes
  // once everything is shown, which would otherwise drop focus out of the popover.
  const revealed = useRef<number | null>(null);
  const focusRevealed = useCallback((el: HTMLElement | null) => {
    if (el) { revealed.current = null; void el.focus(); }
  }, []);

  const busy = q.trim() !== term || answers.some((r) => r.isFetching);

  return (
    <ShellBarSearch
      slot="searchField"
      className="confire-shellbar-search"
      value={q}
      showClearIcon
      noTypeahead
      // Opens on focus, with the empty field's list; a click into the field reopens it after Escape.
      autoOpen
      open={open && (!!needle || groups.length > 0)}
      onClick={(e) => { if (e.nativeEvent.composedPath()[0] instanceof HTMLInputElement) setOpen(true); }}
      fieldLoading={busy}
      scopeValue={scope}
      scopes={
        <>
          <SearchScope value={ALL} text={t("UI_SEARCH_ALL")} />
          <SearchScope value="pages" text={t("UI_SEARCH_PAGES")} />
          {sources.map((s) => <SearchScope key={s.key} value={s.key} text={s.header} />)}
        </>
      }
      messageArea={!busy && term && !groups.length ? <SearchMessageArea text={t("UI_SEARCH_NONE")} /> : undefined}
      onScopeChange={(e) => setScope((e.detail.scope as HTMLElement & { value?: string } | undefined)?.value ?? ALL)}
      onInput={(e) => { setQ(e.target.value ?? ""); setOpen(true); }}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      // Enter and an item's click are both `search`, the item (picked or arrowed to) in its detail.
      // Empty Enter with no item goes on to UI5, which collapses the field, as a shellbar search does.
      onSearch={(e) => {
        const to = (e.detail as { item?: HTMLElement } | undefined)?.item?.dataset.to ?? (needle ? groups[0]?.hits[0]?.to : undefined);
        if (!to) return;
        e.preventDefault();
        const hit = pick(to);
        if (hit) remember(hit);
        setQ("");
        setTerm("");
        setOpen(false);
        go(to);
      }}
    >
      {groups.map((g) => {
        const more = g.key === "recent" ? g.hits.length - shown : 0;
        return (
          <SearchItemGroup key={g.key} headerText={g.header}>
            {(more > 0 ? g.hits.slice(0, shown) : g.hits).map((h, i) => (
              <SearchItem key={h.to} data-to={h.to} text={h.text} description={h.description} icon={h.icon}
                ref={g.key === "recent" && i === revealed.current ? focusRevealed : undefined} />
            ))}
            {more > 0 ? (
              <SearchItemShowMore itemsToShowCount={Math.min(RECENT.step, more)}
                onClick={() => { revealed.current = shown; setShown(shown + RECENT.step); }} />
            ) : null}
          </SearchItemGroup>
        );
      })}
    </ShellBarSearch>
  );
}
