import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lifecycleOf, stepState } from "@confire/db/lifecycle";
import { QuotationTimeline, TimelineComposer } from "@confire/ui/timeline/QuotationTimeline.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { errorBox } from "@confire/ui/feedback/confirm.ts";
import { uploadFile } from "@confire/ui/files.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { EntityFeature, FormContext, ListColumn, Section } from "@confire/ui/types.ts";
import { orpc, useCurrency } from "../../../orpc.ts";
import { documentFeature, MINE_FILTER } from "../documents.tsx";
import { localizeFeature, type AdminText } from "../localize.ts";

// The Quotations feature, declared (configure-lines spec §5.2, §5.3) as documents.tsx declares SAP's: the Sales
// Quotations document feature with Confire's columns on its list (the step, from the portal) — one list for portal
// drafts and SAP's alike, whose views stay `b1:Quotations`'s — and the create form's sections (QuotationCreate.tsx):
// SAP's general and lines, whose grid gets Configure, and the timeline, a portal customer's draft's only. A posted
// quotation is SAP's: documents.tsx's own page (Print, Copy to, Duplicate, Close).

/** Every step a page may show, Beas' too (the server answers which apply). */
const LC = lifecycleOf({ beas: true });

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: orpc.quotations.key() });
}

/** The conversation with a portal customer; a refused comment or file a message box. */
function Timeline({ ctx }: { ctx: FormContext }) {
  const ui = useUiI18n();
  const invalidate = useInvalidate();
  const currency = useCurrency();
  const id = String(ctx.formData.id);
  const events = useQuery(orpc.quotations.timeline.list.queryOptions({ input: { id } }));
  const comment = useMutation(orpc.quotations.timeline.comment.mutationOptions({ onSuccess: () => void invalidate() }));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem", width: "100%" }}>
      <QuotationTimeline side="internal" currency={currency} lifecycle={LC} events={events.data?.events} loading={events.isPending} />
      <div style={{ width: "100%", maxWidth: "60rem", marginInline: "auto" }}>
        <TimelineComposer side="internal"
          onError={(m) => void (m && errorBox({ title: ui.getText("UI_COMMENT_REFUSED"), message: m }))}
          onComment={(note, internal) => comment.mutateAsync({ id, note, internal })}
          onUpload={(file, internal) => uploadFile(id, file, internal).then(() => invalidate())} />
      </div>
    </div>
  );
}

// --- the feature ------------------------------------------------------------------------------------

export function quotationsFeature(t: AdminText, ui: (key: string) => string): EntityFeature {
  const base = documentFeature("Quotations", { label: "Quotations", one: "quotation", icon: "sales-quote" });
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  const confire: ListColumn[] = [
    // Confire's: a filter on it lists Confire's sides only.
    { key: "FromPortal", label: t("QUOTATION_COL_FROM_PORTAL"), type: "enum", hidden: true, options: yesNo },
  ];
  const at = base.list.columns.findIndex((c) => c.key === "DocumentStatus");
  const sections: Section[] = [
    ...base.detail.sections,
    // A portal customer's draft only (quotations.get's `onPortal`): a conversation needs someone there.
    { id: "timeline", label: t("QUOTATION_SECTION_TIMELINE"), visible: (r) => r.OnPortal === true && !!r.id },
  ];
  const f: EntityFeature = {
    ...base,
    list: {
      ...base.list,
      title: "Quotations",
      columns: [...base.list.columns.slice(0, at), ...confire, ...base.list.columns.slice(at)],
      filterFields: [
        ...(base.list.filterFields ?? []).filter((x) => x.key !== MINE_FILTER.key),
        { key: "FromPortal" }, MINE_FILTER,
      ],
    },
    detail: {
      ...base.detail,
      header: {
        ...base.detail.header,
        subtitleFields: ["CardName", "NumAtCard"],
        facets: [
          {
            field: "Step", type: "status", label: t("QUOTATION_COL_STEP"),
            statusMapping: Object.fromEntries(LC.steps.map((s) => [s.key, { state: stepState(LC, s.key), text: stepLabel(s, ui) }])),
          },
          ...(base.detail.header.facets ?? []),
        ],
      },
      sections,
      templates: { sectionTemplates: { timeline: (ctx) => <Timeline ctx={ctx} /> } },
    },
  };
  return localizeFeature(f, t);
}
