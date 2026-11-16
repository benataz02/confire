import { Hono } from "hono";
import { auth } from "../auth.ts";
import { adminUrl } from "../tenant.ts";
import { serve } from "../serve.ts";
import { adminRouter } from "./orpc/router.ts";

// The platform admin panel (admin.<domain>, spec 2026-11-16-admin-panel-design.md §5.1): the staff
// process's second listener, :3002, not a process of its own — the portal is apart so customer traffic
// never shares an event loop with staff, and the panel has one user. It mounts the one Better Auth
// instance (the SPA calls the admin plugin on its own origin) and the admin router, which no other
// listener carries. index.ts starts it.
export const adminApp = serve({
  auth,
  router: adminRouter,
  title: "Confire admin API",
  routes: new Hono(),
  spaDist: "../admin/dist",
  port: 3002,
  origin: adminUrl,
});
