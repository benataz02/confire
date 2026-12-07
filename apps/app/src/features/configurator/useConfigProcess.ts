import { useQuery, useQueryClient } from "@tanstack/react-query";
import { overlay, overlayForm, usePatchQueue, type InputPatch, type QueueOp } from "@confire/ui/configurator/patch.ts";
import { client, orpc } from "../../orpc.ts";
import type { Sel } from "./runView.ts";

/** What configs.get answers. Every write answers it too, without the model (which an edit cannot change),
 *  so the cache is patched, never replaced. */
export type ConfigView = Awaited<ReturnType<typeof client.configs.get>>;
type EditAnswer = Awaited<ReturnType<typeof client.configs.calculate>>;

/** One design picked, as the price grid's pairs: that candidate at every quantity priced. */
const asSels = (pick: number | null, batches: number[]): Sel[] => (pick === null ? [] : batches.map((batchQty) => ({ candidateIdx: pick, batchQty })));

/**
 * A configuration's page, its server half: the view, and every `configs.*` write. Edits and the pick go
 * through one queue (usePatchQueue): one call in flight, commits merged meanwhile, the pick behind edits. While
 * a call is out the page shows what the user entered laid over the last answer — `project` and `form` here —
 * and every derived figure stays the last answer's until the next one lands. A configuration is made from its
 * quotation's lines (configs.create), never here.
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
      : client.configs.select({ configId: id, candidateIdx: op.select[0]?.candidateIdx ?? null })),
    { answer: patchView, refused: refetch },
  );

  const view = q.data;
  const selection = queue.picks ?? asSels(view?.selection.pick ?? null, view?.batches ?? []);
  return {
    q, view, queue, refetch,
    /** the project as the user sees it: their pending edit over the last answer */
    project: view ? overlay(view.project, queue.pending) : undefined,
    form: view ? overlayForm(view.form, queue.pending) : undefined,
    selection,
    commit: (p: InputPatch) => queue.commit(p),
    /** The price grid's picks as one design: the one just added, or none when it was cleared. */
    pick: (s: Sel[]) => {
      const cur = selection[0]?.candidateIdx ?? null;
      const next = (s.find((x) => x.candidateIdx !== cur) ?? s[0])?.candidateIdx ?? null;
      queue.pick(asSels(next, view?.batches ?? []));
    },
  };
}
