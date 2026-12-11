import { and, eq, sql, type Column, type SQL } from "drizzle-orm";
import { db, request, type FilterCond } from "@confire/db";
import { compileQuery, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { staffVisible } from "../lifecycle/lifecycle.ts";

// Confire's own data as a report source (reports spec §3.5, no-quotation-table spec §4.4): the portal customers'
// requests — where each stands, its dates, the customer as the request holds it, under SAP's field names, so a report
// filter on CardCode or SalesPersonCode applies to SAP datasets and this one alike. Staff's view of them (a customer's
// draft is not one). SAP's quotations themselves are the `b1` source. Gated by the reader's Read on SAP's Quotations
// (run.ts), as every request procedure.

export const CONFIRE_FIELDS = {
  Requests: {
    Key: { col: request.id, kind: "string" },
    CardCode: { col: request.cardCode, kind: "string" },
    CardName: { col: request.cardName, kind: "string" },
    SalesPersonCode: { col: request.salesPersonCode, kind: "number" },
    NumAtCard: { col: sql<string | null>`${request.header}->>'NumAtCard'`, kind: "string" },
    status: { col: request.status, kind: "enum" },
    statusAt: { col: request.statusAt, kind: "date" },
    quotedAt: { col: request.quotedAt, kind: "date" },
    createdAt: { col: request.createdAt, kind: "date" },
  },
} satisfies Record<string, SqlFields>;
export type ConfireEntity = keyof typeof CONFIRE_FIELDS;

/** At most `cap` rows of the named fields (dates as ISO text, as B1 sends them), and how many match. */
export async function readConfire(
  tenantId: string, entity: string, filter: FilterCond[], select: string[], cap: number,
  orderby: { field: string; dir: "asc" | "desc" }[] = [],
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const fields: SqlFields = CONFIRE_FIELDS[entity as ConfireEntity];
  if (!fields) throw new Error(`${entity} is not a Confire source`);
  const { where, orderBy } = compileQuery(fields, { select: [], filter, orderby });
  const names = (select.length ? select : Object.keys(fields)).filter((n) => fields[n]);
  const cols: Record<string, Column | SQL> = Object.fromEntries(names.map((n) => [n, fields[n]!.col]));
  const rows = await db.select({ ...cols, _total: TOTAL }).from(request)
    .where(and(eq(request.tenantId, tenantId), staffVisible, where))
    .orderBy(...orderBy)
    .limit(cap);
  const total = Number((rows[0] as { _total?: number } | undefined)?._total ?? 0);
  return {
    rows: rows.map(({ _total, ...r }) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))),
    total,
  };
}
