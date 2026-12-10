// Pure (no UI5): the assistant's cards and their tests read it too.

type T = (key: string, ...args: string[]) => string;

/** A quotation's name (spec §5.1: no `name`): its number. */
export const quotationName = (t: T, q: { DocNum?: unknown }): string => t("QUOTATION_TITLE", String(q.DocNum ?? ""));

/** A request's name: the customer's reference (mandatory to save); "New request" before it has one. */
export const requestName = (t: T, r: { NumAtCard?: string | null }): string => r.NumAtCard?.trim() || t("REQUEST_NEW");
