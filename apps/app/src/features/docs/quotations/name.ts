import { formatDate, parseIsoDate } from "@confire/ui/format/format.ts";

// Pure (no UI5): the assistant's cards and their tests read it too.

/** A quotation's name (spec §5.1: no `name`): its number once posted, "Draft" and its date before. */
export function quotationName(t: (key: string, ...args: string[]) => string, q: { DocNum?: unknown; DocDate?: unknown }): string {
  if (q.DocNum != null && q.DocNum !== "") return t("QUOTATION_TITLE", String(q.DocNum));
  const d = typeof q.DocDate === "string" ? parseIsoDate(q.DocDate) : null;
  return t("QUOTATION_DRAFT", d ? formatDate(d, "dayMonthYear") : "");
}
