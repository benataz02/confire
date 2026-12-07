import { useEffect, useRef } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { mayDraft } from "../../../features/quotations/quotation.ts";
import { meQuery, orpc } from "../../../orpc.ts";

// New quotation: a private draft at once (its header is the server's: the company, today, the company's sales
// employee), then its page, replacing this URL so Back does not make another. A component, not a loader: a hovered
// link preloads loaders. A viewer starts none.
export const Route = createFileRoute("/$slug/quotations/new")({
  beforeLoad: async ({ context, params }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!mayDraft(me.company?.role)) throw redirect({ to: "/$slug/quotations", params });
  },
  component: NewQuotation,
});

function NewQuotation() {
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const create = useMutation(orpc.quotations.create.mutationOptions({
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      void navigate({ to: "/$slug/quotations/$id", params: { id: r.id }, replace: true });
    },
  }));
  // Once per visit: StrictMode runs the effect twice on one instance, which keeps the ref.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    create.mutate(undefined);
  }, [create]);
  return create.error ? <PageError error={create.error} /> : <ObjectPageSkeleton />;
}
