import { createFileRoute, redirect } from "@tanstack/react-router";

// Requests lived at /projects until 2026-12-04: mail already sent and bell rows stored then
// (notification.path) still point here, so every old path lands on its /requests twin, query kept.
export const Route = createFileRoute("/$slug/projects/$")({
  beforeLoad: ({ params, location }) => {
    throw redirect({ href: `/${params.slug}/requests${params._splat ? `/${params._splat}` : ""}${location.searchStr}`, replace: true });
  },
});
