import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { overlay, overlayForm, usePatchQueue, type InputPatch, type QueueOp } from "@confire/ui/configurator/patch.ts";
import { client, orpc } from "../../orpc.ts";
import type { Sel } from "./runView.ts";

/** What configs.get answers. Every write answers it too, without the model (which an edit cannot change),
 *  so the cache is patched, never replaced. */
export type ConfigView = Awaited<ReturnType<typeof client.configs.get>>;
type EditAnswer = Awaited<ReturnType<typeof client.configs.calculate>>;

/**
 * A configured block's page, its server half: the view, and every `configs.*` write. Edits and picks go
 * through one queue (usePatchQueue): one call in flight, commits merged meanwhile, picks behind edits. While
 * a call is out the page shows what the user entered laid over the last answer — `project` and `form` here —
 * and every derived figure stays the last answer's until the next one lands. A block is made, duplicated and
 * removed on its quotation (quotations.addBlock / duplicateBlock / removeBlock), never here.
 */
export function useConfigProcess(id: string) {
  const qc = useQueryClient();
  const getKey = orpc.configs.get.queryKey({ input: { id } });
  const q = useQuery(orpc.configs.get.queryOptions({ input: { id } }));

  const patchView = (v: EditAnswer) => qc.setQueryData(getKey, (prev) => (prev ? { ...prev, ...v } : prev));
  const refetch = () => void qc.invalidateQueries({ queryKey: getKey });
  const queue = usePatchQueue<EditAnswer>(
    (op: QueueOp) => ("patch" in op
      ? client.configs.calculate({ id, ...op.patch })
      : client.configs.select({ configId: id, selection: op.select })),
    // The quotation's lines are built from the block: its page reads them again when next drawn (marked stale
    // only: a posted quotation's read is SAP's, once per edit would be too many).
    { answer: (v) => { patchView(v); void qc.invalidateQueries({ queryKey: orpc.quotations.get.key(), refetchType: "none" }); }, refused: refetch },
  );

  // A model switch answers the whole view, model included: it replaces the cache.
  const update = useMutation(orpc.configs.update.mutationOptions({ onSuccess: (v) => qc.setQueryData(getKey, v) }));

  const view = q.data;
  return {
    q, view, queue, update, refetch,
    /** the project as the user sees it: their pending edit over the last answer */
    project: view ? overlay(view.project, queue.pending) : undefined,
    form: view ? overlayForm(view.form, queue.pending) : undefined,
    selection: queue.picks ?? view?.selection.picks ?? [],
    commit: (p: InputPatch) => queue.commit(p),
    pick: (s: Sel[]) => queue.pick(s),
  };
}
