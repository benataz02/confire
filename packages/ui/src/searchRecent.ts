import type { SearchHit } from "./ShellSearch.tsx";

/** A hit once picked, with the scope it was found under (its group's key). */
export type Recent = SearchHit & { scope: string };

// ponytail: localStorage per workspace, like the model builder's collapsed rows — a ui_user_state
// key only if the history has to follow the user to another browser. The two SPAs are two origins,
// so one key name never mixes the staff and portal lists.
export const recentKey = (slug: string) => `search.recent.${slug}`;

/** The stored list, without what the search no longer has: a hit under a scope that is gone (Chats,
 *  whose pages are gone, Joule spec §5.1; SAP records, no longer searched; an admin's scope once the
 *  user is not one) is dropped. */
export function parseRecent(raw: string | null, scopes: ReadonlySet<string>): Recent[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((r): r is Recent => typeof r?.to === "string" && typeof r?.text === "string" && scopes.has(r.scope))
      : [];
  } catch {
    return [];
  }
}
