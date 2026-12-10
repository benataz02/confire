import type { RequestLine } from "@confire/db/schema";
import { PORTAL_LINE_FIELDS } from "@confire/db/draft-lines";

// The customer's request and quotation, pure (requests spec 2026-12-08, quotations spec §5.7, configure-lines spec
// §5.8): what each is called, what a seat may do on it, and what Save sends. The server decides each right again;
// these only say which controls to draw.

type T = (key: string, ...args: string[]) => string;

/** A quotation's number (spec §5.1: a quotation has no name). */
export const quotationTitle = (t: T, q: { DocNum?: unknown }): string => t("PORTAL_QUOTATION_NUM", String(q.DocNum ?? ""));

/** A request's name: its reference (mandatory to save and send); "New request" before it has one. */
export const requestTitle = (t: T, r: { NumAtCard?: string | null }): string => r.NumAtCard?.trim() || t("PORTAL_HOME_NEW_REQUEST");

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
export const requestLine = (l: Row): RequestLine =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => PORTAL_LINE_FIELDS.has(k) && v !== null && v !== undefined && v !== "")) as RequestLine;

/** A line Save would be refused for: no item, or no quantity over 0. */
export const lineInvalid = (l: Row) => !String(l.ItemCode ?? "").trim() || !(Number(l.Quantity) > 0);

/** The form's lines as the request stores them: an indicative model's alternative lines are the read's, not its. */
const requestLines = (lines: Row[]) => lines.filter((l) => l.LineType !== "dlt_Alternative").map(requestLine);

/** A new request's first Save (`requests.create`): its reference, comments and lines. */
export const createInput = (formData: Row) => ({
  header: Object.fromEntries(HEADER.map((k) => [k, String(formData[k] ?? "")])),
  lines: requestLines(formData.lines as Row[]),
});

/** What the form writes of a read of its request: the reference, the comments and the lines as stored. */
const written = (r: Row) => JSON.stringify([...HEADER.map((k) => r[k] ?? ""), requestLines((r.lines as Row[] | undefined) ?? [])]);

/**
 * Save on the customer's request (`requests.patch`): the reference and comments it changed, the lines when edited,
 * guarded by the read the edits began on (`baseline.updatedAt`), so a change made since is a CONFLICT and never
 * overwritten. A newer read (`fresh`) that changed nothing the form writes — a configuration saved in the
 * configurator over the form, a recalculation — is the guard instead: that write is no conflict with this one.
 */
export function patchInput(id: string, diff: Row, formData: Row, baseline: Row, fresh?: Row) {
  const header = Object.fromEntries(HEADER.filter((k) => k in diff).map((k) => [k, String(diff[k] ?? "")]));
  const lines = formData.lines as Row[];
  return {
    id,
    ...(Object.keys(header).length ? { header } : {}),
    ...(lines !== baseline.lines ? { lines: requestLines(lines) } : {}),
    expectUpdatedAt: new Date(String((fresh && written(fresh) === written(baseline) ? fresh : baseline).updatedAt)),
  };
}
