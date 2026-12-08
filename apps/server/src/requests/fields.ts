import { sql } from "drizzle-orm";
import { request } from "@confire/db";
import { requestStepView } from "@confire/db/lifecycle";
import type { SqlFields } from "../platform/list-sql.ts";

// A request as a list row, staff's and the portal's alike (spec 2026-12-08-requests-design.md): SAP's field names
// for what a quotation also has, `Status` for its own.

const header = (k: string) => sql<string | null>`${request.header}->>${k}`;

export const REQUEST_FIELDS: SqlFields = {
  CardCode: { col: request.cardCode, kind: "string" },
  CardName: { col: request.cardName, kind: "string" },
  SalesPersonCode: { col: request.salesPersonCode, kind: "number" },
  NumAtCard: { col: header("NumAtCard"), kind: "string" },
  DocDate: { col: sql`(${header("DocDate")})::date`, kind: "date" },
  DocDueDate: { col: sql`(${header("DocDueDate")})::date`, kind: "date" },
  Status: { col: request.status, kind: "enum" },
  createdAt: { col: request.createdAt, kind: "date" },
  updatedAt: { col: request.updatedAt, kind: "date" },
};

/** The columns a list reads; `Key` is the request's id. */
export const requestCols = {
  Key: request.id, CardCode: request.cardCode, CardName: request.cardName, SalesPersonCode: request.salesPersonCode,
  NumAtCard: header("NumAtCard"), DocDate: header("DocDate"), DocDueDate: header("DocDueDate"), Status: request.status,
  createdAt: request.createdAt, updatedAt: request.updatedAt,
};

/** A list row with its status as a tag draws it. */
export const withStepView = <R extends { Status: string }>(r: R) => ({ ...r, stepView: requestStepView(r.Status) });
