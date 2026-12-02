import { adminEmails, auth, syncOperators } from "./platform/auth.ts";
import { router } from "./orpc/router.ts";
import { authUrl } from "./platform/tenant.ts";
import { serve } from "./platform/serve.ts";
import { fileRoutes } from "./files/files.ts";
import { agentRoutes } from "./sap/agent-pairing.ts";
import { documentMailRoutes } from "./documents/document-mail.ts";
import { assistantFileRoutes } from "./assistant/files.ts";
import { assistantRoutes } from "./assistant/route.ts";
import { isMcpHost, mcpHost, oauthDiscoveryRoutes } from "./assistant/mcp.ts";
import { adminApp } from "./admin/index.ts";

// The internal app's process (app.<domain>), which also answers the MCP host (mcp.<domain>, mcp.ts) —
// split off first, so a request for it never reaches the staff app. The customer portal is portal/index.ts.
const app = serve({
  auth,
  router,
  title: "Confire staff API",
  routes: fileRoutes("internal").route("/", agentRoutes()).route("/", documentMailRoutes()).route("/", assistantFileRoutes()).route("/", assistantRoutes()).route("/", oauthDiscoveryRoutes()),
  spaDist: "../app/dist",
  port: 3000,
  origin: authUrl,
});

// The admin panel's listener (:3002, admin/index.ts) and its operators (ADMIN_EMAILS, the only way to be
// one), only as the entry point: tests import this file and must not bind a port. `bun --hot` reloads
// both listeners in place.
if (import.meta.main) {
  await syncOperators(adminEmails());
  Bun.serve(adminApp);
}

// The server goes on as Hono's env: the assistant's stream switches its idle timeout off (route.ts).
export default { ...app, fetch: (req: Request, server: Bun.Server<undefined>) => (isMcpHost(req) ? mcpHost.fetch(req) : app.fetch(req, server)) };
