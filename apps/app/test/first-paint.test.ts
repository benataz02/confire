import { expect, test } from "bun:test";

// The first paint before React (both index.html): the site's ground only on the pages before an
// app, where it meets confire.ai; the app's own shell colour everywhere else, so a reload keeps it.
const run = (app: "app" | "portal", path: string) => {
  const html = require("node:fs").readFileSync(new URL(`../../${app}/index.html`, import.meta.url), "utf8") as string;
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error(`${app}/index.html has no first-paint script`);
  const classes = new Set<string>();
  new Function("location", "document", script)({ pathname: path }, { documentElement: { classList: { add: (c: string) => classes.add(c) } } });
  return classes.has("pre-app");
};

test("the ground paints only before an app", () => {
  for (const p of ["/", "/login", "/signup", "/forgot-password", "/reset-password", "/onboarding", "/oauth/consent", "/oauth/account"]) expect([p, run("app", p)]).toEqual([p, true]);
  for (const p of ["/acme/", "/acme/configurations/1", "/acme/settings"]) expect([p, run("app", p)]).toEqual([p, false]);
  for (const p of ["/acme/accept/x", "/acme/onboarding", "/acme/onboarding/x"]) expect([p, run("portal", p)]).toEqual([p, true]);
  for (const p of ["/acme/", "/acme/projects/1"]) expect([p, run("portal", p)]).toEqual([p, false]);
});
