import type { DraftLine, ViewLine } from "@confire/db/schema";

// A draft quotation's lines as its form edits them (quotations spec §5.2), pure. The form holds the lines it read
// (`ViewLine[]`) and edits them in place, a block keeping its name and its read-only lines. Saving turns them
// back into the draft's whole line list (`editableLines`). A posted quotation is SAP's: its lines are edited on
// its SAP document page.

type PlainView = Extract<ViewLine, { kind: "item" | "new" }>;
type PlainDraft = Exclude<DraftLine, { kind: "block" }>;

/** A view line as the draft stores it: a block is its placeholder, whose real lines are never stored. */
function draftOf(l: ViewLine): DraftLine {
  if (l.kind === "block") return { kind: "block", configId: l.configId };
  const price = l.UnitPrice === null ? {} : { UnitPrice: l.UnitPrice };
  if (l.kind === "new") return { kind: "new", ItemDescription: l.ItemDescription, Quantity: l.Quantity, ...(l.code ? { code: l.code } : {}), ...price };
  return { kind: "item", ItemCode: l.ItemCode ?? "", ItemDescription: l.ItemDescription, Quantity: l.Quantity, ...price };
}

/** A draft's lines for `quotations.patch`: every line, blocks as placeholders, in the form's order. */
export const editableLines = (view: ViewLine[]): DraftLine[] => view.map(draftOf);

/** A plain line just added (the app's Add item / Add new item), in the view's shape: not in SAP, not priced
 *  until the server reads it back. */
export const viewLine = (d: PlainDraft): PlainView => ({
  kind: d.kind, lineNum: null, ItemCode: d.kind === "item" ? d.ItemCode : null, ItemDescription: d.ItemDescription,
  Quantity: d.Quantity, UnitPrice: d.UnitPrice ?? null, LineTotal: null, code: d.kind === "new" ? d.code ?? null : null,
});

/** `add` appended, or inserted before position `at`. */
export const withLine = <L>(lines: L[], add: L, at?: number): L[] =>
  at === undefined ? [...lines, add] : [...lines.slice(0, at), add, ...lines.slice(at)];

/** The line at `from` moved to position `to` (clamped): a reorder, never a copy or a loss, so every block
 *  stays exactly once (patchDraft refuses anything else). */
export function moveLine<L>(lines: L[], from: number, to: number): L[] {
  if (from < 0 || from >= lines.length) return lines;
  const next = [...lines];
  const [l] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, l!);
  return next;
}

/** A plain line the form flags (QuotationLines' field errors): a quantity not over 0 (a cleared one is NaN), or a
 *  new item with no description. Save waits until none is left: NaN would reach the server as null. */
export const lineInvalid = (l: ViewLine): boolean => l.kind !== "block"
  && (!(l.Quantity > 0) || (l.kind === "new" && !l.ItemDescription.trim()));
