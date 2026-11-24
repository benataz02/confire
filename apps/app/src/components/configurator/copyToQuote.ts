import type { Row } from "@confire/ui/types.ts";

/** ponytail: the server's cap too (configs.createQuote's configIds); raise both together. */
const MAX = 20;

/** Why the Configurations list's Copy to → Quotation is off for these rows, as an i18n key, or null
 *  when it may go. The server checks it all again; this only says it before the click. */
export function copyToQuoteBlock(rows: Row[]): string | null {
  if (!rows.length) return "CONFIG_COPY_SELECT";
  // Quotable = a step staff may quote from (canEdit for staff, the row's own flag). A reopened one still has its
  // quotation (docEntry): it re-quotes from its own page.
  if (rows.some((r) => r.quotable !== true || r.docEntry != null)) return "CONFIG_COPY_DRAFT_ONLY";
  if (rows.some((r) => r.picked !== "yes")) return "CONFIG_COPY_PICK_FIRST";
  const customers = new Set(rows.map((r) => r.cardCode));
  if (customers.size !== 1 || !rows[0]!.cardCode) return "CONFIG_COPY_ONE_CUSTOMER";
  if (rows.length > MAX) return "CONFIG_COPY_MAX";
  return null;
}
