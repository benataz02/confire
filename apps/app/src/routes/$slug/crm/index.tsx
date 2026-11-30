import { createFileRoute, redirect } from "@tanstack/react-router";

// `/crm` is the desk: where a caller's day starts.
export const Route = createFileRoute("/$slug/crm/")({
  beforeLoad: ({ params }) => { throw redirect({ to: "/$slug/crm/desk", params, replace: true }); },
});
