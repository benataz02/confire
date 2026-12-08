import { useQuery, useQueryClient } from "@tanstack/react-query";
import { overlay, overlayForm, useConfigEdit, type EditBuffer, type InputPatch } from "@confire/ui/configurator/patch.ts";
import { client, orpc } from "../../orpc.ts";
import type { Sel } from "./runView.ts";

/** What configs.get answers. Every write answers it too, without the model (which an edit cannot change),
 *  so the cache is patched, never replaced. */
export type ConfigView = Awaited<ReturnType<typeof client.configs.get>>;
type EditAnswer = Awaited<ReturnType<typeof client.configs.preview>>;

/** One design picked, as the price grid's pairs: that candidate at every quantity priced. */
const asSels = (pick: number | null, batches: number[]): Sel[] => (pick === null ? [] : batches.map((batchQty) => ({ candidateIdx: pick, batchQty })));
const bufferOf = (e: EditBuffer) => ({ ...e.buffer, ...(e.pick !== undefined ? { pick: e.pick } : {}) });

/**
 * A configuration's page, its server half: the view, and its Edit / Save / Cancel (useConfigEdit, document-lines-edit
 * spec §6.6). Nothing is stored until Save: while editing, every change and the pick go through one queue as a
 * preview of the edit (`configs.preview`), drawn over the stored view, and the page shows what the user entered laid
 * over the last answer — `project` and `form` here — every derived figure the last answer's until the next lands.
 * Save stores the edit in one write (`configs.save`). A configuration is made from its quotation's lines
 * (configs.create), never here.
 */
export function useConfigProcess(id: string) {
  const qc = useQueryClient();
  const getKey = orpc.configs.get.queryKey({ input: { id } });
  const q = useQuery(orpc.configs.get.queryOptions({ input: { id } }));

  const refetch = () => void qc.invalidateQueries({ queryKey: getKey });
  const edit = useConfigEdit<EditAnswer>({
    preview: (e) => client.configs.preview({ id, ...bufferOf(e) }),
    save: (version, e) => client.configs.save({ id, version, ...bufferOf(e) }),
    saved: (v) => qc.setQueryData(getKey, (prev) => (prev ? { ...prev, ...v } : prev)),
  });
  const { queue } = edit;

  const view = q.data && edit.preview ? { ...q.data, ...edit.preview } : q.data;
  const selection = queue.picks ?? asSels(view?.selection.pick ?? null, view?.batches ?? []);
  return {
    q, view, queue, refetch, edit,
    /** Edit: from the configuration as stored now (its version, which Save checks). */
    startEdit: () => { if (q.data) edit.start(new Date(q.data.project.updatedAt).toISOString()); },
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
