import { useEffect, useRef } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { orpc } from "../../../orpc.ts";
import { t, title } from "../../../head.ts";

// New quotation: a draft at once (dated today, the user's sales employee; the server's createDraft), then its page,
// replacing this URL so Back does not make another. A component, not a loader: a hovered link preloads loaders.
export const Route = createFileRoute("/$slug/quotations/new")({
  head: () => title(t("QUOTATION_NEW")),
  component: NewQuotation,
});

function NewQuotation() {
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const create = useMutation(orpc.quotations.create.mutationOptions({
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      void navigate({ to: "/$slug/quotations/drafts/$id", params: { id: r.id }, replace: true });
    },
  }));
  // Once per visit: StrictMode runs the effect twice on one instance, which keeps the ref.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    create.mutate({});
  }, [create]);
  return create.error ? <PageError error={create.error} /> : <ObjectPageSkeleton />;
}
