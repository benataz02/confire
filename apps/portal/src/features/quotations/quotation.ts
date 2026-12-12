type T = (key: string, ...args: string[]) => string;

/** A quotation's number (quotations spec §5.1: a quotation has no name). */
export const quotationTitle = (t: T, q: { DocNum?: unknown }): string => t("PORTAL_QUOTATION_NUM", String(q.DocNum ?? ""));
