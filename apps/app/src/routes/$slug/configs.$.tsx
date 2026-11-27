import { createFileRoute, redirect } from "@tanstack/react-router";

// The old /configs/… paths: bell rows stored before the rename, links in mail already sent, recent
// searches. ponytail: kept until those have aged out; delete with a migration rewriting notification.path.
export const Route = createFileRoute("/$slug/configs/$")({
  beforeLoad: ({ params, location }) => {
    throw redirect({ href: location.href.replace(`/${params.slug}/configs`, `/${params.slug}/configurations`), replace: true });
  },
});
