// Where a quotation opens, as every SAP record: `/Quotations/<DocEntry>`.
export const quotationLink = (q: { docEntry: number | null | undefined }) =>
  ({ to: "/$slug/$entity/$key" as const, params: { entity: "Quotations", key: String(q.docEntry) } });
