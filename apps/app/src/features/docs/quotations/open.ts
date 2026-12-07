// Where a quotation opens (configure-lines spec §5.2): a posted one is its SAP record; a portal customer's draft is
// SAP's create form filled from it, posted from there.
export const quotationLink = (q: { id: string; docEntry: number | null | undefined }) =>
  q.docEntry == null
    ? { to: "/$slug/$entity" as const, params: { entity: "Quotations" }, hash: "create", search: { quotation: q.id } }
    : { to: "/$slug/$entity/$key" as const, params: { entity: "Quotations", key: String(q.docEntry) } };

/** New quotation: SAP's create form, with a CRM deal's company and the deal to link it to. */
export const newQuotationLink = (o: { cardCode?: string | null; deal?: string } = {}) => ({
  to: "/$slug/$entity" as const, params: { entity: "Quotations" }, hash: "create",
  search: { ...(o.cardCode ? { CardCode: o.cardCode } : {}), ...(o.deal ? { deal: o.deal } : {}) },
});
