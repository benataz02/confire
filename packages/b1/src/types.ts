/** Entity key: a scalar for a single-key set, an object for a composite one. */
export type Key = string | number | Record<string, string | number>;

export type Prefer = "representation" | "no-content";

export type QueryOptions = {
  filter?: string;
  select?: string[];
  orderby?: string;
  top?: number;
  skip?: number;
  expand?: string;
  /** $count=true — the total lands in the same response as `@odata.count`, not a second call. */
  count?: boolean;
  /** Beas' `$inlinecount=allpages`: its total as `@count` beside the page. Beas answers `$count=true`
   *  with the count alone, no rows (both verified on hera's Beas, 2026-12-02). */
  inlineCount?: boolean;
  /** `Prefer: odata.maxpagesize` — rows per page. 0 means "no server paging". */
  maxPageSize?: number;
  /** `$apply` — SAP-side totals (`filter(…)/groupby((…),aggregate(…))`), built by the server's
   *  compileAggregate, never taken from a request. */
  apply?: string;
};

/** $crossjoin as data, not a hand-built string. The only way to filter a document by its lines:
 *  B1's $filter has no lambda operators (see apps/server/src/lifecycle/doc-chain.ts). */
export type CrossJoinSpec = {
  /** e.g. ["Orders", "Orders/DocumentLines"] */
  entities: string[];
  expand: { entity: string; select: string[] }[];
  filter?: string;
  orderby?: string;
  top?: number;
  apply?: string;
  /** `Prefer: odata.maxpagesize`, as for an entity set read */
  maxPageSize?: number;
};

export type B1Response = {
  status: number;
  /** `@odata.etag` off the body when the entity carries one. */
  etag?: string;
  data: unknown;
};

export type B1MetadataParams = {
  /** typically "entityset" */
  scope?: string;
  /** comma-separated, e.g. "labelWithTable,labelWithField" */
  annotation?: string;
  entityset?: string;
  dependency?: boolean;
};

/** One Service Layer call as the agent's `/{b1|beas}/request` takes it. `path` is relative to the
 *  service's base and comes from query.ts (or is a B1 nextLink); the agent allowlists method, path
 *  and headers, and answers a SAP failure as a B1Error rather than a status. */
export type B1Request = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
};
export type B1Requester = (r: B1Request) => Promise<{ status: number; data: unknown }>;

/** The seam. `DirectTransport` is the one implementation: named methods over a B1Requester, which in
 *  production is the tenant's agent (remote.ts). Call sites are written against this and never see a
 *  URL. */
export interface B1Transport {
  /** The company every call through this transport carries (the agent's `X-Confire-Company`): what a
   *  cache entry of its answer is written under. Absent on a transport that names none. */
  readonly companyDb?: string | null;
  readEntitySet(entitySet: string, q?: QueryOptions): Promise<B1Response>;
  readEntity(entitySet: string, key: Key, q?: QueryOptions): Promise<B1Response>;
  createEntity(entitySet: string, data: unknown, o?: { prefer?: Prefer }): Promise<B1Response>;
  /** `replaceCollections`: send `B1S-ReplaceCollectionsOnPatch: true`, so a collection in `data`
   *  (DocumentLines) replaces the stored one. Without it the Service Layer merges lines by LineNum
   *  and keeps every line it was not sent. */
  updateEntity(entitySet: string, key: Key, data: unknown, o?: { etag?: string; replaceCollections?: boolean }): Promise<B1Response>;
  deleteEntity(entitySet: string, key: Key, o?: { etag?: string }): Promise<B1Response>;
  metadata(p?: B1MetadataParams): Promise<string>;
  /** One page per call. There is deliberately no readAll — see packages/b1/README-less note in
   *  the plan: callers loop with a visible page cap. */
  /** `maxPageSize` is re-sent because `Prefer` is per-request: following a nextLink without it
   *  drops the page back to the Service Layer's 20-row default. */
  readNext(nextLink: string, maxPageSize?: number): Promise<B1Response>;
  crossJoin(spec: CrossJoinSpec): Promise<B1Response>;
  /** Runs a stored `SQLQueries` entry, `GET SQLQueries('<code>')/List`; `params` fill its `:name`s. */
  sqlQuery(code: string, o?: { maxPageSize?: number; params?: Record<string, string | number> }): Promise<B1Response>;
  /** A bound document action, `POST Quotations(5)/Close`. The agent allowlists the names. */
  action(entitySet: string, key: Key, name: string): Promise<B1Response>;
}

/** Two methods is all the ported code ever used. */
export type Logger = {
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
};

export const silentLogger: Logger = { info: () => {}, warn: () => {} };

/** Collection envelope helpers — every caller shapes `{ value, @odata.nextLink, @odata.count }`. */
export const rowsOf = (data: unknown): Record<string, unknown>[] => {
  const v = Array.isArray(data) ? data : (data as { value?: unknown } | null)?.value;
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
};

/** Same, but loud: a query that answers with something other than a collection is a modelling
 *  mistake, and silently folding it to zero rows hides it behind an empty value help. */
export const rowsOrThrow = (data: unknown, what: string): Record<string, unknown>[] => {
  const v = Array.isArray(data) ? data : (data as { value?: unknown } | null)?.value;
  if (!Array.isArray(v)) throw new Error(`${what} did not return a row array`);
  return v as Record<string, unknown>[];
};

export const nextLinkOf = (data: unknown): string | undefined => {
  const e = data as Record<string, unknown> | null;
  const v = e?.["@odata.nextLink"] ?? e?.["odata.nextLink"];
  return typeof v === "string" && v ? v : undefined;
};

export const countOf = (data: unknown): number | undefined => {
  const d = data as Record<string, unknown> | null;
  const v = d?.["@odata.count"] ?? d?.["@count"]; // Beas' `$inlinecount` answers "@count": "96"
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** Both live targets a model can name. Beas always has a transport: an agent without Beas answers
 *  503 "not configured", the same way it answers a print it has no layout for. */
export type Connector = {
  b1: B1Transport;
  beas: B1Transport;
  /** The company these transports' calls are built against: decide anything company-bound (which
   *  DocEntry to patch) off this, never off a second read — a call on another company answers 409. */
  companyDb: string | null;
};
