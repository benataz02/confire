// Where a quotation opens, as every SAP record (configure-lines spec §5.2): a posted one at `/Quotations/<DocEntry>`;
// a portal customer's draft in the create form filled from it (`/Quotations?quotation=<id>#create`), posted there.
export const draftLink = (id: string) =>
  ({ to: "/$slug/$entity" as const, params: { entity: "Quotations" }, hash: "create", search: { quotation: id } });

export const quotationLink = (q: { id: string; docEntry: number | null | undefined }) =>
  q.docEntry == null ? draftLink(q.id) : { to: "/$slug/$entity/$key" as const, params: { entity: "Quotations", key: String(q.docEntry) } };
