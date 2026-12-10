import { loadForm } from "@confire/ui/configurator/lines.ts";

// Staff's quotation forms kept in session storage (configure-lines spec §5.2; the store itself is @confire/ui's
// lines.ts, the portal's request form's too): where a stored form lives, and a posted quotation's edit as kept.

type Row = Record<string, unknown>;

/** A posted quotation's edit, kept while the configurator is open over it (document-lines-edit spec §6.3): the form,
 *  the record it started from and that record's ETag, and each configuration's first price in the edit. */
export type StoredEdit = { docEntry: number; docNum: unknown; etag: string; form: Row; baseline: Row; priced: Record<string, string> };

export const isEdit = (r: Row | null): r is StoredEdit & Row => typeof r?.docEntry === "number" && !!r.form && !!r.baseline;

/** Where the create form under `key` lives, inside the workspace: a request's at `/Requests/<id>` (its `requestId`),
 *  on its Quotation tab, where Configure is; else `/Quotations#create`. */
export const formRoute = (key: string, record: Row | null = loadForm(key)): { to: string; hash?: string; search: { form: string; section?: string } } =>
  (typeof record?.requestId === "string"
    ? { to: `/Requests/${record.requestId}`, search: { form: key, section: "document" } }
    : { to: "/Quotations", hash: "create", search: { form: key } });

/** A SAP line as the quotation form holds it: the grid's fields (`keys`) and its LineNum. SAP's other fields stay
 *  SAP's (the update leaves out what a line does not send), and a configuration is sent no field nobody sees. */
export const trimLines = (r: Row, keys: ReadonlySet<string>): Row => ({
  ...r,
  DocumentLines: (Array.isArray(r.DocumentLines) ? (r.DocumentLines as Row[]) : [])
    .map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k === "LineNum" || keys.has(k)))),
});
