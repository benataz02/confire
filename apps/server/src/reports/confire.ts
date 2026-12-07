import { and, eq, sql, type Column, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, quotation, user, type FilterCond } from "@confire/db";
import { compileQuery, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { staffVisible } from "../lifecycle/lifecycle.ts";
import { listedIn } from "../lifecycle/lifecycle-sql.ts";
import { tenantCompany } from "../sap/b1.ts";

// Confire's own data as a report source (reports spec §3.5): Confire's side of every quotation — its step and
// dates — with the staff-side list fields it mirrors from SAP under SAP's names (quotations spec §5.1), so a
// report filter on CardCode or SalesPersonCode applies to SAP datasets and this one alike. Configured blocks are
// not a source. Tenant-filtered, the quotations the board lists (listedIn: drafts and sides in the agent's company),
// and an internal read never sees a client's unsent draft. It mirrors SAP's
// Quotations, so it needs the reader's Read on them (validate.ts).

const creator = alias(user, "report_creator");

export const CONFIRE_FIELDS = {
  Quotations: {
    step: { col: quotation.step, kind: "enum" },
    stepAt: { col: quotation.stepAt, kind: "date" },
    channel: { col: sql<string>`case when ${quotation.fromPortal} then 'portal' else 'internal' end`, kind: "enum" },
    DocNum: { col: quotation.docNum, kind: "number" },
    CardCode: { col: quotation.cardCode, kind: "string" },
    CardName: { col: quotation.cardName, kind: "string" },
    SalesPersonCode: { col: quotation.salesPersonCode, kind: "number" },
    DocTotal: { col: sql<number>`${quotation.docTotal}::float8`, kind: "number" },
    DocCurrency: { col: quotation.currency, kind: "string" },
    createdAt: { col: quotation.createdAt, kind: "date" },
    updatedAt: { col: quotation.updatedAt, kind: "date" },
    quotedAt: { col: quotation.quotedAt, kind: "date" },
    createdBy: { col: creator.name, kind: "string" },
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
  const rows = await db.select({ ...cols, _total: TOTAL }).from(quotation)
    .leftJoin(creator, eq(creator.id, quotation.createdBy))
    .where(and(eq(quotation.tenantId, tenantId), staffVisible, listedIn(await tenantCompany(tenantId)), where))
    .orderBy(...orderBy)
    .limit(cap);
  const total = Number((rows[0] as { _total?: number } | undefined)?._total ?? 0);
  return {
    rows: rows.map(({ _total, ...r }) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))),
    total,
  };
}
