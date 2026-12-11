import { ORPCError } from "@orpc/server";
import {
  andFilter, coerceKey, countOf, entitySetPath, nextLinkOf, queryString, rowsOf,
  type B1EntitySchema, type B1Transport, type Key, type QueryOptions,
} from "@confire/b1";
import type { AggSpec, ListQuery } from "@confire/db";
import { compileAggregate, compileList } from "./entity-list.ts";
import { decryptSecret, encryptSecret } from "../platform/crypto.ts";
import { viaB1 } from "../sap/b1.ts";
import { t } from "../platform/i18n/index.ts";

// The B1 read bodies, once. entities.* calls these; it does not own the implementation.
//
// The `schema` is a parameter rather than something these functions fetch, so a caller can hand
// compileList a schema it already filtered and the existing rules do the fencing.

/** Joule's list card maximum: a card shows these rows and the model reads no more than that — the
 *  assistant's list tools and b1.read alike. */
export const LIST_CAP = 20;

/** A modelling error from compileList/coerceKey is the caller's mistake, not a server fault. */
export const bad = (e: unknown): never => {
  throw e instanceof ORPCError
    ? e
    : new ORPCError("BAD_REQUEST", { message: e instanceof Error ? e.message : String(e) });
};

/** What a cursor may be replayed as. A sealed nextLink is bound to its tenant, entity set and
 *  list key, so one list's cursor cannot be handed to another. */
export type CursorFence = { tenantId: string; key: string };

/** B1's `@odata.nextLink`, encrypted. The client gets an opaque blob and hands it straight back:
 *  it can neither read the URL nor forge one, so `readNext`'s origin check is no longer the only
 *  thing standing between a browser and an arbitrary Service Layer query. Sealing reuses
 *  crypto.ts's AES-256-GCM — the auth tag is what makes a tampered cursor fail closed. */
const sealCursor = (entity: string, f: CursorFence, nextLink: string | string[]): string =>
  encryptSecret(JSON.stringify([f.tenantId, entity, f.key, nextLink]));

/** A string: B1's nextLink. An array: a split list's links still to read (splitLinks). */
const openCursor = (entity: string, f: CursorFence, cursor: string): string | string[] => {
  let parts: unknown;
  try {
    parts = JSON.parse(decryptSecret(cursor));
  } catch {
    throw new ORPCError("BAD_REQUEST", { message: t("CURSOR_INVALID") });
  }
  const [tenantId, ent, key, link] = parts as [string, string, string, string | string[]];
  const ok = typeof link === "string" || (Array.isArray(link) && link.length > 0 && link.every((l) => typeof l === "string"));
  if (tenantId !== f.tenantId || ent !== entity || key !== f.key || !ok)
    throw new ORPCError("BAD_REQUEST", { message: t("CURSOR_OTHER_LIST") });
  return link;
};

export type RowsArgs = {
  query: ListQuery;
  /** rows per page — `Prefer: odata.maxpagesize`, DEFAULT_PAGE (B1_PAGE_SIZE) */
  pageSize: number;
  /** sealed `@odata.nextLink` from the previous page; absent = first page */
  cursor?: string;
  count?: boolean;
  /** no `$select`: whole rows, collections included. B1 refuses some collections in `$select`
   *  (`ItemPrices`), so a read that wants one asks for the row and projects it afterwards. */
  wholeRows?: boolean;
  /** totals instead of rows: `$apply` over the query's filter (reports spec §3.4); no `$count` */
  aggregate?: AggSpec;
  /** a Beas entity set (BEAS_ENTITIES): compileList's Beas dialect, paged by `$skip` */
  beas?: boolean;
};

/** Beas pads its char columns ("C161      ", an empty one " "), so its rows are trimmed on read. */
const trimmed = (r: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));

/** Beas sends no nextLink: a full page's link with `$skip` moved on is the next one — ours, so the
 *  `$skip` compileList always writes is there to move. A short page is the last. Only page 1 counts,
 *  as B1's nextLink carries no `$count`: `$inlinecount` is a second SQL statement per page. */
const beasNext = (link: string, rows: number, size: number): string | undefined =>
  rows < size ? undefined : link.replace(/([?&]\$skip=)(\d+)/, (_, p: string, n: string) => `${p}${Number(n) + size}`).replace("&$inlinecount=allpages", "");

/**
 * One page of rows for a list query. The query is compiled to OData here — the browser never
 * sends a filter string.
 *
 * `extraFilter` is ANDed onto the *compiled* filter, not onto the query. That is deliberate: a
 * scope clause added after compilation names a field the caller's schema may not even contain,
 * so the caller cannot express, override or observe it through their own query.
 */
export async function readRows(
  b1: B1Transport,
  schema: B1EntitySchema,
  entity: string,
  a: RowsArgs,
  fence: CursorFence,
  extraFilter?: string,
) {
  let res;
  let link: string | undefined;
  let split: string[] | undefined;
  if (a.cursor) {
    // Continuing a list: the next page is wherever B1 said it is. Nothing is recomputed here, so
    // the filter/orderby/fence of page 1 cannot drift from page 2 — the link carries them.
    const c = openCursor(entity, fence, a.cursor);
    if (Array.isArray(c)) split = c;
    else {
      link = c;
      res = await viaB1(() => b1.readNext(c, a.pageSize));
    }
  } else {
    const compile = (query: ListQuery): QueryOptions => {
      const q = compileList(schema, query, { pageSize: a.pageSize, count: a.count, beas: a.beas });
      if (extraFilter) q.filter = andFilter(q.filter, extraFilter);
      if (a.wholeRows) delete q.select;
      return q;
    };
    let q;
    try {
      q = a.aggregate
        ? compileAggregate(schema, a.query.filter, a.aggregate, { pageSize: a.pageSize, extraFilter })
        : compile(a.query);
      // ponytail: B1 rows only. Beas pages by $skip (beasNext) and a total does not split by group.
      if (!a.aggregate && !a.beas && !fits(q)) split = splitLinks(entity, a.query, compile);
    } catch (e) {
      return bad(e);
    }
    if (!split) {
      link = entitySetPath(entity, q);
      res = await viaB1(() => b1.readEntitySet(entity, q));
    }
  }

  // No $select means B1 sends collections too. Drop them so an empty select still answers
  // with scalar fields, which is what a list and b1_read mean by it.
  const drop = !a.wholeRows && !a.query.select.length
    ? new Set(schema.fields.filter((f) => f.kind === "collection").map((f) => f.name))
    : undefined;
  const shape = (data: unknown) => {
    const read = a.beas ? rowsOf(data).map(trimmed) : rowsOf(data);
    return drop?.size ? read.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.has(k)))) : read;
  };

  if (split) {
    // The links in order, each read on from where it stopped, until the page is full: the same rows
    // one request would answer, in the same pages, but ordered within each run only.
    const first = !a.cursor;
    const rest = [...split];
    const rows: Record<string, unknown>[] = [];
    let total = 0;
    while (rest.length && rows.length < a.pageSize) {
      const at = rest.shift()!;
      const r = await viaB1(() => b1.readNext(at, a.pageSize - rows.length));
      rows.push(...shape(r.data));
      total += countOf(r.data) ?? 0;
      const next = nextLinkOf(r.data);
      if (next) rest.unshift(next);
    }
    // A run the full page never reached still counts toward page 1's total: one row each to ask.
    if (first && a.count) {
      for (const at of rest.filter((l) => split.includes(l)))
        total += countOf((await viaB1(() => b1.readNext(at, 1))).data) ?? 0;
    }
    return {
      rows,
      keys: schema.keys,
      total: first && a.count ? total : undefined,
      nextCursor: rest.length ? sealCursor(entity, fence, rest) : undefined,
    };
  }

  const rows = shape(res!.data);
  const next = a.beas ? beasNext(link!, rows.length, a.pageSize) : nextLinkOf(res!.data);
  return {
    rows,
    keys: schema.keys,
    // Only page 1 asks for $count; @odata.count does not ride along on a nextLink page.
    total: countOf(res!.data),
    // B1's own answer to "is there more", sealed. Never a row count we guessed at, and never a
    // URL the browser can read or edit.
    nextCursor: next ? sealCursor(entity, fence, next) : undefined,
  };
}

/** The Service Layer refuses a longer query string: "Query string exceeds the maximum length 2048."
 *  (400, code 207, live B1, 2026-12-11), and the limit is not configurable. The margin is the `$skip` a nextLink adds. */
export const MAX_QUERY = 2000;
const fits = (q: QueryOptions) => queryString(q).length <= MAX_QUERY;

/** A list query too long for one URL, as the first-page links of the same query with its `in` of the
 *  most values cut into consecutive runs that each fit. `in` is an OR of equals, so the runs' rows are
 *  the query's rows, each once (duplicate values dropped). Undefined when there is no `in` to cut: SAP
 *  then refuses it with its own message. A run of one value that still does not fit is sent as is. */
export function splitLinks(entity: string, query: ListQuery, compile: (q: ListQuery) => QueryOptions): string[] | undefined {
  let at = -1;
  query.filter.forEach((c, i) => {
    const n = c.op === "in" && Array.isArray(c.value) ? c.value.length : 0;
    if (n > 1 && n > ((query.filter[at]?.value as unknown[] | undefined)?.length ?? 0)) at = i;
  });
  if (at < 0) return undefined;
  const values = [...new Set(query.filter[at]!.value as (string | number | boolean)[])];
  const run = (v: typeof values) => compile({ ...query, filter: query.filter.map((c, i) => (i === at ? { ...c, value: v } : c)) });
  const links: string[] = [];
  let cur: typeof values = [];
  for (const v of values) {
    if (cur.length && !fits(run([...cur, v]))) {
      links.push(entitySetPath(entity, run(cur)));
      cur = [];
    }
    cur.push(v);
  }
  links.push(entitySetPath(entity, run(cur)));
  return links;
}

/** One row, with its ETag — which is what makes an edit safe. The schema decides string
 *  vs integer quoting: a digit-looking ItemCode is not an Int32 key. */
export async function readOne(b1: B1Transport, schema: B1EntitySchema, entity: string, raw: Key, beas?: boolean) {
  let key: Key;
  try {
    key = coerceKey(schema, raw);
  } catch (e) {
    return bad(e);
  }
  const res = await viaB1(() => b1.readEntity(entity, key));
  // Beas wraps its one row in `value` (`Reclamation(116)` → `{ value: { id: 116, … } }`) and sends no ETag.
  if (beas) return { row: trimmed((res.data as { value: Record<string, unknown> }).value), etag: null };
  return { row: res.data as Record<string, unknown>, etag: res.etag ?? null };
}
