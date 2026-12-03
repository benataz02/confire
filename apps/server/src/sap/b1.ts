import { ORPCError } from "@orpc/server";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db, configuration, sapConnection } from "@confire/db";
import {
  agentRequester, B1Error, COMPANY_CHANGED, DirectTransport, nextLinkOf, rowsOrThrow,
  type AgentTarget, type B1Transport, type Connector,
} from "@confire/b1";
import { decryptSecret } from "../platform/crypto.ts";
import { cached, forget } from "./sap-cache.ts";
import type { ODataQuery, Val } from "@confire/config-engine";
import { lang, t } from "../platform/i18n/index.ts";

export type { Connector };

/** The tenant's agent, as plain config. One PK select — nothing here is worth caching. Printing
 *  needs this without a transport, so the row->config mapping lives here rather than inline.
 *
 *  The Access service token is one for every tenant (DEPLOY.md §6): the `*.<AGENT_DOMAIN>` Access
 *  application lets it through and nothing else. Unset in dev, where nothing stands in front. */
export async function agentTarget(tenantId: string): Promise<AgentTarget> {
  const [row] = await db.select().from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  if (!row) throw new ORPCError("SERVICE_UNAVAILABLE", { message: t("SAP_NOT_PAIRED") });
  return {
    agentUrl: row.agentUrl,
    secret: decryptSecret(row.secret),
    accessClientId: process.env.CF_ACCESS_CLIENT_ID || null,
    accessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET || null,
    companyDb: row.companyDb,
    // SAP's messages in the request's language; SAP has no Basque, so Basque reads Spanish.
    language: lang() === "en" ? null : "23",
    onCompanyChanged: async (companyDb) => { await adoptCompany(tenantId, companyDb); },
  };
}

/**
 * Follow a company switch made on the SAP server (spec 2026-10-21 §6.2): the agent is the authority
 * on which company it serves, and Confire adopts its answer — from a 409 COMPANY_CHANGED, a health
 * check or a pairing. Once, however many calls hit the 409 together: the `is distinct from` update
 * is what only one of them wins. The winner forgets the tenant's sap_cache, every entry of which
 * refills on its own: the local currency on the next `me`, entity schemas on the next read,
 * masterdata rows through their TTL (no entry = stale).
 *
 * Quotations posted before companies were recorded (dev only — spec A15) get the first company
 * adopted. `portal_settings.leadSeries` is a setting, not a cache: it names a series of the old
 * company and is left for an admin to re-pick.
 */
export async function adoptCompany(tenantId: string, companyDb: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(sapConnection).set({ companyDb })
      .where(and(eq(sapConnection.tenantId, tenantId), sql`${sapConnection.companyDb} is distinct from ${companyDb}`))
      .returning({ tenantId: sapConnection.tenantId });
    if (!row) return false;
    await tx.update(configuration).set({ b1Company: companyDb })
      .where(and(eq(configuration.tenantId, tenantId), isNotNull(configuration.b1DocEntry), isNull(configuration.b1Company)));
    await forget(tenantId, {}, tx);
    return true;
  });
}

/** The tenant's on-prem agent, as a pair of transports. They hold nothing but config, so there is
 *  nothing worth caching. Beas is always built: an agent without it answers 503. */
export async function tenantConnector(tenantId: string): Promise<Connector> {
  const a = await agentTarget(tenantId);
  return {
    b1: new DirectTransport(agentRequester(a, "b1"), a.companyDb ?? null),
    beas: new DirectTransport(agentRequester(a, "beas"), a.companyDb ?? null),
    companyDb: a.companyDb ?? null,
  };
}

/** The company the tenant's SAP reads are in now — for what a page shows. A decision that leads to a
 *  SAP call takes `Connector.companyDb` instead. */
export async function tenantCompany(tenantId: string): Promise<string | null> {
  const [row] = await db.select({ companyDb: sapConnection.companyDb }).from(sapConnection)
    .where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return row?.companyDb ?? null;
}

/** Whether the tenant's agent serves Beas (`sap_connection.beas`, from its /health): the shell shows
 *  Beas' pages only then. */
export async function tenantBeas(tenantId: string): Promise<boolean> {
  const [row] = await db.select({ beas: sapConnection.beas }).from(sapConnection)
    .where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return row?.beas ?? false;
}

/** The project's quotation is in this company: a DocEntry means nothing in another one. */
export const quotationIn = (p: { b1DocEntry: number | null; b1Company: string | null }, companyDb: string | null) =>
  p.b1DocEntry !== null && p.b1Company === companyDb;

/** The tenant's B1 local currency — what every money figure in the app is denominated in.
 *
 *  A `currency` entry in sap_cache: B1 offers no way to change a company's local currency once the
 *  database exists, so one successful read is kept forever and there is no TTL to get wrong. Populated lazily rather than at sign-in, because better-auth has no sign-in
 *  hook and, more to the point, logging in must not depend on the customer's agent being up.
 *
 *  Never throws, for the same reason: `me` calls this on every cold load, and a tenant whose
 *  tunnel is down still has to get its app shell. null just means unsymbolled numbers.
 *
 *  No new transport method: CompanyService_GetAdminInfo is a plain GET directly under the Service
 *  Layer base, which is exactly the URL readEntitySet builds when there are no query options. It
 *  answers with a single object, not a collection, so there is no `rowsOf` here. */
export const tenantCurrency = (tenantId: string) => adminInfo(tenantId, "currency", "LocalCurrency");

/** The SAP company's own name (its administration settings), for the shell. Same read and the same
 *  never-throws as tenantCurrency, but on a clock: an admin can rename the company. */
export const tenantCompanyName = (tenantId: string) => adminInfo(tenantId, "company_name", "CompanyName");

async function adminInfo(tenantId: string, kind: "currency" | "company_name", field: string): Promise<string | null> {
  try {
    return await cached(tenantId, kind, "", async () => {
      const conn = await tenantConnector(tenantId);
      const v = ((await conn.b1.readEntitySet("CompanyService_GetAdminInfo")).data as Record<string, unknown> | null)?.[field];
      if (typeof v !== "string" || !v) throw new Error(`no ${field}`);
      return { company: conn.companyDb, data: v };
    });
  } catch {
    return null;
  }
}

const transportFor = (c: Connector, target: "b1" | "beas"): B1Transport =>
  target === "beas" ? c.beas : c.b1;

/** Map a B1Error to the closest ORPCError. Status + code come off the wire intact, so this is a
 *  lookup rather than a regex over a message. Agent-auth 401 is the exception: it never reached
 *  SAP, so it must not be phrased as a SAP rejection. Anything else is rethrown untouched. */
function toOrpcError(e: unknown): unknown {
  if (e instanceof ORPCError) return e;
  if (!(e instanceof B1Error)) return e;
  const message = e.message;
  switch (true) {
    case e.status === 503: // the agent unreachable, or SAP's own 503: the raw cause is in agentPost's log
      return new ORPCError("SERVICE_UNAVAILABLE", { message: t("SAP_UNREACHABLE") });
    case e.status === 401 && message === "Bad agent secret":
      return new ORPCError("BAD_GATEWAY", {
        message: t("SAP_AGENT_SECRET"),
      });
    case e.code === COMPANY_CHANGED:
      return new ORPCError("CONFLICT", { message });
    case e.code === "AGENT_REFUSED": // the agent's allowlist (apps/agent/allow.go), not SAP
      return new ORPCError("FORBIDDEN", { message });
    case e.status === 401 || e.status === 403:
      return new ORPCError("BAD_GATEWAY", { message: t("SAP_REJECTED", message) });
    case e.status === 404:
      return new ORPCError("NOT_FOUND", { message });
    case e.status === 409 || e.status === 412:
      return new ORPCError("CONFLICT", { message: t("SAP_DOC_CHANGED", message) });
    case e.status === 400:
      return new ORPCError("BAD_REQUEST", { message });
    default:
      return new ORPCError("BAD_GATEWAY", { message });
  }
}

/** Wrap a live-SAP hop so handlers stay one-liners. */
export async function viaB1<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toOrpcError(e);
  }
}

/** Rows per B1 page: the `$top` Confire asks for, and (via packages/b1's pageHeader) the
 *  `Prefer: odata.maxpagesize` that goes with it. The Service Layer's own default is **20**, so
 *  without both a "give me 100" read quietly comes back with 20. `B1_PAGE_SIZE` tunes it per install
 *  — a slow WAN to the agent wants smaller pages, a fast LAN larger ones; unset, 0 or junk is 100.
 *  It is every list and value-help page too, so it is also how many rows one page shows.
 *  ponytail: one size for every tenant; make it a sap_connection column if tenants need different ones. */
export const DEFAULT_PAGE = Math.max(1, Number(process.env.B1_PAGE_SIZE) || 100);

type QueryPage = {
  rows: Record<string, unknown>[];
  /** $skip for the next page; absent = the last page. */
  nextSkip?: number;
};

/** The injected read hop, one page per call. Used by the sync and by the editor's live preview —
 *  never by a resolve. */
export type QueryRunner = (
  target: "b1" | "beas",
  query: ODataQuery,
  columns: string[],
  opts?: { skip?: number; top?: number },
) => Promise<QueryPage>;

/** What a caller wants out of the cache: a page of it, or the rows holding particular values in
 *  one column. One shape rather than three methods, so a test fakes one function. */
export type RowQuery = {
  skip?: number;
  top?: number;
  /** restrict to rows whose `col` holds one of `values` — the off-page binding and price reads */
  col?: string;
  values?: Val[];
  /** a ref's own row filter (LookupRef.where), ANDed with the rest — the value help of a filtered domain */
  where?: { col: string; values: Val[] };
  /** case-insensitive substring over `searchCols` — the value help's search box */
  search?: string;
  searchCols?: string[];
};

/** The production QueryRunner: turns a model's structured query into transport calls.
 *  `$select` is derived here from the source's declared columns — the model never stores one.
 *
 *  One page per call, always. The masterdata sync walks a table by following `nextSkip` and
 *  inserting each page as it lands, so there is no multi-page branch here to hide an unbounded
 *  read behind — see packages/b1's note on why there is no `readAll`. */
const trimmed = (r: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));

export function runnerFor(conn: Connector): QueryRunner {
  return (target, query, columns, opts) =>
    viaB1(async () => {
      const transport = transportFor(conn, target);
      const base = {
        filter: query.filter,
        orderby: query.orderby,
        ...(columns.length ? { select: columns } : {}),
      };

      // The caller may ask for less than a page (the masterdata editor's preview reads five rows);
      // DEFAULT_PAGE stays the ceiling, so `size` can only ever shrink the read.
      const size = Math.min(opts?.top ?? DEFAULT_PAGE, DEFAULT_PAGE);
      if (target === "beas") {
        // Beas pages only with `$top` + `$skip` + `$orderby` together (query.ts has its two refusals)
        // and sends no next link we rely on, so a full page means "there may be more". Without an
        // order it cannot page at all: one read, everything it answers — the sync's old behaviour.
        // Its char columns come back padded ("ACA_ACABADO         "), so strings are trimmed here,
        // for the value helps and the cache alike.
        const res = await transport.readEntitySet(query.entitySet, query.orderby ? { ...base, top: size, skip: opts?.skip ?? 0 } : base);
        const rows = rowsOrThrow(res.data, `Lookup ${target} ${query.entitySet}`).map(trimmed);
        // Unsorted, there is no way to ask for the rest: a cut-short answer would be cached as the
        // whole table and its missing rows priced as "not in the source". Refuse it — the sync's
        // syncError tells the admin to sort the query.
        if (!query.orderby && nextLinkOf(res.data)) throw new Error(t("BEAS_NEEDS_SORT", query.entitySet));
        return { rows, ...(query.orderby && rows.length === size ? { nextSkip: (opts?.skip ?? 0) + size } : {}) };
      }
      // Page size is `Prefer: odata.maxpagesize`, not `$top`: `$top` bounds the whole result set,
      // so B1 stops emitting `@odata.nextLink` once it is exhausted and the value help would page
      // exactly once. `$skip` stays the cursor here — see the note in CLAUDE.md; the entity list
      // uses the nextLink itself, but a value help's cursor must stay a plain offset.
      const res = await transport.readEntitySet(query.entitySet, { ...base, maxPageSize: size, skip: opts?.skip });
      const rows = rowsOrThrow(res.data, `Lookup ${target} ${query.entitySet}`);
      // @odata.nextLink is B1's own "there is more", so paging no longer depends on the page it
      // returned matching the $top we asked for. The cursor stays a plain $skip offset.
      return { rows, ...(nextLinkOf(res.data) ? { nextSkip: (opts?.skip ?? 0) + rows.length } : {}) };
    });
}
