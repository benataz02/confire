import { formatDate, parseIsoDate } from "@confire/ui/format/format.ts";

// Pure (no UI5): the assistant's cards and their tests read it too.

type T = (key: string, ...args: string[]) => string;
const day = (v: unknown) => {
  const d = typeof v === "string" ? parseIsoDate(v) : null;
  return d ? formatDate(d, "dayMonthYear") : "";
};

/** A quotation's name (spec §5.1: no `name`): its number. */
export const quotationName = (t: T, q: { DocNum?: unknown }): string => t("QUOTATION_TITLE", String(q.DocNum ?? ""));

/** A request's name: "Request" and its date. */
export const requestName = (t: T, r: { DocDate?: unknown }): string => t("REQUEST_TITLE", day(r.DocDate));
