import { createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Outlet, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BusyIndicator } from "@ui5/webcomponents-react";
import { applyModelPatch, checkModel, diffModel, type Issue, type LineFields, type ModelDef } from "@confire/config-engine";
import { useObjectRecord, type ObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { modelSections } from "./model.ts";
import { defOf, fromRecord, toRecord, withDef, type ModelRow } from "./record.ts";
import { modelIssues, type Translate } from "./builderMessages.ts";
import type { TableCols } from "./exprHelpers.ts";
import { sameModelPath } from "./paramRoute.ts";
import { localStarter } from "./starterModel.ts";
import { restoreBlock, type RestoreBlock } from "./versionDiff.ts";
import { useAssistantShell } from "../assistant/shell.ts";

type Scope = {
  /** absent while the model itself is still unsaved */
  id?: string;
  /** the model as a record — alive across the builder, parameter and table routes */
  record: ObjectRecord;
  sections: Section[];
  /** the record's definition */
  def: ModelDef;
  /** an edit of the definition (structureOps, the parameter and table pages' commits) */
  editModel: (fn: (d: ModelDef) => ModelDef) => void;
  /** writes `def` into the record and saves the model — a parameter or table page's Save */
  saveModel: (def: ModelDef) => void;
  tableCols: TableCols[];
  /** SAP's quotation line fields (the cached Quotations schema), what `lines_<Field>` may name; absent until read */
  lineFields?: LineFields;
  /** checkModel's issues for the record, lagging fast typing as the record's own check does */
  issues: Issue[];
  /** loads a stored version as unsaved edits, unless `restoreBlock` refuses it (the answer); the
   *  next Save records it as restored. The Versions page and the assistant both restore through it. */
  restore: (version: number) => Promise<RestoreBlock | null>;
};

const ScopeContext = createContext<Scope | null>(null);

/** The model record. Only rendered once `ModelDraftScope` has loaded it. */
export function useModelDraft(): Scope {
  const value = useContext(ScopeContext);
  if (!value) throw new Error("useModelDraft outside ModelDraftScope");
  return value;
}

function colMeta(columns: unknown): { keys: string[]; labels?: Record<string, string> } {
  if (!Array.isArray(columns)) return { keys: [] };
  const keys: string[] = [];
  const labels: Record<string, string> = {};
  for (const c of columns) {
    if (typeof c === "string") keys.push(c);
    else if (c && typeof c === "object" && "key" in c && typeof c.key === "string") {
      keys.push(c.key);
      if ("label" in c && typeof c.label === "string" && c.label.trim()) labels[c.key] = c.label.trim();
    }
  }
  return { keys, ...(Object.keys(labels).length ? { labels } : {}) };
}

function keptLabels(raw: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const labels = Object.fromEntries(Object.entries(raw).filter(([, l]) => l.trim() !== ""));
  return Object.keys(labels).length ? labels : undefined;
}

/** Owns the model record for the builder and its parameter and table pages. The layout stays
 *  mounted, so opening a parameter does not drop an edit or ask to discard it. */
export function ModelDraftScope({ id }: { id?: string }) {
  const rec = useQuery({ ...orpc.models.get.queryOptions({ input: { id: id! } }), enabled: !!id });
  const md = useQuery(orpc.masterdata.list.queryOptions());
  if (rec.error) return <PageError error={rec.error} />;
  // Masterdata too: checkModel without it would call every table the model names unknown.
  if ((id && !rec.data) || md.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  return <Loaded id={id} row={rec.data} masterdata={md.data ?? []} />;
}

function Loaded({ id, row, masterdata }: {
  id?: string;
  row?: ModelRow;
  masterdata: { name: string; kind: "table" | "query"; columns: unknown; query: { columns: string[]; labels?: Record<string, string>; target?: "b1" | "beas" } | null }[];
}) {
  const i18n = useI18n();
  const t: Translate = (key, ...params) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  // Read once: a new object resets the record, and a Save rebases it instead.
  const [data] = useState(() => toRecord(row
    ? { definition: row.definition, portal: row.portal, portalPricing: row.portalPricing }
    : { definition: localStarter("", t), portal: false, portalPricing: "request" }));
  const sections = useMemo(() => modelSections(t), [i18n]);
  // Masterdata is one namespace: a model references a maintained table and a live query the same
  // way, so both kinds go into checkModel and into the expression suggestions.
  const tableCols = useMemo<TableCols[]>(
    () => masterdata.map((m) => {
      const meta = m.kind === "query" ? { keys: m.query?.columns ?? [] } : colMeta(m.columns);
      const labels = m.kind === "query" ? keptLabels(m.query?.labels) : meta.labels;
      return {
        name: m.name, kind: m.kind, columns: meta.keys,
        ...(labels ? { labels } : {}),
        target: m.query?.target,
      };
    }),
    [masterdata],
  );
  // SAP's quotation line fields, from sap_cache (Postgres): until they load, any `lines_<Field>` passes, and the
  // save checks it again.
  const quotationMeta = useFieldConstraints("Quotations");
  const lineFields = useMemo<LineFields | undefined>(() => {
    const fs = quotationMeta.data?.fields.DocumentLines?.Fields;
    return fs && new Map(Object.entries(fs).map(([name, f]) => [name, {
      type: f.Type === "number" ? "number" as const : f.Type === "boolean" ? "boolean" as const : "string" as const, label: f.Label ?? name,
    }]));
  }, [quotationMeta.data]);
  // One check per record object: the record's validate and the page's own reads share it.
  const issuesOf = useMemo(() => {
    const seen = new WeakMap<Row, Issue[]>();
    return (r: Row) => {
      let out = seen.get(r);
      if (!out) seen.set(r, (out = checkModel(defOf(r), tableCols, undefined, lineFields)));
      return out;
    };
  }, [tableCols, lineFields]);
  const validate = useCallback((r: Row) => modelIssues(r, issuesOf(r), t), [issuesOf, i18n]);

  const lists = () => void qc.invalidateQueries({ queryKey: orpc.models.rows.key() });
  const create = useMutation(orpc.models.create.mutationOptions());
  const save = useMutation(orpc.models.save.mutationOptions());

  // The version a restore loaded, told to the next save (spec 2026-11-13: a restore is an ordinary
  // Save). It goes with the record: leaving discards both.
  // ponytail: a version from before a masterdata rename names the old table; checkModel flags it and
  // the admin repicks — replay the `rename` versions' { from, to } if this comes up.
  const restoredFrom = useRef<number | undefined>(undefined);
  const versionsChanged = () => void qc.invalidateQueries({ queryKey: orpc.models.versions.key() });

  const record = useObjectRecord({
    data, sections, validate,
    isNew: !id,
    alwaysEdit: true,
    // The builder and its parameter and table pages are one model: moving between them is not leaving.
    sameRecord: (c, n) => sameModelPath(c.pathname, n.pathname),
    onLeave: () => navigate({ to: "/$slug/models" }),
    // Save is one call: the definition's difference from what was loaded (or last saved), and the
    // portal columns when they changed. The server moves updatedAt only for a definition change.
    onSave: async (_diff, { formData, baseline }) => {
      const next = fromRecord(formData), base = fromRecord(baseline);
      try {
        if (!id) {
          const created = await create.mutateAsync(next);
          // create RETURNs the row, so the page it moves to starts from the cache instead of refetching.
          qc.setQueryData(orpc.models.get.queryOptions({ input: { id: created.id } }).queryKey, created);
          lists();
          versionsChanged();
          toast(t("MODEL_TOAST_SAVED"));
          // search kept: a save from the parameter page has already returned to the Parameters tab.
          await navigate({ to: "/$slug/models/$id", params: { id: created.id }, search: true, replace: true });
          return;
        }
        const portal = next.portal !== base.portal || next.portalPricing !== base.portalPricing
          ? { portal: next.portal, portalPricing: next.portalPricing } : {};
        const restored = restoredFrom.current === undefined ? {} : { restoredFrom: restoredFrom.current };
        const { updatedAt } = await save.mutateAsync({ id, patch: diffModel(base.definition, next.definition), ...portal, ...restored });
        restoredFrom.current = undefined;
        // The answer is only the time, so the cached row is brought up to what was sent.
        qc.setQueryData(orpc.models.get.queryOptions({ input: { id } }).queryKey,
          (r) => r && { ...r, ...next, name: next.definition.name, updatedAt });
        lists();
        versionsChanged();
        toast(t("MODEL_TOAST_SAVED"));
      } catch (e) {
        // Both refuse an invalid definition with BAD_REQUEST + data.issues: the gate saw something
        // this page did not (masterdata changed meanwhile), so say what.
        const issues = (e as { data?: { issues?: Issue[] } }).data?.issues;
        throw issues?.length ? new Error(issues.map((x) => `${x.path}: ${x.message}`).join(" · ")) : e;
      }
    },
  });

  // Edited back to what is stored, the restore is gone: its label must not reach a later save.
  useEffect(() => { if (!record.dirty) restoredFrom.current = undefined; }, [record.dirty]);

  const deferred = useDeferredValue(record.formData);
  const scope: Scope = {
    id, record, sections, tableCols, lineFields,
    def: defOf(record.formData),
    editModel: (fn) => record.update(withDef(fn)),
    saveModel: (def) => void record.save(withDef(() => def)(record.formData)),
    issues: issuesOf(deferred),
    // The portal columns stay as they are: restoring a definition never publishes or unpublishes.
    // Read through the Versions page's queries, so what it shows is what this checks.
    restore: async (version) => {
      if (!id) return "stale";
      const snap = (v: number) => qc.fetchQuery(orpc.models.version.queryOptions({ input: { id, version: v } }));
      const lines = await qc.fetchQuery(orpc.models.versions.queryOptions({ input: { id } }));
      const [target, newest] = await Promise.all([snap(version), snap(lines[0]?.version ?? version)]);
      const block = restoreBlock(record, newest, target);
      if (block) return block;
      record.update(withDef(() => target.definition));
      restoredFrom.current = version;
      return null;
    },
  };
  // The chat reaches this builder through the assistant shell (model-assistant spec §5): it reads the
  // draft for each turn and lays its accepted patches over it. Read through a ref, so the handle
  // stays one object while the record changes under it. Registered once masterdata has loaded (this
  // component renders only then), so a patch queued before is checked against it.
  const shell = useAssistantShell();
  const latest = useRef(scope);
  latest.current = scope;
  useEffect(() => {
    shell.setModelDraft({
      id: id ?? null,
      definition: () => latest.current.def,
      dirty: () => latest.current.record.dirty,
      apply: (patch) => latest.current.editModel((d) => applyModelPatch(d, patch)),
      restore: (version) => latest.current.restore(version),
    });
    return () => shell.setModelDraft(null);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ScopeContext.Provider value={scope}>
      <Outlet />
    </ScopeContext.Provider>
  );
}
