import type { QueryClient } from "@tanstack/react-query";
import { orpc, type client } from "../../orpc.ts";

// Storing a masterdata is the server's `masterdata.save` alone (spec 2026-12-02-model-guide-design.md
// §5): the editor's Save, the chat's card and MCP store through it, and it stores a query with what
// SAP answered to its test read, never what was typed.

export type MasterdataSave = Parameters<typeof client.masterdata.save>[0];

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

/** Everything that shows a masterdata: its lists and the models (the builder's check reads them). */
export const masterdataChanged = (qc: QueryClient) => Promise.all([
  qc.invalidateQueries({ queryKey: orpc.masterdata.list.queryOptions().queryKey }),
  qc.invalidateQueries({ queryKey: orpc.masterdata.rows.key() }),
  qc.invalidateQueries({ queryKey: orpc.models.key() }),
]);
