import type { ViewLine } from "@confire/db/schema";
import { editableLines } from "@confire/ui/quotation/lines.ts";

// What the draft page's Save sends (quotations spec §5.2), pure. Everything that guards the write comes from the
// edit's baseline — the read the edits were made on — never from a newer read a refetch brought in meanwhile (the
// page keeps unsaved edits across it): its `updatedAt`. So another user's change since is a CONFLICT, never
// overwritten. A posted quotation is SAP's, saved on its SAP record page.

type Row = Record<string, unknown>;

/** The header fields a draft's form writes: QuotationHeaderZ's (CardName goes with CardCode). Whatever the user's
 *  Write on Quotations says, a draft takes these (quotations.patch needs Read only). */
export const HEADER_FIELDS = ["CardCode", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"] as const;

/** The fields a draft's patch may clear with null (DraftHeaderPatchZ). */
const CLEARABLE = new Set<string>(["CardCode", "DocDate", "DocDueDate", "SalesPersonCode"]);
/** Text fields an empty value is kept for: it is the value. */
const TEXT = new Set<string>(["Comments", "NumAtCard"]);

/** The changed header fields QuotationHeaderZ takes. A cleared customer, date or sales employee is null; another
 *  cleared field is not sent; CardName goes with a new CardCode. */
export function headerPatch(diff: Row, formData: Row): Row {
  const out: Row = {};
  for (const k of HEADER_FIELDS) {
    if (!(k in diff)) continue;
    const v = diff[k];
    if (v === null || v === undefined || (v === "" && !TEXT.has(k))) {
      if (CLEARABLE.has(k)) out[k] = null;
      continue;
    }
    // The value help puts the code's text in the form (useCodeNames' enum); the schema wants a number.
    out[k] = k === "SalesPersonCode" ? Number(v) : v;
  }
  if (typeof out.CardCode === "string" && formData.CardName) out.CardName = formData.CardName;
  return out;
}

/** quotations.patch's input. `baseline` is the record as read when editing started: its `updatedAt` and `lines`. */
export function patchInput(id: string, diff: Row, formData: Row, baseline: Row) {
  const header = headerPatch(diff, formData);
  const lines = formData.lines as ViewLine[];
  return {
    id, ...(Object.keys(header).length ? { header } : {}), ...(lines !== baseline.lines ? { lines: editableLines(lines) } : {}),
    expectUpdatedAt: new Date(String(baseline.updatedAt)),
  };
}
