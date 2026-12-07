import { useMemo } from "react";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ViewLine } from "@confire/db/schema";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { lineInvalid } from "@confire/ui/quotation/lines.ts";
import { timelineMessages } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { useFieldConstraints, type EntityConstraints, type FieldConstraint } from "@confire/ui/views/metadata.ts";
import type { Row } from "@confire/ui/types.ts";
import { client, orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { useCodeNames } from "../localize.ts";
import { quotationsFeature } from "./quotations.tsx";
import { HEADER_FIELDS, patchInput } from "./save.ts";
import { quotationName } from "./name.ts";

// A draft quotation (quotations spec §5.2, §5.8): the declared Quotations feature (quotations.tsx, built on
// documents.tsx's documentFeature) over `quotations.get`, edited for good — Save patches the draft. Once posted it is
// SAP's and opens as any SAP document (/Quotations/<DocEntry>), so this page sends it there.

type View = Awaited<ReturnType<typeof client.quotations.get>>;
type T = (key: string, ...args: Array<string | number>) => string;

const HEADER = new Set<string>(HEADER_FIELDS);

/** The record quotations.tsx's actions and templates read: SAP's header names plus Confire's side. `updatedAt` and
 *  the lines ride on it: Save reads them off its baseline (save.ts), the read the edits were made on. */
const rowOf = (v: View, t: T): Row => ({
  ...v.header, id: v.id, Step: v.step, Title: quotationName(t, { DocNum: v.docNum, DocDate: v.header.DocDate }),
  FromPortal: v.fromPortal, OnPortal: v.onPortal, moves: v.moves, commandId: v.commandId, lines: v.lines, updatedAt: v.updatedAt,
});

export function QuotationPage({ id }: { id: string }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text: T = (k, ...a) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const q = useQuery(orpc.quotations.get.queryOptions({ input: { id } }));
  const v = q.data;
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  // SAP's field labels and types, from sap_cache (Postgres): a draft opens with the agent down too.
  const meta = useFieldConstraints("Quotations");
  const named = useCodeNames(feature, meta.data);
  // The timeline section reads the same query; a failed read is this page's message.
  const events = useQuery({ ...orpc.quotations.timeline.list.queryOptions({ input: { id } }), enabled: !!v?.onPortal });
  const data = useMemo(() => v && rowOf(v, text), [v, i18n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only a draft is edited: staff's (a customer's unsent draft never reaches staff), not one declined. Its header
  // writes what quotations.patch takes whatever the user's SAP Write says (a draft needs Read only), a portal
  // customer's CardCode aside; `lines` is the template's, declared so a lines-only edit is a change to save.
  const editable = v?.step === "draft";
  const constraints = useMemo<EntityConstraints | undefined>(() => named && {
    ...named,
    writable: editable,
    fields: {
      ...Object.fromEntries(Object.entries(named.fields).map(([k, f]) => [k, {
        ...f, Editable: editable && HEADER.has(k) && !(k === "CardCode" && v?.fromPortal),
      }])),
      lines: { Editable: editable } as FieldConstraint,
    },
  }, [named, editable, v?.fromPortal]);

  if (q.isPending || meta.isPending || (meta.data && !named)) return <ObjectPageSkeleton />;
  if (q.error || meta.error || !v || !data || !constraints) return <PageError error={q.error ?? meta.error ?? new Error(text("ADMIN_NOT_FOUND"))} />;
  if (v.posted) return <Navigate from="/$slug" to="/$slug/$entity/$key" params={{ entity: "Quotations", key: String(v.docEntry) }} replace />;

  return (
    // A new form per step: declining the customer's draft ends its editing.
    <ObjectPage key={v.step ?? ""} {...feature.detail.templates} entity="Quotations" header={feature.detail.header} sections={feature.detail.sections}
      data={data} constraints={constraints} alwaysEdit={editable} readonly={!editable}
      // Replaces the declared rules: a draft may lack a customer (posting asks for one) and the server checks
      // the header; the lines must be clean before anything is sent.
      validate={(r) => ((r.lines as ViewLine[]).some(lineInvalid)
        ? { other: [{ id: "lines", text: text("QUOTATION_LINES_INVALID"), detail: text("QUOTATION_LINES_INVALID_DETAIL"), section: "lines" }] }
        : {})}
      onSave={async (diff, { formData, baseline }) => {
        await client.quotations.patch(patchInput(id, diff, formData, baseline));
        toast(text("QUOTATION_SAVED"));
        await qc.invalidateQueries({ queryKey: orpc.quotations.key() });
        // The record as stored is the next edit's baseline (its new updatedAt), not what was sent.
        const fresh = qc.getQueryData(orpc.quotations.get.queryKey({ input: { id } }));
        return fresh ? rowOf(fresh, text) : undefined;
      }}
      onLeave={() => navigate({ to: "/$slug/quotations" })}
      messages={v.onPortal ? timelineMessages({ readError: events.error, group: text("QUOTATION_SECTION_TIMELINE"), section: "timeline" }, (k) => ui.getText(k)) : []}
      breadcrumbs={[{ text: text("NAV_QUOTATIONS"), to: "/quotations" }]} />
  );
}
