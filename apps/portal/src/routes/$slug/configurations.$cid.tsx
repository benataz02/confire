import { createFileRoute } from "@tanstack/react-router";
import { BlockPage } from "../../features/quotations/BlockPage.tsx";
import { orpc } from "../../orpc.ts";

// A configured product on a request or a quotation: its configurator. What it belongs to is the block's own
// (blocks.get), never the URL's.
export const Route = createFileRoute("/$slug/configurations/$cid")({
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.blocks.get.queryOptions({ input: { id: params.cid } })),
  component: Page,
});

function Page() {
  const { cid } = Route.useParams();
  return <BlockPage key={cid} id={cid} />;
}
