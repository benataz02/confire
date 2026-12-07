import type { DraftLine } from "@confire/db/schema";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";
import { formatDate, parseIsoDate } from "@confire/ui/format/format.ts";

// The customer's quotation, pure (quotations spec §5.7, configure-lines spec §5.8): what it is called, what a seat may
// do on it, and what Save sends. The server decides each right again; these only say which controls to draw.

type T = (key: string, ...args: string[]) => string;

/** Its number once posted, "Draft" and its date before (spec §5.1: a quotation has no name). */
export function quotationTitle(t: T, q: { DocNum?: unknown; DocDate?: unknown }): string {
  if (q.DocNum != null && q.DocNum !== "") return t("PORTAL_QUOTATION_NUM", String(q.DocNum));
  const d = typeof q.DocDate === "string" ? parseIsoDate(q.DocDate) : null;
  return t("PORTAL_QUOTATION_DRAFT", d ? formatDate(d, "dayMonthYear") : "").trim();
}

/** A seat's role on the portal (me.company.role). */
export type Role = "owner" | "buyer" | "viewer";

/** What the view says the customer side may do (portal quotations.get). */
type Rights = { posted: boolean; canEdit: boolean; canSubmit: boolean; canWithdraw: boolean; moves: readonly unknown[] };

/**
 * A seat's moves on one quotation. Buyers and owners draft and answer; a viewer reads and comments only, so it
 * gets no Add buttons, no Save, no Submit. `edit`: the lines and the reference while the draft is the customer's
 * (`canEdit`: its own, not yet sent). `remove`: that private draft only. `answer`: Accept or Decline, on a quotation
 * it made in the portal once quoted (the server's `moves`).
 */
export function rightsOf(role: Role | undefined, v: Rights) {
  const buyer = !!role && role !== "viewer";
  return {
    edit: buyer && v.canEdit,
    submit: buyer && v.canSubmit,
    withdraw: buyer && v.canWithdraw,
    remove: buyer && !v.posted && v.canEdit,
    answer: buyer && v.moves.length > 0,
    upload: buyer,
  };
}

/** Whether a seat may start a quotation (the list's Create, the home's tile). */
export const mayDraft = (role: Role | undefined) => !!role && role !== "viewer";

type Row = Record<string, unknown>;

/** The header fields a customer writes on its own draft (PortalHeaderZ). */
const HEADER = ["NumAtCard", "Comments"] as const;

/** A line as the customer's draft stores it: the portal's fields alone (DraftLineZ, strict on the server), no
 *  empty one, never a price a read put on it. */
export const draftLine = (l: Row): DraftLine =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => PORTAL_LINE_FIELDS.has(k) && v !== null && v !== undefined && v !== "")) as DraftLine;

/** A line Save would be refused for: no item, or no quantity over 0. */
export const lineInvalid = (l: Row) => !String(l.ItemCode ?? "").trim() || !(Number(l.Quantity) > 0);

/**
 * Save on the customer's draft (`quotations.patch`): the reference and comments it changed, the lines when edited,
 * guarded by the read the edits began on (`baseline.updatedAt`, never a newer refetch's), so a change made since is
 * a CONFLICT and never overwritten.
 */
export function patchInput(id: string, diff: Row, formData: Row, baseline: Row) {
  const header = Object.fromEntries(HEADER.filter((k) => k in diff).map((k) => [k, String(diff[k] ?? "")]));
  const lines = formData.lines as Row[];
  return {
    id,
    ...(Object.keys(header).length ? { header } : {}),
    ...(lines !== baseline.lines ? { lines: lines.filter((l) => l.LineType !== "dlt_Alternative").map(draftLine) } : {}),
    expectUpdatedAt: new Date(String(baseline.updatedAt)),
  };
}
