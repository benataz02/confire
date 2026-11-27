// Where the panel is (assistant spec §4.3): the deepest route match, sent with every message so the
// server picks the page's tools and prompt. Only a configuration's own pages carry it; a report's `$id` is
// a report, whose chat the panel finds through it (`threadInput`).

export type RouteContext = { routeId: string; params: Record<string, string>; configId: string | null };

/** The routes whose `$id` is a configuration. */
const CONFIGURATION = new Set(["/$slug/configurations/$id", "/$slug/configurations/$id_/configuration"]);
/** The quote page: a configuration's when it quotes one (`?ids=<id>`); several are no one's chat. */
const QUOTE = "/$slug/configurations/quote";

export function routeContext(matches: { routeId: string; params: Record<string, string>; search?: Record<string, unknown> }[]): RouteContext {
  const deepest = matches.at(-1);
  if (!deepest) return { routeId: "/", params: {}, configId: null };
  const ids = deepest.routeId === QUOTE && Array.isArray(deepest.search?.ids) ? deepest.search.ids : [];
  return {
    routeId: deepest.routeId,
    params: deepest.params,
    configId: CONFIGURATION.has(deepest.routeId) ? deepest.params.id ?? null : ids.length === 1 ? String(ids[0]) : null,
  };
}

/** A report's page: the panel shows its report's chat. */
export const REPORT_ROUTE = "/$slug/reports/$id";

/** `assistant.thread`'s input: a chat by id, a configuration's chat, or the latest general one. */
export type ThreadInput = { id: string } | { configId: string } | Record<string, never>;

/** Which chat the panel shows (Joule spec §5.4): one picked in the drawer, else the page's own (a
 *  configuration's, a report's), else the latest general chat. `reportThread` is undefined while the
 *  report loads and null when it cannot be read; null as the answer means wait. */
export function threadInput(s: { picked: string | null; configId: string | null; reportId: string | null; reportThread: string | null | undefined }): ThreadInput | null {
  if (s.picked) return { id: s.picked };
  if (s.configId) return { configId: s.configId };
  if (s.reportId && s.reportThread !== null) return s.reportThread === undefined ? null : { id: s.reportThread };
  return {};
}
