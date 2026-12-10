import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { engineRows, movedOn, regularOf } from "@confire/db/draft-lines";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import { useDetailView } from "@confire/ui/views/useDetailView.ts";
import { sectionTables } from "@confire/ui/views/metadata.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { EntityConstraints } from "@confire/ui/views/metadata.ts";
import { ConfigOverlay, Configure, useConfigOverlay } from "@confire/ui/configurator/Configure.tsx";
import { configIds, dropForm, loadForm, saveForm } from "@confire/ui/configurator/lines.ts";
import type { EntityFeature, Row } from "@confire/ui/types.ts";
import { client, meQuery, orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { b1Label, useCodeNames } from "../localize.ts";
import { quotationsFeature } from "./quotations.tsx";
import { ConfigProcessPage, linesOf, STAFF_CONFIGURE, usePricedLines, type EditPricing } from "./QuotationCreate.tsx";
import { isEdit, trimLines, type StoredEdit } from "./form.ts";
import { quotationName } from "./name.ts";

// A posted quotation (document-lines-edit spec §6.3): the quotation form on the SAP document. Display, then Edit opens
// its header and lines — a configured line's cells as in create, Configure on the grid's toolbar — and Save writes
// SAP through `quotations.update` (post.ts, the one writer of SAP quotations) under the ETag read with it. A line
// that moved on to another document is locked (documents.tsx's rule), and a configuration with one is frozen: never
// sent its lines, never re-priced, never configured. Configure draws the configurator over the form (Configure.tsx,
// `?config=<id>`), the edit kept in session storage (`?form=<key>`) for a reload: the form, the record it started from,
// that record's ETag and each configuration's first price, so the edit resumes as it was left.

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export function QuotationRecord({ routeKey, form, config }: { routeKey: string; form?: unknown; config?: unknown }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  // Read as the record opens (a reload): the URL's `form` comes and goes with the configurator over the form.
  const stored = useMemo(() => {
    const r = str(form) ? loadForm(str(form)!) : null;
    return isEdit(r) && String(r.docEntry) === routeKey ? r : null;
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = useDetailView({ entity: "Quotations", routeKey, route: "/Quotations", recordNavigation: true });
  const constraints = useCodeNames(feature, d.constraints);

  if (d.loading || (d.constraints && !constraints)) return <ObjectPageSkeleton />;
  if (d.error || !constraints || !d.row) return <PageError error={d.error ?? new Error(text("ADMIN_NOT_FOUND"))} />;
  // A stored edit is a form of its own: Save or Cancel drops it, and the page starts again from SAP's record.
  return (
    <RecordForm key={stored ? "stored" : "sap"} feature={feature} constraints={constraints} row={d.row} etag={d.etag}
      navigation={stored ? undefined : d.navigation} stored={stored} formKey={stored ? str(form) : undefined} config={str(config)} />
  );
}

function RecordForm({ feature, constraints, row, etag: readEtag, navigation, stored, formKey: storedKey, config }: {
  feature: EntityFeature; constraints: EntityConstraints; row: Row; etag: string | null;
  navigation: ReturnType<typeof useDetailView>["navigation"]; stored: (StoredEdit & Row) | null; formKey?: string;
  /** the configuration open over the form */
  config?: string;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const configurator = !!useQuery(meQuery).data?.license?.configurator;
  const docEntry = Number(row.DocEntry);
  const [formKey] = useState(() => storedKey ?? crypto.randomUUID());
  // The edit's ETag is the one its record was read with, a stored edit's included: a change in SAP since is a conflict.
  const etag = stored?.etag ?? readEtag;
  const keys = useMemo(() => new Set(feature.detail.sections.flatMap(sectionTables).flatMap((t) => t.columns.map((c) => c.key))), [feature]);
  const data = useMemo(() => stored?.baseline ?? trimLines(row, keys), [stored, row, keys]);

  const record = useObjectRecord({
    data, sections: feature.detail.sections, constraints, ...(stored ? { resume: stored.form } : {}),
    onSave: async (diff, { formData }) => {
      if (!etag) throw new Error(ui.getText("UI_NO_ETAG"));
      const header = Object.fromEntries(Object.entries(diff).filter(([k]) => k !== "DocumentLines"));
      const lines = linesOf(formData).map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !k.startsWith("#"))) as typeof l);
      const r = await client.quotations.update({ docEntry, etag, header, lines });
      qc.setQueryData(orpc.entities.one.queryKey({ input: { entity: "Quotations", key: docEntry } }), { row: r.row, etag: r.etag });
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      void qc.invalidateQueries({ queryKey: orpc.entities.rows.key() });
      toast(ui.getText("UI_SAVED_SAP"));
      return trimLines(r.row, keys);
    },
  });

  // What the edit started from: a configuration with a moved-on line is frozen; the others are judged against it.
  const baseLines = linesOf(record.baseline ?? data);
  const frozen = useMemo(() => new Set(configIds(baseLines.filter((l) => movedOn(l)))), [baseLines]);
  const lineBase = useMemo(() => new Map(configIds(baseLines).map((id) => [id, JSON.stringify(engineRows(regularOf(baseLines, id)))])), [baseLines]);
  const priced = useRef<Record<string, string>>(stored?.priced ?? {});
  const edit: EditPricing = { frozen, lineBase, pricedBase: priced.current };
  usePricedLines(record, edit);

  // A resumed edit that ends (Save, Cancel): its stored form goes, and the page starts again from SAP's record.
  useEffect(() => {
    if (!stored || record.isEditMode) return;
    dropForm(formKey);
    void navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(docEntry) }, search: {}, replace: true, ignoreBlocker: true });
  }, [record.isEditMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const overlay = useConfigOverlay({ formKey, config, formData: record.formData, store: (next) => {
    const kept: StoredEdit = { docEntry, docNum: row.DocNum, etag: etag ?? "", form: next, baseline: record.baseline ?? data, priced: priced.current };
    saveForm(formKey, kept);
  } });
  const open: typeof overlay.open = (configId, next, from) => {
    // Its first price not read yet: whatever the configurator saves is a change, priced on return.
    if (lineBase.has(configId) && !(configId in priced.current)) priced.current[configId] = "";
    overlay.open(configId, next, from);
  };
  /** A line that moved on, or a frozen configuration, is SAP's history: not configured. */
  const isFrozen = (positions: number[], configId?: string) => {
    const lines = linesOf(record.formData);
    const locked = (l: Row | undefined) => !!l && l.LineNum != null && baseLines.some((b) => b.LineNum === l.LineNum && movedOn(b));
    return (!!configId && frozen.has(configId)) || positions.some((p) => locked(lines[p]));
  };

  // ponytail: the configurator's Save stores the configuration before this quotation's Save (spec §6.7, decision 5):
  // a Cancel here leaves SAP's old lines beside the new inputs, brought back together by the next edit of the quotation.
  const back = { text: quotationName(text, { DocNum: row.DocNum }), to: `/Quotations/${docEntry}`, onPress: overlay.close };
  return (
    <ConfigOverlay config={config} page={(id) => (
      <Suspense fallback={<ObjectPageSkeleton />}><ConfigProcessPage id={id} back={back} /></Suspense>
    )}>
    <ObjectPage record={record} entity="Quotations" sections={feature.detail.sections} header={feature.detail.header}
      sectionTemplates={feature.detail.templates?.sectionTemplates}
      editDisabled={!etag} navigation={navigation} noMessages={!record.isEditMode}
      tableActions={configurator && record.isEditMode
        ? { lines: (sel) => <Configure sel={sel} record={record} linesKey="DocumentLines" api={STAFF_CONFIGURE} open={open} frozen={isFrozen} /> } : undefined}
      breadcrumbs={[{ text: b1Label("Quotations", text), to: "/Quotations" }]} />
    </ConfigOverlay>
  );
}
