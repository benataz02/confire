import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lifecycleOf } from "@confire/db/lifecycle";
import { QuotationTimeline, TimelineComposer } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { errorBox } from "@confire/ui/feedback/confirm.ts";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { EntityFeature, FormContext, Section } from "@confire/ui/types.ts";
import { orpc, useCurrency } from "../../../orpc.ts";
import { documentFeature } from "../documents.tsx";
import { localizeFeature, type AdminText } from "../localize.ts";

// The Quotations feature, declared (configure-lines spec §5.2, §5.3) as documents.tsx declares SAP's: the Sales
// Quotations document feature — SAP's alone, its views `b1:Quotations`'s (no-quotation-table spec §4.5) — and the
// create form's sections (QuotationCreate.tsx): SAP's general and lines, whose grid gets Configure, and the timeline,
// a customer's request's only. A posted quotation is SAP's: documents.tsx's own page (Print, Copy to, Duplicate,
// Close); where a portal customer's order stands is its request's page.

/** Every step a page may show, Beas' too (the server answers which apply). */
const LC = lifecycleOf({ beas: true });

/** The conversation with the customer on its request. */
function Timeline({ ctx }: { ctx: FormContext }) {
  const currency = useCurrency();
  const events = useQuery(orpc.requests.timeline.list.queryOptions({ input: { id: String(ctx.formData.requestId) } }));
  return <QuotationTimeline side="internal" currency={currency} lifecycle={LC} events={events.data?.events} loading={events.isPending} />;
}

/** A request's comment box, the floating footer of its Timeline tab (QuotationCreate); a refused comment or file a
 *  message box. */
export function RequestComposer({ id }: { id: string }) {
  const ui = useUiI18n();
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: orpc.requests.key() });
  const comment = useMutation(orpc.requests.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  return (
    <TimelineComposer side="internal" floating
      onError={(m) => void (m && errorBox({ title: ui.getText("UI_COMMENT_REFUSED"), message: m }))}
      onComment={(note, internal) => comment.mutateAsync({ id, note, internal })}
      onUpload={(file, internal) => uploadFile({ requestId: id }, file, internal).then(() => invalidate())} />
  );
}

// --- the feature ------------------------------------------------------------------------------------

export function quotationsFeature(t: AdminText): EntityFeature {
  const base = documentFeature("Quotations", { label: "Quotations", one: "quotation", icon: "sales-quote" });
  const sections: Section[] = [
    // A customer's request only: a conversation needs someone there. Its first tab (QuotationCreate).
    { id: "timeline", label: t("QUOTATION_SECTION_TIMELINE"), visible: (r) => typeof r.requestId === "string" },
    ...base.detail.sections,
  ];
  const f: EntityFeature = {
    ...base,
    list: { ...base.list, title: "Quotations" },
    detail: {
      ...base.detail,
      header: { ...base.detail.header, subtitleFields: ["CardName", "NumAtCard"] },
      sections,
      templates: { sectionTemplates: { timeline: (ctx) => <Timeline ctx={ctx} /> } },
    },
  };
  return localizeFeature(f, t);
}
