/** A lazy() loader that resolves to `fallback` when its chunk fails to load (gone after a deploy, the
 *  network down): lazy() would throw to the route's error boundary and replace the whole page, unsaved
 *  edits and all, for a part of it the user only opened. */
export const orFallback = <T,>(load: () => Promise<{ default: T }>, fallback: T) => () =>
  load().catch(() => ({ default: fallback }));
