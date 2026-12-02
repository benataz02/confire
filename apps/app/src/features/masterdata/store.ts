import type { QueryClient } from "@tanstack/react-query";
import { orpc, type client } from "../../orpc.ts";

// Storing a masterdata (spec 2026-11-13-model-assistant-design.md §5): the editor's Save and the
// chat's masterdata card are one pipeline, so a table proposed in the chat is stored exactly as one
// typed in the editor. A query is stored with what B1 answered, never what was typed: a saved
// $select answered by B1 once, and a query B1 refuses fails right here.

export type MasterdataSave = Parameters<typeof client.masterdata.save>[0];
export type MasterdataApi = {
  queryPage(i: { target: "b1" | "beas"; query: Extract<MasterdataSave, { kind: "query" }>["query"]["query"]; columns: string[]; top: number }): Promise<{ columns: string[] }>;
  save(i: MasterdataSave): Promise<{ id: string }>;
};

// A preview is a shape check, not a data browse — five rows read as $top=5, server-side.
export const PREVIEW_TOP = 5;

/** Labels and hidden flags for keys the Select clause still names; empty bags omitted so the row
 *  stays sparse. */
export function prunedColUi(columns: string[], labels: Record<string, string> | undefined, hidden: string[] | undefined) {
  const keys = new Set(columns);
  const l = Object.fromEntries(Object.entries(labels ?? {}).filter(([k, v]) => keys.has(k) && v.trim() !== ""));
  const h = (hidden ?? []).filter((k) => keys.has(k));
  return { "query.labels": Object.keys(l).length ? l : undefined, "query.hidden": h.length ? h : undefined };
}

/** Test-reads a query, then saves; answers the row's id and what was stored. The caller refills a
 *  query's cache (`masterdata.sync`) — the editor through its own mutation, for its toast. */
export async function storeMasterdata(api: MasterdataApi, input: MasterdataSave): Promise<{ id: string; stored: MasterdataSave }> {
  let stored = input;
  if (input.kind === "query") {
    const q = input.query;
    const r = await api.queryPage({ target: q.target, query: q.query, columns: q.columns, top: PREVIEW_TOP });
    const ui = prunedColUi(r.columns, q.labels, q.hidden);
    stored = { ...input, query: { ...q, columns: r.columns, labels: ui["query.labels"], hidden: ui["query.hidden"] } };
  }
  const { id } = await api.save(stored);
  return { id, stored };
}

/** Everything that shows a masterdata: its lists and the models (the builder's check reads them). */
export const masterdataChanged = (qc: QueryClient) => Promise.all([
  qc.invalidateQueries({ queryKey: orpc.masterdata.list.queryOptions().queryKey }),
  qc.invalidateQueries({ queryKey: orpc.masterdata.rows.key() }),
  qc.invalidateQueries({ queryKey: orpc.models.key() }),
]);
