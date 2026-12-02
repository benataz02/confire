// Client-side mirror of apps/server/src/platform/tenant.ts, for both apps. The tenant is the first segment of
// the page's path — `app.confire.ai/<slug>/…`, `portal.confire.ai/<slug>/…` — the `$slug` route param
// of each app's router; a link carries it over from the current params and never names it. Every
// call sends it as `x-tenant`; a file route carries it in its own path. Sign-in is a page of the staff app, the one
// sign-in host. The server re-validates against membership — this is only for UX and redirects.

import getLocale from "@ui5/webcomponents-base/dist/locale/getLocale.js";
import { notFound } from "@tanstack/react-router";

/** Never a slug: the staff SPA's own top-level pages, the server's routes, a few names kept back, the mail names. */
const RESERVED = new Set([
  "login", "signup", "forgot-password", "reset-password", "onboarding",
  "api", "rpc", "files", "assets", "download", "oauth", "mcp",
  "app", "portal", "www", "auth", "admin", "static",
  "notify", "facturacion", "noreply", "no-reply", "postmaster", "abuse", "hostmaster", "webmaster", "security", "mailer-daemon",
]);

export const isReserved = (slug: string) => RESERVED.has(slug);

export const TENANT_HEADER = "x-tenant";

/** What every call to our own server carries: the page's tenant, when it has one, and the UI
 *  language — the server writes its messages in it (apps/server/src/i18n). UI5's language, so the
 *  user menu's choice wins over the browser's own Accept-Language. Read on call, like currentSlug. */
export function callHeaders(): Record<string, string> {
  const slug = currentSlug();
  return { "accept-language": getLocale().getLanguage(), ...(slug ? { [TENANT_HEADER]: slug } : {}) };
}

/** Whether a path segment can name a tenant: what the `$slug` routes accept. */
export const isSlug = (s: string) => /^[a-z0-9-]+$/.test(s) && !RESERVED.has(s);

/** `/acme/configurations/1` → "acme"; `/`, `/login`, `/assets/x.js` → null. */
export function slugOf(pathname: string): string | null {
  const first = pathname.split("/")[1] ?? "";
  return isSlug(first) ? first : null;
}

/** `/acme/configurations/1` → `/configurations/1`: the path inside the tenant, which the shells' nav items name. */
export const tenantPath = (pathname: string) => pathname.replace(/^\/[^/]+/, "") || "/";

/** This page's tenant, or null. `window` is read on call, never at import, so tests can import this. */
export const currentSlug = () => slugOf(window.location.pathname);

/** A hop to another page load: another app, another tenant, or out of the router. Every tenant change
 *  is one — a link never changes `$slug` — so the query cache never holds two tenants' data. Returns a
 *  never-resolving promise so a router beforeLoad halts instead of rendering before the browser
 *  navigates. */
export function hardRedirect(url: string): Promise<never> {
  window.location.assign(url);
  return new Promise<never>(() => {});
}

/** hardRedirect from a router beforeLoad. A hovered link preloads its route, which runs every
 *  beforeLoad on the way (redirects followed), and a hover must never move the window — the click
 *  will. notFound() is what a preload drops silently. */
export function guardRedirect(url: string, preload: boolean): Promise<never> {
  if (preload) throw notFound();
  return hardRedirect(url);
}

type Loc = { protocol: string; hostname: string };

/** The deployment's domain off one of this stack's hosts, or undefined (dev). */
const domainOf = (hostname: string) => /^(?:app|portal|admin)\.(.+)$/.exec(hostname)?.[1];

/** The three origins this stack serves, read off the page's own — the server's DOMAIN rule (tenant.ts),
 *  so a build carries no setting and one image serves any domain: `app.<domain>` (the staff app,
 *  which is the sign-in host), `portal.<domain>` and `admin.<domain>` (Confire's own operators); on
 *  any other host — dev — that host on :5173, :5180 and :5190. */
export function origins(loc: Loc = window.location): { auth: string; portal: string; admin: string } {
  const domain = domainOf(loc.hostname);
  const at = (host: string) => `${loc.protocol}//${host}`;
  return domain
    ? { auth: at(`app.${domain}`), portal: at(`portal.${domain}`), admin: at(`admin.${domain}`) }
    : { auth: at(`${loc.hostname}:5173`), portal: at(`${loc.hostname}:5180`), admin: at(`${loc.hostname}:5190`) };
}

/** A page of the marketing site (apps/site) on the apex — dev's on :4321. English has no prefix and
 *  the site has only en/es/eu, so any other app language links the English page. */
export function siteUrl(path = "/", lang = "en", loc: Loc = window.location): string {
  const domain = domainOf(loc.hostname);
  const origin = domain ? `${loc.protocol}//${domain}` : `${loc.protocol}//${loc.hostname}:4321`;
  return `${origin}${lang === "es" || lang === "eu" ? `/${lang}` : ""}${path}`;
}

/** A page on the sign-in host. */
export const authUrl = (path = "/") => `${origins().auth}${path}`;

/** Sign in, then come back here (or to `redirect`). */
export const loginUrl = (redirect = window.location.href) => authUrl(`/login?${new URLSearchParams({ redirect })}`);

/** A tenant's page in this app. */
export const tenantUrl = (slug: string, path = "/") => `${window.location.origin}/${slug}${path}`;

/**
 * Guard against open redirects: only ever hand back an absolute URL on one of the three origins — the
 * sign-in host sends people to every app. Anything else — unparsable, a relative path, a foreign
 * host, `javascript:` — comes back `null` so callers fall through to a safe default. `redirect=` is
 * only ever produced by the apps themselves as a full `window.location.href`.
 */
export function safeRedirect(url: string | undefined, loc: Loc = window.location): string | null {
  if (!url) return null;
  const { auth, portal, admin } = origins(loc);
  try {
    const origin = new URL(url).origin;
    return origin === auth || origin === portal || origin === admin ? url : null;
  } catch {
    return null;
  }
}
