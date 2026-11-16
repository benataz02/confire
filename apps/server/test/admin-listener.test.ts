import { expect, test } from "bun:test";
import staff from "../src/index.ts";
import { adminApp } from "../src/admin/index.ts";
import { makeOperator } from "./harness.ts";

// The admin router lives on the staff process's second listener only (spec 2026-11-16-admin-panel-design.md
// §5.1), behind that listener's own origin guard. Importing index.ts binds nothing: it listens on 3002
// only as the entry point.

test("the admin router answers on its own listener only, and writes only from its own origin", async () => {
  const op = await makeOperator();
  const req = (origin: string) => new Request("http://localhost:3002/api/openapi/workspaces/list", {
    method: "POST", headers: { origin, cookie: op.cookie, "content-type": "application/json" }, body: "{}",
  });
  expect((await adminApp.fetch(req("http://localhost:5190"))).status).toBe(200);
  expect((await adminApp.fetch(req("http://localhost:5173"))).status).toBe(403);
  expect((await staff.fetch(req("http://localhost:5173"), undefined as never)).status).toBe(404);
});
