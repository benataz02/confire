import type { ListQuery } from "../types.ts";

// The staff home's per-user layout, one `ui_user_state` entry (views.getState/setState): the tiles
// pinned from a list (ListReport's Save as Tile), the built-in tiles hidden, and every tile's order.

export const HOME_KEY = "home";

/** A list's view as it was pinned: its URL filters open the list, its query counts it. A snapshot:
 *  editing the view later leaves the tile as it was. */
export type PinnedTile = {
  id: string;
  title: string;
  subtitle: string;
  /** tenant-relative path (`/b1/Orders`) */
  to: string;
  search: Record<string, string>;
  query: ListQuery;
};

export type HomeLayout = {
  pinned?: PinnedTile[];
  /** built-in tile ids */
  hidden?: string[];
  /** tile ids, every section's in one list; a tile not in it keeps its place after the listed ones */
  order?: string[];
};
