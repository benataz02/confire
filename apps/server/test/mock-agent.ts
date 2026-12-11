import { db, sapConnection } from "@confire/db";
import { encryptSecret } from "../src/platform/crypto.ts";
import { CHAIN_CODE } from "../src/lifecycle/doc-chain.ts";
import { ORDERED_BEFORE_CODE } from "../src/portal/ordered-before.ts";

// A stand-in for the on-prem agent: its wire (`POST /b1/request` with `{ method, path }`, `/print`,
// `/health`) over a tiny in-memory B1. Real enough to exercise the whole cloud hop — DirectTransport
// over agentPost, the bearer check, the company check, the wire error envelope — without a Service
// Layer. Each request is parsed back into an operation (`/entity-set`, `/create`, …) for `calls`,
// which is what the tests assert on.

export type MockStore = Record<string, Record<string, unknown>[]>;

const OBJ_TYPE: Record<string, string> = { Quotations: "23", Orders: "17", DeliveryNotes: "15", Invoices: "13" };
type Row = Record<string, unknown>;
const linesOf = (d: Row | undefined) => (d?.DocumentLines as Row[] | undefined) ?? [];
const BASE_SET: Record<number, string> = { 17: "Orders", 15: "DeliveryNotes" };

/** doc-chain's stored query (CHAIN_SQL) answered off the store: one row per line with its header. With `roots`
 *  (the query's parameters) only the lines of those quotations and the lines descending from them, as SAP
 *  answers; without, every document's, so a caller's attribution alone has to keep strangers out. */
export function chainSqlRows(store: MockStore, roots?: number[]): Row[] {
  /** The quotation a line descends from, through its base lines — an order line's base is the quotation itself. */
  const rootOf = (set: string, d: Row, l: Row): number | undefined => {
    if (set === "Quotations") return Number(d.DocEntry);
    if (Number(l.BaseType) === 23) return set === "Orders" ? Number(l.BaseEntry) : undefined;
    const base = BASE_SET[Number(l.BaseType)];
    const bd = base ? store[base]?.find((x) => x.DocEntry === l.BaseEntry) : undefined;
    const bl = linesOf(bd).find((x) => x.LineNum === l.BaseLine);
    return bd && bl ? rootOf(base!, bd, bl) : undefined;
  };
  return Object.entries(OBJ_TYPE).flatMap(([set, ObjType]) => (store[set] ?? []).flatMap((d) => linesOf(d)
    .filter((l) => !roots || roots.includes(rootOf(set, d, l) ?? -1))
    .map((l) => ({
      ObjType, DocEntry: d.DocEntry, LineNum: l.LineNum, BaseType: l.BaseType ?? -1, BaseEntry: l.BaseEntry ?? null,
      BaseLine: l.BaseLine ?? null, ShipDate: l.ShipDate ?? null, DocNum: d.DocNum, DocDate: d.DocDate,
      DocStatus: d.DocumentStatus === "bost_Close" ? "C" : "O", CardCode: d.CardCode, DocTotal: d.DocTotal,
      CardName: d.CardName ?? null, SlpCode: d.SalesPersonCode ?? -1, DocCur: d.DocCurrency ?? null,
    }))));
}

/** ordered-before's stored query (ORDERED_BEFORE_SQL) answered off the store, its parameters off the query string:
 *  every line of `card`'s quotations, orders, deliveries and invoices not cancelled and dated from `since`, in
 *  store order (the query has no ORDER BY), whose item (in `store.Items`, by
 *  the Service Layer's names; an item not there passes) is sold, not frozen, and active on `validto` (today) — Valid tNO, or
 *  Valid tYES within ValidFrom/ValidTo. */
function orderedBeforeRows(store: MockStore, p: { card?: string; since?: string; validto?: string }): Row[] {
  const today = p.validto ?? "";
  const items = new Map((store.Items ?? []).map((i) => [i.ItemCode, i]));
  const day = (v: unknown) => String(v ?? "").replace(/-/g, "").slice(0, 8);
  const sellable = (code: unknown) => {
    const i = items.get(code);
    if (!i) return true;
    const active = i.Valid !== "tYES"
      || ((!i.ValidFrom || day(i.ValidFrom) <= today) && (!i.ValidTo || day(i.ValidTo) >= today));
    return i.Frozen !== "tYES" && i.SalesItem !== "tNO" && active;
  };
  return Object.keys(OBJ_TYPE).flatMap((set) => store[set] ?? [])
    .filter((d) => d.CardCode === p.card && d.Cancelled !== "tYES" && day(d.DocDate) >= (p.since ?? ""))
    .flatMap((d) => linesOf(d).filter((l) => sellable(l.ItemCode)).map((l) => ({
      ItemCode: l.ItemCode, Dscription: l.ItemDescription ?? "", Quantity: l.Quantity, DocDate: day(d.DocDate),
    })));
}

/** A stored query's `:name` literal parameters off its `List?card='C1'&…` query string. */
const sqlParams = (qs: string) =>
  Object.fromEntries([...new URLSearchParams(qs)].map(([k, v]) => [k, v.replace(/^'|'$/g, "").replace(/''/g, "'")]));

/** A stored query's `:name` parameters off its `List?q1=7&q2=0` query string — the chain's roots (0 is a free slot). */
const chainRoots = (qs: string) => [...new URLSearchParams(qs)].filter(([k]) => /^q\d+$/.test(k)).map(([, v]) => Number(v)).filter((v) => v > 0);

const SECRET = "test-agent-secret";

export type MockAgent = {
  url: string;
  store: MockStore;
  /** EDMX served by /metadata; set it to make entities.schema work (`beas`: Beas' own) */
  metadata: { xml: string; beas: string };
  /** every {route, body} the cloud sent, in order */
  calls: { route: string; body: Record<string, unknown> }[];
  /** entity sets whose UDFs are "not defined in this company" — filtering on one 400s, as B1 does */
  missingUdf: Set<string>;
  /** the company agent.json names; a call built for another one answers 409 COMPANY_CHANGED */
  company: { db: string };
  /** entity sets (or crossjoin leads) whose `$apply` B1 refuses with a 400; any other `$apply`
   *  answers the fixture rows in `store["<set>#apply"]` (the mock computes no totals) */
  noApply: Set<string>;
  /** GetDefaultReport's answers: `"QUT2|C1"` (a customer's own) before `"QUT2"`; unset → `QUT20001` */
  defaultLayouts: Record<string, string>;
  /** layout codes GetReportLayout calls PLD forms rather than Crystal */
  pldLayouts: Set<string>;
  /** what /health reports as `services.print`: an old agent's entity list, or `{ gateway, crystal }`;
   *  `beas`: whether it serves Beas (its entity sets are `store["beas:<set>"]`, served whole, the filter
   *  ignored — attribution, not the filter, keeps strangers out); `beasDown`: served, but Beas' calls fail */
  health: { print: unknown; beas: boolean; beasDown?: boolean };
  /** the most rows the Service Layer serves a page of an entity list, whatever `maxpagesize` asked */
  limits: { page: number };
  /** routes (`/create`, `/update`) whose next answer is lost: the operation lands, the cloud hears 503 */
  lose: Set<string>;
  /** runs before each B1 operation is applied — e.g. an edit made in the SAP client meanwhile */
  hooks: { before?: (route: string, body: Record<string, any>) => void | Promise<void> };
  stop: () => void;
};

/** `5` → 5, `'C1'` → "C1": the key literal query.ts' buildKeyValue wrote. */
const keyOf = (raw: string): string | number =>
  raw.startsWith("'") ? raw.slice(1, -1).replace(/''/g, "'") : Number(raw);

/** A request path back into the operation the old wire named, and its arguments. */
function operationOf(method: string, path: string, headers: Record<string, string>, data: unknown): { route: string; body: Record<string, any> } {
  const [target = "", qs = ""] = path.split(/\?(.*)/s);
  const params = Object.fromEntries(qs.split("&").filter(Boolean).map((kv) => {
    const at = kv.indexOf("=");
    return [kv.slice(0, at), decodeURIComponent(kv.slice(at + 1))];
  }));
  const query = {
    ...(params.$filter ? { filter: params.$filter } : {}),
    ...(params.$select ? { select: params.$select.split(",") } : {}),
    ...(params.$orderby ? { orderby: params.$orderby } : {}),
    ...(params.$top ? { top: Number(params.$top) } : {}),
    ...(params.$skip ? { skip: Number(params.$skip) } : {}),
    ...(params.$apply ? { apply: params.$apply } : {}),
    ...(params.$inlinecount === "allpages" ? { inlineCount: true } : {}),
    ...(/odata\.maxpagesize=(\d+)/.test(headers.Prefer ?? "") ? { maxPageSize: Number(/odata\.maxpagesize=(\d+)/.exec(headers.Prefer!)![1]) } : {}),
  };
  if (target.startsWith("$metadata")) return { route: "/metadata", body: {} };
  const cj = /^\$crossjoin\((.*)\)$/.exec(target);
  if (cj) return { route: "/cross-join", body: { entities: cj[1]!.split(","), filter: params.$filter, query, target, qs } };
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\((.*)\))?(?:\/([A-Za-z_]+))?$/.exec(target);
  if (!m) return { route: `/unknown ${method} ${target}`, body: {} };
  const [, entitySet, rawKey, action] = m;
  const key = rawKey === undefined ? undefined : keyOf(rawKey);
  // A stored SQL query run: `SQLQueries('<code>')/List`, paged like a collection.
  if (method === "GET" && entitySet === "SQLQueries" && action === "List") return { route: "/sql", body: { entitySet, key, query, target, qs } };
  if (method === "GET") return key === undefined ? { route: "/entity-set", body: { entitySet, query, target, qs } } : { route: "/entity", body: { entitySet, key, query } };
  if (method === "POST" && action) return { route: "/action", body: { entitySet, key, name: action } };
  if (method === "POST") return { route: "/create", body: { entitySet, data, prefer: headers.Prefer } };
  if (method === "PATCH")
    return { route: "/update", body: { entitySet, key, data, etag: headers["If-Match"], replaceCollections: headers["B1S-ReplaceCollectionsOnPatch"] === "true" } };
  return { route: "/delete", body: { entitySet, key, etag: headers["If-Match"] } };
}

/** `Field eq 'value'` and `Field ne <number>` clauses joined by `and` — the only shapes the mock
 *  understands, which is all the dedup check-then-create (and its re-quote variant) and the UDF
 *  install's lookup need. Anything else matches nothing. */
function applyFilter(rows: Record<string, unknown>[], filter: string | undefined): Record<string, unknown>[] {
  if (!filter) return rows;
  // One OR group of `F eq 5`, `F eq 'x'` or `contains(F,'x')` (the CRM's reads): any clause matches.
  if (/ or /.test(filter) || filter.startsWith("contains(") || /^\w+ eq -?\d+$/.test(filter)) {
    const ors = filter.replace(/^\((.*)\)$/s, "$1").split(" or ").map((c) =>
      /^(?:([A-Za-z_]\w*) eq (?:'(.*)'|(-?\d+))|contains\(([A-Za-z_]\w*),\s*'(.*)'\))$/s.exec(c.trim()));
    if (ors.some((m) => !m)) return [];
    return rows.filter((r) => ors.some((m) => m![4] !== undefined
      ? String(r[m![4]] ?? "").toLowerCase().includes(m![5]!.replace(/''/g, "'").toLowerCase())
      : m![2] !== undefined ? String(r[m![1]!] ?? "") === m![2].replace(/''/g, "'") : r[m![1]!] === Number(m![3])));
  }
  const clauses = filter.split(" and ").map((c) => /^([A-Za-z_][A-Za-z0-9_]*) (?:eq '(.*)'|ne (\d+))$/s.exec(c));
  if (clauses.some((m) => !m)) return [];
  return rows.filter((r) => clauses.every((m) => m![2] !== undefined
    ? String(r[m![1]!] ?? "") === m![2].replace(/''/g, "'")
    : r[m![1]!] !== Number(m![3])));
}

/** One page of `rows` as B1 serves it: `Prefer: odata.maxpagesize` (0 = none, default 20) per page,
 *  `$top` over all, and an `@odata.nextLink` (the same query, `$skip` on) while rows remain. */
function page(rows: Record<string, unknown>[], body: Record<string, any>, cap = Infinity) {
  const size = Math.min(body.query?.maxPageSize === 0 ? Infinity : body.query?.maxPageSize ?? 20, cap);
  const skip = body.query?.skip ?? 0;
  const all = rows.slice(0, body.query?.top ?? Infinity);
  const value = all.slice(skip, skip + size);
  const more = skip + value.length < all.length;
  const qs = String(body.qs ?? "").split("&").filter((kv) => kv && !kv.startsWith("$skip=")).concat(`$skip=${skip + value.length}`).join("&");
  return { value, ...(more ? { "@odata.nextLink": `${body.target}?${qs}` } : {}) };
}

export function startMockAgent(store: MockStore = {}): MockAgent {
  const calls: MockAgent["calls"] = [];
  const noApply = new Set<string>();
  const company = { db: "SBODEMO" };
  const missingUdf = new Set<string>();
  const metadata = { xml: "", beas: "" };
  const limits = { page: Infinity };
  const defaultLayouts: Record<string, string> = {};
  const pldLayouts = new Set<string>();
  const health: { print: unknown; beas: boolean; beasDown?: boolean } = { print: ["Quotations"], beas: false };
  const lose = new Set<string>();
  const hooks: MockAgent["hooks"] = {};
  let nextDocEntry = 1;
  let nextEtag = 1000; // clear of any etag a fixture hand-writes

  const fail = (status: number, code: number | null, message: string) =>
    Response.json({ error: { status, code, message } }, { status: status === 401 ? 401 : 502 });

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/health")
        return Response.json({ ok: true, version: "test", companyDb: company.db, services: { b1: true, beas: health.beas, print: health.print } });
      if (req.headers.get("authorization") !== `Bearer ${SECRET}`) return fail(401, null, "Bad agent secret");
      // Before anything touches the store, as the real agent checks before it touches SAP.
      if (req.headers.get("x-confire-company") !== company.db)
        return Response.json({ error: { status: 409, code: "COMPANY_CHANGED", message: `This agent serves ${company.db}`, companyDb: company.db } }, { status: 409 });

      const wire = (await req.json()) as Record<string, any>;
      const { route, body } = pathname === "/print" ? { route: "/print", body: wire }
        : operationOf(wire.method, wire.path, wire.headers ?? {}, wire.body);
      if (pathname === "/beas/request") {
        calls.push({ route: `/beas${route}`, body });
        if (!health.beas) return fail(503, null, "Beas is not set up on this agent");
        if (health.beasDown) return fail(503, null, "Beas did not answer");
        if (route === "/metadata") return Response.json({ status: 200, data: metadata.beas });
        if (route !== "/entity-set") return fail(404, null, `Unknown Beas operation '${route}'`);
        const all = store[`beas:${body.entitySet}`] ?? [];
        return Response.json({ status: 200, data: { ...(body.query?.inlineCount ? { "@count": String(all.length) } : {}), ...page(all, body) } });
      }
      calls.push({ route, body });
      await hooks.before?.(route, body);
      const res = answer(route, body, (store[body.entitySet] ??= []));
      if (!lose.delete(route)) return res;
      return fail(503, null, "The agent's answer was lost");
    },
  });

  function answer(route: string, body: Record<string, any>, rows: Record<string, unknown>[]): Response {
      switch (route) {
        case "/entity-set": {
          const filter: string | undefined = body.query?.filter;
          // B1 answers a filter on a UDF that does not exist in the company with a 400.
          if (filter && missingUdf.has(body.entitySet) && /U_[A-Za-z0-9_]+/.test(filter))
            return fail(400, -1000, `Property '${/U_[A-Za-z0-9_]+/.exec(filter)![0]}' of '${body.entitySet}' is invalid`);
          if (body.query?.apply) {
            if (noApply.has(body.entitySet)) return fail(400, -1000, "Invalid $apply");
            return Response.json({ status: 200, data: page(store[`${body.entitySet}#apply`] ?? [], body) });
          }
          const hits = applyFilter(rows, filter);
          // `$count=true` (page 1 of a counted list): B1 answers the matching total beside the page.
          const counted = String(body.qs ?? "").split("&").includes("$count=true") ? { "@odata.count": hits.length } : {};
          return Response.json({ status: 200, data: { ...counted, ...page(hits, body, limits.page) } });
        }
        case "/create": {
          // The print layout services, as a live B1 answers them (print spec §6).
          if (body.entitySet === "ReportLayoutsService_GetDefaultReport") {
            const { ReportCode, CardCode } = body.data.ReportParams as { ReportCode: string; CardCode?: string };
            const LayoutCode = defaultLayouts[`${ReportCode}|${CardCode}`] ?? defaultLayouts[ReportCode] ?? `${ReportCode}0001`;
            return Response.json({ status: 200, data: { ReportCode, LayoutCode, UserID: null, CardCode: CardCode ?? "-1" } });
          }
          if (body.entitySet === "ReportLayoutsService_GetReportLayout") {
            const code = body.data.ReportLayoutParams.LayoutCode as string;
            return Response.json({ status: 200, data: { LayoutCode: code, Category: pldLayouts.has(code) ? "rlcPLD" : "rlcCrystal" } });
          }
          // A service action (SeriesService_GetDocumentSeries) answers with its fixture rows.
          if (/Service_/.test(body.entitySet)) return Response.json({ status: 200, data: { value: rows } });
          // A business partner sent without a CardCode is numbered, as B1 does from its series.
          if (body.entitySet === "BusinessPartners") {
            const bp = { CardCode: `L${String(nextDocEntry++).padStart(5, "0")}`, ...body.data };
            rows.push(bp);
            return Response.json({ status: 201, data: bp });
          }
          // A new document is open, dated today unless told otherwise, its lines numbered from 0 — as B1 makes it.
          const row = { DocEntry: nextDocEntry, DocNum: 900 + nextDocEntry, DocumentStatus: "bost_Open", DocDate: new Date().toISOString().slice(0, 10), "@odata.etag": `W/"${nextEtag++}"`, ...body.data };
          if (Array.isArray(row.DocumentLines))
            row.DocumentLines = (row.DocumentLines as Record<string, unknown>[]).map((l, i) => ({ LineNum: i, ...l }));
          nextDocEntry++;
          rows.push(row);
          return Response.json({ status: 201, data: row });
        }
        case "/entity": {
          // Key by whichever field the set is actually keyed on. DocEntry for documents, a string
          // key (CardCode, ItemCode) for master data, SalesEmployeeCode for SalesPersons.
          const found = rows.find((r) => r.DocEntry === body.key || r.CardCode === body.key || r.ItemCode === body.key
            || r.SalesEmployeeCode === body.key);
          // The cloud lifts @odata.etag out of the body (DirectTransport).
          return found
            ? Response.json({ status: 200, data: found })
            : fail(404, -2028, "No matching records found");
        }
        case "/update": {
          const found = rows.find((r) => r.DocEntry === body.key);
          if (!found) return fail(404, -2028, "No matching records found");
          // The whole point of If-Match: a stale tag means someone else got there first.
          if (body.etag && body.etag !== found["@odata.etag"])
            return fail(412, -2039, "Precondition failed");
          // Lines merge by LineNum, as B1 does; B1S-ReplaceCollectionsOnPatch also deletes the lines it was not
          // sent, and keeps a `{ LineNum }`-only line as it is. A closed document takes a header change but no new
          // line (probe on hera, 2026-12-08, document-lines-edit spec §4).
          const { DocumentLines: sent, ...rest } = (body.data ?? {}) as Record<string, unknown>;
          if (found.DocumentStatus === "bost_Close" && Array.isArray(sent) && sent.some((l) => (l as Record<string, unknown>).LineNum === undefined))
            return fail(400, -1029, "[OQUT.VatSum] , 'No puede actualizarse campo (ODBC -1029)'");
          Object.assign(found, rest, { "@odata.etag": `W/"${nextEtag++}"` });
          if (Array.isArray(sent)) {
            const stored = Array.isArray(found.DocumentLines) ? found.DocumentLines as Record<string, unknown>[] : [];
            const lines = body.replaceCollections ? stored.filter((x) => (sent as Record<string, unknown>[]).some((l) => l.LineNum === x.LineNum)) : stored;
            for (const l of sent as Record<string, unknown>[]) {
              const at = l.LineNum === undefined ? undefined : lines.find((x) => x.LineNum === l.LineNum);
              // A line sent without a LineNum is added, numbered after the highest kept, as B1 does.
              if (at) Object.assign(at, l);
              else lines.push(l.LineNum === undefined ? { LineNum: Math.max(-1, ...lines.map((x) => Number(x.LineNum))) + 1, ...l } : l);
            }
            found.DocumentLines = lines;
          }
          return Response.json({ status: 204, data: null });
        }
        case "/action": {
          const found = rows.find((r) => r.DocEntry === body.key);
          if (!found) return fail(404, -2028, "No matching records found");
          if (body.name !== "Close") return fail(400, null, `Unknown action '${body.name}'`);
          if (found.DocumentStatus === "bost_Close") return fail(400, -5002, "Document is already closed");
          Object.assign(found, { DocumentStatus: "bost_Close", "@odata.etag": `W/"${nextEtag++}"` });
          return Response.json({ status: 204, data: null });
        }
        case "/cross-join": {
          // Enough to prove the walk wires up: pair each document of the leading entity with each
          // of its own lines, and let the caller's assertions do the rest. The mock does not
          // parse the $filter — the filter's shape is asserted by doc-chain.test.ts, which is
          // pure and does not need a server.
          const [lead] = body.entities as string[];
          if (body.query?.apply) {
            if (noApply.has(lead!)) return fail(400, -1000, "Invalid $apply");
            return Response.json({ status: 200, data: page(store[`${lead}#apply`] ?? [], body) });
          }
          const docs = store[lead!] ?? [];
          const value = docs.flatMap((d) =>
            ((d.DocumentLines as Record<string, unknown>[] | undefined) ?? [{}]).map((l) => ({
              [lead!]: d, [`${lead}/DocumentLines`]: l,
            })));
          // Paged only when asked (a report's fallback read); the doc-chain walk sends `$top` alone.
          return Response.json({ status: 200, data: body.query?.maxPageSize !== undefined ? page(value, body) : { value } });
        }
        case "/sql": {
          // Answers once the query exists (a POST to SQLQueries made it), from `SQLQueries#<code>`.
          if (!rows.some((r) => r.SqlCode === body.key)) return fail(404, -2028, "No matching records found");
          const answer = store[`SQLQueries#${body.key}`] ?? (body.key === CHAIN_CODE ? chainSqlRows(store, chainRoots(body.qs))
            : body.key === ORDERED_BEFORE_CODE ? orderedBeforeRows(store, sqlParams(body.qs))
            : []);
          return Response.json({ status: 200, data: page(answer, body) });
        }
        case "/print": {
          if (!["Quotations", "Orders", "DeliveryNotes", "Invoices"].includes(body.entity))
            return fail(400, null, `No print layout configured for '${body.entity}'`);
          return Response.json({
            // "%PDF-1.4\n" — enough for a caller to prove it decoded the base64 it was given.
            pdf: Buffer.from(`%PDF-1.4\n${body.entity}:${body.docEntry}`).toString("base64"),
            fileName: `${body.entity}-${body.docEntry}.pdf`,
          });
        }
        case "/metadata":
          return Response.json({ status: 200, data: metadata.xml });
        default:
          return fail(404, null, `Unknown operation '${route}'`);
      }
  }

  return {
    url: `http://localhost:${server.port}`,
    store, calls, missingUdf, metadata, company, noApply, defaultLayouts, pldLayouts, health, limits, lose, hooks,
    stop: () => void server.stop(true),
  };
}

/** Point a tenant at the mock agent — the same row pairing writes. */
export async function connectTenant(tenantId: string, agent: MockAgent): Promise<void> {
  const row = { tenantId, agentUrl: agent.url, secret: encryptSecret(SECRET), companyDb: agent.company.db };
  await db.insert(sapConnection).values(row).onConflictDoUpdate({ target: sapConnection.tenantId, set: row });
}
