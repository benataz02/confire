import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { COMMON_ERROR_STATUS_MAP, onError, ORPCError, type Router } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { RequestLimitHandlerPlugin } from "@orpc/server/plugins";
import { OpenAPIGenerator } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferenceHandlerPlugin } from "@orpc/openapi/plugins";
import * as Sentry from "@sentry/bun";
import type { auth as Auth } from "./auth.ts";
import { langOf, localizeError, withLang } from "./i18n/index.ts";
import { TENANT_HEADER } from "./tenant.ts";

/** How long Bun keeps an /rpc request open (see the /rpc handler): a bulk SAP post is up to 200 records,
 *  two agent round trips each, so it gets Bun's longest (255 s); a report's live run two minutes. */
export const rpcSeconds = (path: string): number =>
  path === "/rpc/b1/postMany" ? 255 : path === "/rpc/reports/run" ? 120 : 75;

/** The HTTP status an ORPCError answers with: the handlers' default map (v2 dropped `error.status`;
 *  a code missing from the map answers 400). */
export const errorStatus = (e: ORPCError<string, unknown>): number =>
  COMMON_ERROR_STATUS_MAP[e.code as keyof typeof COMMON_ERROR_STATUS_MAP] ?? 400;

const MAX_BODY = 2 * 1024 * 1024;
const OPENAPI_PREFIX = "/api/openapi";

/**
 * One process's HTTP surface: Better Auth on /api/auth, oRPC on /rpc (and as plain HTTP under
 * /api/openapi), the built SPA on everything else. The internal server (index.ts) and the customer
 * portal (portal/index.ts) are the same shape over their own router and SPA — one function, so the
 * body cap cannot drift apart.
 */
export function serve({ auth, router, title, routes, spaDist, port, origin }: {
  auth: typeof Auth;
  router: Router<{ headers: Headers }>;
  /** the OpenAPI document's title */
  title: string;
  /** plain routes: /files/* (files.ts) — uploads past the RPC body cap, downloads as attachments —
   *  and on the staff process the agent's /api/agent/pair and /download (agent-pairing.ts) */
  routes: Hono;
  /** the built SPA. In dev the SPA runs on Vite and proxies /rpc + /api here instead. */
  spaDist: string;
  port: number;
  /** this process's own browser origin (tenant.ts authUrl / portalUrl): the only one that may write */
  origin: string;
}) {
  const app = new Hono();

  // confire.ai (the marketing site, which runs ad scripts after consent) is the same *site* as
  // app.confire.ai, so a SameSite=Lax session cookie rides along on a form POST from it, and a form
  // body needs no CORS preflight: /api/openapi parses one, /files/* takes uploads. So a write
  // carrying a foreign Origin is refused here, before any route. No Origin passes: the agent's
  // pairing call and curl send none, and a browser always sends one on a cross-origin POST.
  // Better Auth checks its own trustedOrigins; /api/demo-request is the apex's own form (portal).
  app.use("*", async (c, next) => {
    const from = c.req.header("origin");
    if (from && from !== origin && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)
      && !c.req.path.startsWith("/api/auth/") && c.req.path !== "/api/demo-request") {
      return c.text("Forbidden origin", 403);
    }
    await next();
  });
  // Every message below is in the language the page shows (i18n/index.ts): the SPAs send theirs as
  // Accept-Language, and anything else gets what its browser asks for.
  app.use("*", (c, next) => withLang(langOf(c.req.header("accept-language")), next));
  // The raw error, before oRPC flattens it into a response that logs nothing. An ORPCError below 500
  // is an answer (UNAUTHORIZED, NOT_FOUND, a validation BAD_REQUEST); anything else is a bug or an
  // outage — B1/agent failures arrive as BAD_GATEWAY/SERVICE_UNAVAILABLE (b1.ts toOrpcError).
  const report = (e: unknown) => {
    if (!(e instanceof ORPCError) || errorStatus(e) >= 500) Sentry.captureException(e);
  };
  // Outermost, so `report` still sees the raw error: oRPC's own English said in the request's language.
  const localize = async <T>({ next }: { next: () => Promise<T> }): Promise<T> => {
    try {
      return await next();
    } catch (e) {
      throw localizeError(e);
    }
  };
  // Streams the body and rejects (PAYLOAD_TOO_LARGE) as soon as the running byte count
  // crosses the cap — before the request body is ever fully buffered/parsed. One per handler.
  const rpc = new RPCHandler(router, {
    plugins: [new RequestLimitHandlerPlugin({ maxBodySize: MAX_BODY })],
    interceptors: [localize, onError(report)],
  });

  // The same procedures as plain HTTP, for people reading or trying the API: `configs.calculate` is
  // POST /api/openapi/configs/calculate with a JSON body, and the docs page (Scalar) is the prefix
  // itself. Same builders, same session cookie + x-tenant, so it reaches nothing /rpc does not.
  // The docs and spec are for signed-in users only; the procedures guard themselves as always.
  // It also parses form bodies, which another origin's <form> could POST: the origin guard above
  // refuses those (a same-site one, from the apex, would arrive signed in).
  // ponytail: router-derived paths and no API keys; a public REST API (curated `openapi({ path })`
  // routes, per-tenant keys) builds on this handler when an outside caller exists.
  const generator = new OpenAPIGenerator();
  const openapi = new OpenAPIHandler(router, {
    plugins: [
      new RequestLimitHandlerPlugin({ maxBodySize: MAX_BODY }),
      new OpenAPIReferenceHandlerPlugin({
        spec: () => generator.generate(router, {
          base: {
            info: { title, version: process.env.SENTRY_RELEASE ?? "dev" },
            servers: [{ url: OPENAPI_PREFIX }],
            components: {
              securitySchemes: {
                session: { type: "apiKey", in: "cookie", name: "better-auth.session_token",
                  description: "Better Auth's session cookie: sign in to the app in this browser." },
                tenant: { type: "apiKey", in: "header", name: TENANT_HEADER,
                  description: "The workspace (staff) or supplier (portal) slug: the page's first path segment." },
              },
            },
            security: [{ session: [], tenant: [] }],
          },
        }),
        allow: async ({ context }) => (await auth.api.getSession({ headers: context.headers })) !== null,
        // The docs page runs on this origin, as the signed-in user: the plugin's default is whatever
        // @scalar/api-reference is newest on the CDN, so pin a version (npm never republishes one).
        // ponytail: CDN-hosted; serve the bundle ourselves (@scalar/api-reference's
        // dist/browser/standalone.js) if a third-party host on this origin ever becomes unacceptable.
        providerScriptUrl: "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.0/dist/browser/standalone.js",
      }),
    ],
    interceptors: [localize, onError(report)],
  });

  // Layer 1 identity — Better Auth owns /api/auth/*.
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

  // oRPC — browser session procedures.
  app.use("/rpc/*", async (c, next) => {
    // Bun closes a request idle for 10 s, but one SAP read through the agent can take longer (the same
    // five-row read: 70 ms, then 15–33 s, measured live) and agentPost waits up to 70 s. 75 s, so a slow
    // SAP answers late or as the agent's own 503, never a socket hang-up; a report's live run is a string
    // of agent round trips: two minutes. The env is the Bun server; `.request()` in tests has none.
    (c.env as { timeout?: (req: Request, seconds: number) => void } | undefined)?.timeout?.(c.req.raw, rpcSeconds(c.req.path));
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: { headers: c.req.raw.headers },
    });
    if (matched) return c.newResponse(response.body, response);
    await next();
  });
  app.use(`${OPENAPI_PREFIX}/*`, async (c, next) => {
    const { matched, response } = await openapi.handle(c.req.raw, {
      prefix: OPENAPI_PREFIX,
      context: { headers: c.req.raw.headers },
    });
    if (matched) return c.newResponse(response.body, response);
    await next();
  });

  app.route("/", routes);

  app.use("/*", serveStatic({ root: spaDist }));
  app.get("/*", serveStatic({ path: `${spaDist}/index.html` }));

  return { port, fetch: app.fetch };
}
