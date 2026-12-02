import { expect, test } from "bun:test";
import { isNotFound } from "@tanstack/react-router";
import { guardRedirect, origins, safeRedirect, siteUrl, slugOf, tenantPath } from "./host.ts";

// Mirrors apps/server/src/platform/tenant.ts (the server re-validates; this is UX and redirect safety).

test("slugOf: the first path segment, when it is one lowercase label and not an app page or route", () => {
  expect(slugOf("/acme")).toBe("acme");
  expect(slugOf("/acme/")).toBe("acme");
  expect(slugOf("/acme/projects/1")).toBe("acme");
  expect(slugOf("/")).toBeNull();
  expect(slugOf("")).toBeNull();
  expect(slugOf("/login")).toBeNull();
  expect(slugOf("/reset-password/x")).toBeNull();
  expect(slugOf("/files/acme/x")).toBeNull();
  expect(slugOf("/assets/index.js")).toBeNull();
  expect(slugOf("/confire-logo.png")).toBeNull();
  expect(slugOf("/ACME/")).toBeNull();
});

test("tenantPath: the path under the slug, `/` for the tenant's home", () => {
  expect(tenantPath("/acme")).toBe("/");
  expect(tenantPath("/acme/")).toBe("/");
  expect(tenantPath("/acme/configurations/1")).toBe("/configurations/1");
});

test("origins: app.<domain> and portal.<domain> from either one; any other host is dev's two ports", () => {
  const prod = { auth: "https://app.confire.ai", portal: "https://portal.confire.ai", admin: "https://admin.confire.ai" };
  expect(origins({ protocol: "https:", hostname: "app.confire.ai" })).toEqual(prod);
  expect(origins({ protocol: "https:", hostname: "portal.confire.ai" })).toEqual(prod);
  expect(origins({ protocol: "http:", hostname: "localhost" })).toEqual({ auth: "http://localhost:5173", portal: "http://localhost:5180", admin: "http://localhost:5190" });
});

test("origins: admin.<domain> knows all three; dev's admin is :5190", () => {
  expect(origins({ protocol: "https:", hostname: "admin.confire.ai" })).toEqual({
    auth: "https://app.confire.ai", portal: "https://portal.confire.ai", admin: "https://admin.confire.ai",
  });
  expect(origins({ protocol: "http:", hostname: "localhost" }).admin).toBe("http://localhost:5190");
});

test("safeRedirect accepts the admin origin, never a look-alike", () => {
  expect(safeRedirect("http://localhost:5190/workspaces/x", { protocol: "http:", hostname: "localhost" })).toBe("http://localhost:5190/workspaces/x");
  const prod = { protocol: "https:", hostname: "app.confire.ai" };
  expect(safeRedirect("https://admin.confire.ai/", prod)).toBe("https://admin.confire.ai/");
  expect(safeRedirect("https://admin.confire.ai.evil.com/", prod)).toBeNull();
});

test("safeRedirect accepts the sign-in host's and the portal's origins, nothing else", () => {
  const dev = { protocol: "http:", hostname: "localhost" };
  const ok = (url: string | undefined, loc = dev) => safeRedirect(url, loc);
  expect(ok("http://localhost:5180/acme/projects?x=1")).toBe("http://localhost:5180/acme/projects?x=1");
  expect(ok("http://localhost:5173/acme/")).toBe("http://localhost:5173/acme/");
  expect(ok("http://localhost:5174/acme/")).toBeNull(); // another port is another origin
  expect(ok("https://localhost:5173/")).toBeNull();
  expect(ok("https://evil.com/?localhost:5173")).toBeNull();
  expect(ok("http://localhost.evil.com:5173/")).toBeNull();
  expect(ok("javascript:alert(1)//localhost:5173")).toBeNull();
  expect(ok("/relative")).toBeNull();
  expect(ok(undefined)).toBeNull();

  const prod = { protocol: "https:", hostname: "app.confire.ai" };
  expect(ok("https://portal.confire.ai/acme/", prod)).toBe("https://portal.confire.ai/acme/");
  expect(ok("https://confire.ai/", prod)).toBeNull(); // the cookie's domain, but not an app
  expect(ok("https://x.confire.ai/", prod)).toBeNull();
});

test("siteUrl: the marketing site on the apex (dev: :4321), English unprefixed, other app languages as the site's /es/ /eu/", () => {
  const app = { protocol: "https:", hostname: "app.confire.ai" };
  expect(siteUrl("/privacy/", "en", app)).toBe("https://confire.ai/privacy/");
  expect(siteUrl("/privacy/", "es", { protocol: "https:", hostname: "portal.confire.ai" })).toBe("https://confire.ai/es/privacy/");
  expect(siteUrl("/", "eu", app)).toBe("https://confire.ai/eu/");
  expect(siteUrl("/cookies/", "de", app)).toBe("https://confire.ai/cookies/"); // a language the site lacks reads English
  expect(siteUrl("/", "en", { protocol: "http:", hostname: "localhost" })).toBe("http://localhost:4321/");
});

test("guardRedirect: a preload never moves the window, it ends in a notFound the router drops", () => {
  const assigned: string[] = [];
  (globalThis as { window?: unknown }).window = { location: { assign: (u: string) => assigned.push(u) } };
  let thrown: unknown;
  try { void guardRedirect("https://x.test/", true); } catch (e) { thrown = e; }
  expect(isNotFound(thrown)).toBe(true);
  expect(assigned).toEqual([]);
  void guardRedirect("https://x.test/", false);
  expect(assigned).toEqual(["https://x.test/"]);
  delete (globalThis as { window?: unknown }).window;
});
