import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

// The CRM's pages (CRM spec 2026-11-23 §5.3) exist only where the license has the CRM add-on (demo
// included). Elsewhere a typed URL lands on the workspace's home; the server refuses anyway
// (crmProcedure) — this is UX, not the boundary.
export const Route = createFileRoute("/$slug/crm")({
  beforeLoad: ({ context, params }) => {
    if (!context.me.license.crm) throw redirect({ to: "/$slug", params, replace: true });
  },
  component: Outlet,
});
