import { matchMutation, type Mutation, type QueryClient } from "@tanstack/react-query";
import type { orpc as Orpc } from "./orpc.ts";

/** An SAP write made from this app refreshes, at once, what it can change: the staleTimes (main.tsx's B1 rows
 *  30 s, a quotation's documents 60 s) are for changes made in SAP itself. A copy moves the requests it came from
 *  (the server walks them), so their pages and lists read again too. Called from the
 *  QueryClient's MutationCache on every successful mutation. */
export function afterSapWrite(qc: QueryClient, orpc: typeof Orpc, m: Mutation<unknown, unknown, unknown, unknown>): void {
  const writes = [orpc.entities.create, orpc.entities.update, orpc.entities.copy, orpc.entities.close, orpc.quotations.post, orpc.b1.post, orpc.b1.postMany];
  if (!writes.some((p) => matchMutation({ mutationKey: p.mutationKey() }, m))) return;
  // neighbor: a new record moves the walk's ends, and those keys never go stale on their own.
  for (const queryKey of [orpc.entities.rows.key(), orpc.entities.neighbor.key(), orpc.quotations.documents.key(), orpc.requests.key()])
    void qc.invalidateQueries({ queryKey });
}
