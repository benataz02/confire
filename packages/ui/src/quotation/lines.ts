import type { DraftLine, ViewLine } from "@confire/db/schema";

// A quotation's lines as its form edits them (quotations spec §5.2), pure. The form holds the lines it read
// (`ViewLine[]`, a draft and a posted quotation alike) and edits them in place: a SAP line keeps its LineNum,
// a block its name and its read-only lines. Saving turns them back into what the server takes: a draft's whole
// line list (`editableLines`), or a reopened quotation's changes (`lineEdits`).

type PlainView = Extract<ViewLine, { kind: "item" | "new" }>;
type PlainDraft = Exclude<DraftLine, { kind: "block" }>;
/** One SAP line's change on a reopened quotation (`quotations.update`'s `lines`). */
export type LinePatch = { lineNum: number; Quantity?: number; UnitPrice?: number; ItemDescription?: string };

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

/** `add` appended, or inserted before position `at`. On a posted quotation a new line is appended whatever `at`
 *  says: `lineEdits` sends it in `add`, which SAP puts after its own lines. */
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

/**
 * Where a dragged line lands (`moveLine`'s `to`): dropped on row `dst` (a line's index; every row of a block
 * carries its block's), before it or `after`. A block's rows stand for the whole block, so a drop on one lands
 * before or after the block. A `keyboard` move onto the dragged block's own rows, after, is a move one place down:
 * UI5's Ctrl+Down aims at the next row, which for a block's header is its own first line. A mouse drop on its
 * own rows is no move.
 */
export function dropTarget(from: number, dst: number, after: boolean, keyboard = false): number {
  if (keyboard && dst === from && after) return from + 1;
  const at = dst + (after ? 1 : 0);
  return from < at ? at - 1 : at;
}

/** A plain line the form flags (QuotationLines' field errors): a quantity not over 0 (a cleared one is NaN), a new
 *  item with no description, a SAP line's cleared price (an update cannot send "SAP's price again"). Save waits
 *  until none is left: NaN would reach the server as null. */
export const lineInvalid = (l: ViewLine): boolean => l.kind !== "block"
  && (!(l.Quantity > 0) || (l.kind === "new" && !l.ItemDescription.trim()) || (l.lineNum !== null && l.UnitPrice === null));

/**
 * A reopened quotation's changes for `quotations.update`: each SAP line (by LineNum) whose quantity, price or
 * description changed, and the plain lines not yet in SAP, appended. Blocks are not lines here: a block is
 * added (`addBlock`) or removed (`removeBlock`) on its own and rewritten by the update. SAP lines are never
 * dropped or reordered by an update, so the form offers neither for them.
 */
export function lineEdits(read: ViewLine[], edited: ViewLine[]): { lines: LinePatch[]; add: PlainDraft[] } {
  const before = new Map(read.flatMap((l) => (l.kind !== "block" && l.lineNum !== null ? [[l.lineNum, l] as const] : [])));
  const lines: LinePatch[] = [];
  const add: PlainDraft[] = [];
  for (const l of edited) {
    if (l.kind === "block") continue;
    const was = l.lineNum === null ? undefined : before.get(l.lineNum);
    if (!was) {
      add.push(draftOf(l) as PlainDraft);
      continue;
    }
    const p: LinePatch = { lineNum: was.lineNum! };
    if (l.Quantity !== was.Quantity) p.Quantity = l.Quantity;
    // A cleared price is not "SAP's price again" (Update cannot say that): the form flags it, nothing is sent.
    if (l.UnitPrice !== was.UnitPrice && l.UnitPrice !== null) p.UnitPrice = l.UnitPrice;
    if (l.ItemDescription !== was.ItemDescription) p.ItemDescription = l.ItemDescription;
    if (Object.keys(p).length > 1) lines.push(p);
  }
  return { lines, add };
}
