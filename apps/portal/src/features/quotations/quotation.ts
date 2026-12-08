import type { RequestLine } from "@confire/db/schema";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";
import { formatDate, parseIsoDate } from "@confire/ui/format/format.ts";

// The customer's request and quotation, pure (requests spec 2026-12-08, quotations spec §5.7, configure-lines spec
// §5.8): what each is called, what a seat may do on it, and what Save sends. The server decides each right again;
// these only say which controls to draw.

type T = (key: string, ...args: string[]) => string;

/** A quotation's number (spec §5.1: a quotation has no name). */
export const quotationTitle = (t: T, q: { DocNum?: unknown }): string => t("PORTAL_QUOTATION_NUM", String(q.DocNum ?? ""));

/** "Request" and its date. */
export function requestTitle(t: T, r: { DocDate?: unknown }): string {
  const d = typeof r.DocDate === "string" ? parseIsoDate(r.DocDate) : null;
  return t("PORTAL_REQUEST_TITLE", d ? formatDate(d, "dayMonthYear") : "").trim();
}

/** A seat's role on the portal (me.company.role). */
export type Role = "owner" | "buyer" | "viewer";

/** What the view says the customer side may do: a request's rights (portal requests.get), a quotation's answers
 *  (portal quotations.get). */
type Rights = { canEdit?: boolean; canSubmit?: boolean; canWithdraw?: boolean; moves?: readonly unknown[] };

/**
 * A seat's moves on one request or quotation. Buyers and owners draft and answer; a viewer reads and comments only,
 * so it gets no Add buttons, no Save, no Submit. `edit`: the lines and the reference while the request is its own,
 * not yet sent (`canEdit`); `remove`: that private request too. `answer`: Accept or Decline, on a quotation posted
 * from its request, once quoted (the server's `moves`).
 */
export function rightsOf(role: Role | undefined, v: Rights) {
  const buyer = !!role && role !== "viewer";
  return {
    edit: buyer && !!v.canEdit,
    submit: buyer && !!v.canSubmit,
    withdraw: buyer && !!v.canWithdraw,
    remove: buyer && !!v.canEdit,
    answer: buyer && !!v.moves?.length,
    upload: buyer,
  };
}

/** Whether a seat may start a request (the list's Create, the home's tile). */
export const mayDraft = (role: Role | undefined) => !!role && role !== "viewer";

type Row = Record<string, unknown>;

/** The header fields a customer writes on its own request (PortalHeaderZ). */
const HEADER = ["NumAtCard", "Comments"] as const;

/** A line as the customer's request stores it: the portal's fields alone (RequestLineZ, strict on the server), no
 *  empty one, never a price a read put on it. */
const requestLine = (l: Row): RequestLine =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => PORTAL_LINE_FIELDS.has(k) && v !== null && v !== undefined && v !== "")) as RequestLine;

/** A line Save would be refused for: no item, or no quantity over 0. */
export const lineInvalid = (l: Row) => !String(l.ItemCode ?? "").trim() || !(Number(l.Quantity) > 0);

/**
 * Save on the customer's request (`requests.patch`): the reference and comments it changed, the lines when edited,
 * guarded by the read the edits began on (`baseline.updatedAt`, never a newer refetch's), so a change made since is
 * a CONFLICT and never overwritten.
 */
export function patchInput(id: string, diff: Row, formData: Row, baseline: Row) {
  const header = Object.fromEntries(HEADER.filter((k) => k in diff).map((k) => [k, String(diff[k] ?? "")]));
  const lines = formData.lines as Row[];
  return {
    id,
    ...(Object.keys(header).length ? { header } : {}),
    ...(lines !== baseline.lines ? { lines: lines.filter((l) => l.LineType !== "dlt_Alternative").map(requestLine) } : {}),
    expectUpdatedAt: new Date(String(baseline.updatedAt)),
  };
}
