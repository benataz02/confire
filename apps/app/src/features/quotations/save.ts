import type { ViewLine } from "@confire/db/schema";
import { editableLines, lineEdits } from "@confire/ui/quotation/lines.ts";

// What the quotation page's Save sends (quotations spec §5.2, §5.3), pure. Everything that guards the write comes
// from the edit's baseline — the read the edits were made on — never from a newer read a refetch brought in
// meanwhile (the page keeps unsaved edits across it): `updatedAt` for a draft's patch, the ETag and the read
// lines for a reopened quotation's update. So another user's change since is a CONFLICT, never overwritten.

type Row = Record<string, unknown>;

/** The header fields a quotation's form writes: QuotationHeaderZ's (CardName goes with CardCode). Whatever the
 *  user's Write on Quotations says, a draft takes these (quotations.patch needs Read only); a posted
 *  quotation's update takes the same ones. */
export const HEADER_FIELDS = ["CardCode", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"] as const;

/** The fields a draft's patch may clear with null (DraftHeaderPatchZ); a posted quotation's update clears none. */
const CLEARABLE = new Set<string>(["CardCode", "DocDate", "DocDueDate", "SalesPersonCode"]);
/** Text fields an empty value is kept for: it is the value. */
const TEXT = new Set<string>(["Comments", "NumAtCard"]);

/** The changed header fields QuotationHeaderZ takes. A cleared customer, date or sales employee is null on a draft
 *  and not sent on a posted quotation (SAP needs them); CardName goes with a new CardCode. */
export function headerPatch(diff: Row, formData: Row, posted: boolean): Row {
  const out: Row = {};
  for (const k of HEADER_FIELDS) {
    if (!(k in diff)) continue;
    const v = diff[k];
    const empty = v === null || v === undefined || (v === "" && !TEXT.has(k));
    if (empty) {
      if (!posted && CLEARABLE.has(k)) out[k] = null;
      continue;
    }
    // The value help puts the code's text in the form (useCodeNames' enum); the schema wants a number.
    out[k] = k === "SalesPersonCode" ? Number(v) : v;
  }
  if (typeof out.CardCode === "string" && formData.CardName) out.CardName = formData.CardName;
  return out;
}

export type SaveInput =
  | { op: "patch"; input: { id: string; header?: Row; lines?: ReturnType<typeof editableLines>; expectUpdatedAt: Date } }
  | { op: "update"; input: { id: string; commandId: string; etag?: string; header?: Row } & Partial<ReturnType<typeof lineEdits>> };

/** `baseline` is the record as read when editing started: its `updatedAt`, `etag`, `commandId` and `lines` — what the
 *  edits were made on, never a newer read's. */
export function saveInput(q: { id: string; posted: boolean }, diff: Row, formData: Row, baseline: Row): SaveInput {
  const header = headerPatch(diff, formData, q.posted);
  const h = Object.keys(header).length ? { header } : {};
  const lines = formData.lines as ViewLine[];
  if (!q.posted) {
    return {
      op: "patch",
      input: {
        id: q.id, ...h, ...(lines !== baseline.lines ? { lines: editableLines(lines) } : {}),
        expectUpdatedAt: new Date(String(baseline.updatedAt)),
      },
    };
  }
  const e = lineEdits(baseline.lines as ViewLine[], lines);
  return {
    op: "update",
    input: {
      id: q.id, commandId: String(baseline.commandId), ...(typeof baseline.etag === "string" ? { etag: baseline.etag } : {}), ...h,
      ...(e.lines.length ? { lines: e.lines } : {}), ...(e.add.length ? { add: e.add } : {}),
    },
  };
}
