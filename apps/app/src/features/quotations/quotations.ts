import { LIFECYCLE } from "@confire/db/lifecycle";
import { stepOptions } from "@confire/ui/timeline/stepView.ts";
import type { EntityFeature, ListColumn, Section } from "@confire/ui/types.ts";
import { documentFeature, MINE_FILTER } from "../b1/documents.tsx";
import { localizeFeature, type AdminText } from "../b1/localize.ts";

// The Quotations feature, declared (quotations spec §5.2, §5.8): SAP's Sales Quotations document feature with
// Confire's columns on its list (the step, from the portal) and its object page's lines a section template
// (QuotationLines, which knows blocks) plus the timeline. One list and one form for drafts and SAP's alike: the
// list's views stay `b1:Quotations`'s, so a workspace keeps the views it saved on SAP's list.

/** The header fields a quotation's form writes: QuotationHeaderZ's (CardName goes with CardCode). Whatever the
 *  user's Write on Quotations says, a draft takes these (quotations.patch needs Read only); a posted
 *  quotation's update takes the same ones. */
export const HEADER_FIELDS = ["CardCode", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"] as const;

export function quotationsFeature(t: AdminText, ui: (key: string) => string): EntityFeature {
  const base = documentFeature("Quotations", { label: "Quotations", one: "quotation", icon: "sales-quote" });
  const yesNo = [{ value: "yes", label: t("ADMIN_YES") }, { value: "no", label: t("ADMIN_NO") }];
  const confire: ListColumn[] = [
    // Confire's: null on a SAP quotation Confire has no side of yet. A filter on either lists Confire's sides only.
    { key: "Step", label: t("QUOTATION_COL_STEP"), type: "enum", width: 140, groupable: true, options: stepOptions(LIFECYCLE, ui) },
    { key: "FromPortal", label: t("QUOTATION_COL_FROM_PORTAL"), type: "enum", hidden: true, options: yesNo },
  ];
  const at = base.list.columns.findIndex((c) => c.key === "DocumentStatus");
  const sections: Section[] = [
    ...base.detail.sections.filter((s) => s.id === "general"),
    // Templates (QuotationPage): the lines with their blocks, and the conversation.
    { id: "lines", label: "Lines" },
    { id: "timeline", label: t("QUOTATION_SECTION_TIMELINE") },
  ];
  const f: EntityFeature = {
    ...base,
    list: {
      ...base.list,
      title: "Quotations",
      columns: [...base.list.columns.slice(0, at), ...confire, ...base.list.columns.slice(at)],
      filterFields: [
        ...(base.list.filterFields ?? []).filter((x) => x.key !== MINE_FILTER.key),
        { key: "Step" }, { key: "FromPortal" }, MINE_FILTER,
      ],
    },
    detail: {
      ...base.detail,
      header: {
        // Title: quotationName, put on the record by the page; the step is a status facet.
        titleField: "Title",
        subtitleFields: ["CardName", "NumAtCard"],
        facets: [
          { field: "Step", type: "status", label: t("QUOTATION_COL_STEP") },
          ...(base.detail.header.facets ?? []),
        ],
      },
      sections,
    },
  };
  return localizeFeature(f, t);
}
