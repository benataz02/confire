import { Hono } from "hono";
import { ORPCError } from "@orpc/server";
import { auth, operatorDenial } from "../platform/auth.ts";
import { fileResponse, handle, UUID } from "../files/files.ts";
import { getInvoice, invoicePreview } from "../billing/invoices.ts";
import { readSession } from "./orpc/base.ts";
import { adminUrl } from "../platform/tenant.ts";
import { serve } from "../platform/serve.ts";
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
  routes: adminRoutes(),
  spaDist: "../admin/dist",
  port: 3002,
  origin: adminUrl,
});

/** An invoice's PDF — or its preview before Gipuzkoa receives it — or its signed XML (a download is a
 *  link, so a plain route — files.ts' way), operators only, through the same gate as operatorProcedure. */
function adminRoutes() {
  const app = new Hono();
  app.get("/files/invoices/:file", handle(async (c) => {
    const m = (c.req.param("file") ?? "").match(/^(.+)\.(pdf|xml)$/);
    const id = m?.[1];
    if (!m || !id || !UUID.test(id)) throw new ORPCError("NOT_FOUND");
    const denial = await operatorDenial(await readSession(c.req.raw.headers));
    if (denial) throw new ORPCError(denial === "unauthorized" ? "UNAUTHORIZED" : "FORBIDDEN");
    const inv = await getInvoice(id);
    const name = `Factura-${inv.series}-${inv.number ?? "borrador"}`;
    if (m[2] === "xml") {
      if (!inv.xml) throw new ORPCError("NOT_FOUND");
      return fileResponse({ name: `${name}.xml`, mime: "application/xml", data: Buffer.from(inv.xml) }, "attachment", "private, no-store");
    }
    // Received: the stored PDF. Before that: a preview drawn now (watermarked, no QR), never stored.
    const pdf = await invoicePreview(inv.id);
    return fileResponse({ name: pdf.name, mime: "application/pdf", data: pdf.data }, "attachment", "private, no-store");
  }));
  return app;
}
