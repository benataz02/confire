import { and, eq, sql, type Column, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, configModel, configuration, user, type FilterCond } from "@confire/db";
import { compileQuery, TOTAL, type SqlFields } from "../platform/list-sql.ts";
import { staffVisible } from "../lifecycle/lifecycle.ts";

// Confire's own data as a report source (reports spec §3.5): configurations, client requests among
// them (`channel` portal). Its own field map, not the configurations list's: a report reads figures
// the list does not show. Tenant-filtered, and an internal read never sees a client's draft.

const creator = alias(user, "report_creator");
const assignee = alias(user, "report_assignee");

export const CONFIRE_FIELDS = {
  Configurations: {
    name: { col: configuration.name, kind: "string" },
    model: { col: configModel.name, kind: "string" },
    customerCode: { col: sql<string>`${configuration.customer}->>'cardCode'`, kind: "string" },
    customerName: { col: sql<string>`${configuration.customer}->>'cardName'`, kind: "string" },
    // ponytail: named for the configurable pipelines (gone 2026-11-29) so saved reports keep running; rename
    //           with the CRM if a report ever needs deal pipelines here.
    pipeline: { col: sql<string>`case when ${configuration.portalCardCode} is null then 'Quotes' else 'Requests' end`, kind: "string" },
    step: { col: configuration.step, kind: "enum" },
    stepAt: { col: configuration.stepAt, kind: "date" },
    channel: { col: sql<string>`case when ${configuration.portalCardCode} is null then 'internal' else 'portal' end`, kind: "enum" },
    createdAt: { col: configuration.createdAt, kind: "date" },
    updatedAt: { col: configuration.updatedAt, kind: "date" },
    quotedAt: { col: configuration.quotedAt, kind: "date" },
    quotedValue: { col: sql<number>`${configuration.quotedValue}::float8`, kind: "number" },
    quotedCost: { col: sql<number>`${configuration.quotedCost}::float8`, kind: "number" },
    margin: { col: configuration.margin, kind: "number" },
    createdBy: { col: creator.name, kind: "string" },
    assignee: { col: assignee.name, kind: "string" },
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
  const rows = await db.select({ ...cols, _total: TOTAL }).from(configuration)
    .innerJoin(configModel, eq(configModel.id, configuration.modelId))
    .leftJoin(creator, eq(creator.id, configuration.createdBy))
    .leftJoin(assignee, eq(assignee.id, configuration.assigneeId))
    .where(and(eq(configuration.tenantId, tenantId), staffVisible, where))
    .orderBy(...orderBy)
    .limit(cap);
  const total = Number((rows[0] as { _total?: number } | undefined)?._total ?? 0);
  return {
    rows: rows.map(({ _total, ...r }) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))),
    total,
  };
}
