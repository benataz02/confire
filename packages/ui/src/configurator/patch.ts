import { useReducer, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import type { Entries, FormState, TableRows } from "@confire/config-engine";
import { confirm } from "../feedback/confirm.ts";
import { useUiI18n } from "../i18n.ts";

// What a configuration page sends: the fields that changed, nothing else — the same shape the
// staff `configs.calculate` and the portal's `blocks.calculate` take. Both pages queue it here.

export type InputPatch = {
  name?: string;
  set?: Entries;
  unset?: string[];
  batches?: number[];
  tables?: TableRows;
  /** staff only: the configuration's margin in percent; null = the model's */
  margin?: number | null;
};
type Sel = { candidateIdx: number; batchQty: number };

/** `b` after `a`, as one patch: a later value wins, a cleared key stops being set and a set key
 *  stops being cleared, tables replace per table. Within one patch a key both set and cleared ends
 *  up cleared, as the server merges it. */
export function mergePatch(a: InputPatch, b: InputPatch): InputPatch {
  const out: InputPatch = { ...a };
  if (b.name !== undefined) out.name = b.name;
  if (b.batches !== undefined) out.batches = b.batches;
  if (b.margin !== undefined) out.margin = b.margin;
  if (b.tables) out.tables = { ...a.tables, ...b.tables };
  if (b.set || b.unset) {
    const set: Entries = { ...a.set };
    const unset = new Set(a.unset);
    for (const [k, v] of Object.entries(b.set ?? {})) { set[k] = v; unset.delete(k); }
    for (const k of b.unset ?? []) { delete set[k]; unset.add(k); }
    if (Object.keys(set).length) out.set = set; else delete out.set;
    if (unset.size) out.unset = [...unset]; else delete out.unset;
  }
  return out;
}

/** The fields a page shows while a patch is on its way: what the user entered, laid over the last
 *  answer. An echo of input — every derived value keeps the last answer until the next one lands. */
export function overlay<P extends { name: string; entries: Entries; batches: number[]; tables: TableRows }>(
  project: P, p: InputPatch | null,
): P {
  if (!p) return project;
  const entries = { ...project.entries, ...p.set };
  for (const k of p.unset ?? []) delete entries[k];
  return {
    ...project,
    entries,
    name: p.name ?? project.name,
    batches: p.batches ?? project.batches,
    tables: p.tables ? { ...project.tables, ...p.tables } : project.tables,
  };
}

/** The form with the typed values over it, the same echo for the fields: a set value shows as typed
 *  (no longer a default), a cleared one as empty. Options, visibility and badges stay the answer's. */
export function overlayForm(form: FormState, p: InputPatch | null): FormState {
  if (!p?.set && !p?.unset) return form;
  const fields = { ...form.fields };
  for (const [k, v] of Object.entries(p.set ?? {})) {
    const { defaulted: _d, ...f } = fields[k] ?? { visible: true, required: false };
    fields[k] = { ...f, value: v };
  }
  for (const k of p.unset ?? []) {
    const { defaulted: _d, value: _v, ...f } = fields[k] ?? { visible: true, required: false };
    fields[k] = f;
  }
  return { ...form, fields };
}

export type QueueOp = { patch: InputPatch } | { select: Sel[] };

/** Codes that mean the server could not answer, not that it refused: worth a retry. */
const FAILURES = new Set(["INTERNAL_SERVER_ERROR", "BAD_GATEWAY", "SERVICE_UNAVAILABLE", "GATEWAY_TIMEOUT"]);
/** A 4xx from the server: an ORPCError carries its code; a network failure throws without one. */
const isRefusal = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]+$/.test(code) && !FAILURES.has(code);
};

/**
 * One call in flight per page. Commits made meanwhile merge into one pending patch, sent when the
 * call returns; a pick (staff) waits behind nothing but the call in flight — the page stops taking
 * picks while an edit is pending, so a pick never lands on a candidate list an edit is about to
 * replace. A commit is sent at once: commit events (change, blur, Enter, a pick) already group the
 * typing, so there is no timer.
 *
 * A refusal (4xx) drops what is pending and calls `refused`, for the page to refetch what the server
 * holds; a failure to reach the server keeps it, merged in front of anything newer, for `retry`.
 */
export function usePatchQueue<A>(send: (op: QueueOp) => Promise<A>, on: { answer: (a: A) => void; refused: () => void }) {
  const st = useRef<{ flight: QueueOp | null; patch: InputPatch | null; select: Sel[] | null }>({ flight: null, patch: null, select: null });
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [error, setError] = useState<{ refused: boolean; error: Error } | null>(null);
  const latest = useRef({ send, on });
  latest.current = { send, on };
  // `settle`'s callers: woken with whether everything entered reached the server.
  const waiters = useRef<((stored: boolean) => void)[]>([]);
  const wake = (stored: boolean) => { for (const w of waiters.current.splice(0)) w(stored); };

  const pump = () => {
    const s = st.current;
    if (s.flight) return;
    const op: QueueOp | null = s.select ? { select: s.select } : s.patch ? { patch: s.patch } : null;
    if (!op) return;
    if ("select" in op) s.select = null; else s.patch = null;
    s.flight = op;
    render();
    latest.current.send(op).then(
      (a) => {
        s.flight = null;
        latest.current.on.answer(a);
        render();
        pump();
        if (!s.flight) wake(true);
      },
      (e: unknown) => {
        s.flight = null;
        const err = e instanceof Error ? e : new Error(String(e));
        if (isRefusal(e)) {
          s.patch = null;
          s.select = null;
          setError({ refused: true, error: err });
          latest.current.on.refused();
        } else {
          if ("patch" in op) s.patch = s.patch ? mergePatch(op.patch, s.patch) : op.patch;
          else s.select ??= op.select;
          setError({ refused: false, error: err });
        }
        render();
        wake(false);
      },
    );
  };

  const s = st.current;
  const flightPatch = s.flight && "patch" in s.flight ? s.flight.patch : null;
  const pending = flightPatch && s.patch ? mergePatch(flightPatch, s.patch) : flightPatch ?? s.patch;
  return {
    commit: (p: InputPatch) => {
      s.patch = s.patch ? mergePatch(s.patch, p) : p;
      setError(null);
      pump();
      render();
    },
    pick: (selection: Sel[]) => {
      s.select = selection;
      setError(null);
      pump();
      render();
    },
    retry: () => { setError(null); pump(); },
    /** Resolves once nothing is out: true when all the user entered was answered, false on a failure or refusal. */
    settle: () => s.flight ? new Promise<boolean>((r) => waiters.current.push(r)) : Promise.resolve(!s.patch && !s.select),
    /** what the user entered and the server has not answered yet, as one patch */
    pending,
    /** the picks on their way, or null */
    picks: s.select ?? (s.flight && "select" in s.flight ? s.flight.select : null),
    /** an edit is pending or in flight: the candidates on screen are about to be replaced */
    editing: pending !== null,
    /** a call is out — the spinner; after a failure nothing is, though `busy` holds until a retry */
    sending: s.flight !== null,
    /** something the user did is not stored yet */
    busy: s.flight !== null || s.patch !== null || s.select !== null,
    error,
  };
}

/** An edit's buffer: the inputs changed so far and the design picked (undefined: the stored pick). */
export type EditBuffer = { buffer: InputPatch; pick?: number | null };

/** An engine input: a change recalculates, so a pick made before it points into a list about to be replaced. */
const engineInput = (p: InputPatch) => !!(p.set || p.unset || p.tables || p.batches || p.margin !== undefined);

/**
 * The configurator's Edit / Save / Cancel (spec 2026-12-08-document-lines-edit-design.md §6.6), staff's and the
 * portal's: nothing is stored until Save. `start` begins an edit from the configuration's version (its `updatedAt`);
 * each change goes through the queue as a preview of the whole buffer laid over the stored configuration (one in
 * flight, nothing written), whose answer the page draws (`preview`). `save` stores the buffer in one write,
 * conditional on that version; `cancel` drops it, asking when there are changes, as leaving the page does.
 */
export function useConfigEdit<A>(o: {
  preview: (e: EditBuffer) => Promise<A>;
  save: (version: string, e: EditBuffer) => Promise<A>;
  /** the stored answer, for the page's cache */
  saved: (a: A) => void;
}) {
  const i18n = useUiI18n();
  const t = (k: string) => i18n.getText(k);
  const ed = useRef<{ version: string; now: EditBuffer; next?: EditBuffer } | null>(null);
  const [preview, setPreview] = useState<A | null>(null);
  const [saving, setSaving] = useState(false);
  const [, render] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(o);
  latest.current = o;

  const queue = usePatchQueue<A>((op) => {
    const e = ed.current;
    if (!e) return Promise.reject(new Error(t("UI_READ_ONLY")));
    const next: EditBuffer = "patch" in op
      ? { buffer: mergePatch(e.now.buffer, op.patch), pick: engineInput(op.patch) ? undefined : e.now.pick }
      : { buffer: e.now.buffer, pick: op.select[0]?.candidateIdx ?? null };
    e.next = next;
    return latest.current.preview(next);
  }, {
    answer: (a) => {
      const e = ed.current;
      if (!e?.next) return;
      e.now = e.next;
      e.next = undefined;
      setPreview(a);
    },
    // The last accepted buffer stands, and its preview with it.
    refused: () => { if (ed.current) ed.current.next = undefined; },
  });

  const e = ed.current;
  const dirty = !!e && (Object.keys(e.now.buffer).length > 0 || e.now.pick !== undefined || queue.busy);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const ask = () => confirm({ title: t("UI_DISCARD_TITLE"), message: t("UI_DISCARD_RECORD"), actionText: t("UI_DISCARD"), destructive: true });
  useBlocker({
    shouldBlockFn: async () => dirtyRef.current
      && !(await confirm({ title: t("UI_DISCARD_TITLE"), message: t("UI_DISCARD_LEAVE"), actionText: t("UI_DISCARD"), destructive: true })),
    enableBeforeUnload: () => dirtyRef.current,
  });
  const end = () => { ed.current = null; dirtyRef.current = false; setPreview(null); render(); };

  return {
    queue,
    editing: !!e,
    dirty,
    saving,
    /** the last preview: the page draws it over the stored view while editing */
    preview: e ? preview : null,
    start: (version: string) => { ed.current = { version, now: { buffer: {} } }; setPreview(null); render(); },
    /** Resolves whether it ended: a Cancel asked about changes may be called off. */
    cancel: async () => {
      if (dirtyRef.current && !(await ask())) return false;
      end();
      return true;
    },
    /**
     * Waits for the preview in flight, then stores what it answered. Resolves whether it saved: not when an edit
     * failed or was refused on the way (the page shows why). Rejects with the server's refusal (a write since the
     * edit began is CONFLICT); the edit stays.
     */
    save: async () => {
      setSaving(true);
      try {
        const cur = (await queue.settle()) ? ed.current : null;
        if (!cur) return false;
        const a = await latest.current.save(cur.version, cur.now);
        end();
        latest.current.saved(a);
        return true;
      } finally {
        setSaving(false);
      }
    },
  };
}
