import { useMemo } from "react";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { useI18n } from "../../../i18n.ts";
import { canRead } from "@confire/db/sap-access";
import { b1Feature } from "../../../features/b1/index.ts";
import { b1Label, localizedB1Feature, useCodeNames } from "../../../features/b1/localize.ts";
import { t, title } from "../../../head.ts";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { keyOf, useDetailView } from "@confire/ui/views/useDetailView.ts";
import { orpc } from "../../../orpc.ts";

// One record of a declared B1 entity. Editing is offered when the server says the entity is
// writable, on the fields its write allowlist names, and every save carries the ETag read with
// the row — a concurrent change comes back as a conflict instead of a silent overwrite.

export const Route = createFileRoute("/$slug/b1/$entity_/$key")({
  // As configs/$id: the page's own queries (same keys), warmed so the tab names the record the way its
  // header does (DocNum, CardName…) rather than by the route key (DocEntry). Only the title is kept:
  // the router holds loader data for minutes. A failed read stays the page's own error.
  loader: ({ context, params }) => {
    const field = b1Feature(params.entity)?.detail.header.titleField;
    if (!field) return undefined;
    const { queryClient: qc } = context;
    return qc.ensureQueryData(orpc.entities.metadata.queryOptions({ input: { entity: params.entity } }))
      .then((c) => qc.ensureQueryData(orpc.entities.one.queryOptions({ input: { entity: params.entity, key: keyOf(c, params.key) } })))
      .then((r) => ({ title: String(r.row[field] ?? "") || params.key }), () => undefined);
  },
  head: ({ loaderData, params }) => title(loaderData?.title, b1Label(params.entity, t)),
  beforeLoad: ({ params, context }) => {
    // A SAP quotation opens on the Quotations page, by its DocEntry (timeline and document links land here).
    if (params.entity === "Quotations") throw redirect({ to: "/$slug/quotations/sap/$docEntry", params: { slug: params.slug, docEntry: params.key } });
    if (!b1Feature(params.entity)) throw redirect({ to: "/$slug", params });
    // The server refuses the read anyway; this shows the not-found page instead of an error.
    if (!canRead(context.me.sap, params.entity)) throw notFound();
  },
  component: EntityRecord,
});

function EntityRecord() {
  const i18n = useI18n();
  const { entity, key } = Route.useParams();
  const feature = useMemo(
    () => localizedB1Feature(entity, (k, ...args) => i18n.getText(k, ...args))!,
    [entity, i18n],
  );
  const d = useDetailView({ entity, routeKey: key, route: `/b1/${entity}`, recordNavigation: true });
  const constraints = useCodeNames(feature, d.constraints);

  if (d.loading || (d.constraints && !constraints)) return <ObjectPageSkeleton />;
  if (d.error || !constraints || !d.row) return <PageError error={d.error ?? new Error(i18n.getText("ADMIN_NOT_FOUND"))} />;
  return (
    <ObjectPage {...feature.detail.templates} entity={entity} constraints={constraints} data={d.row}
      sections={feature.detail.sections} header={feature.detail.header} noMessages={feature.detail.noMessages}
      // No ETag means B1 gave us nothing to guard the write with; refuse rather than send a blind PATCH.
      editDisabled={!d.etag}
      onSave={d.save} navigation={d.navigation}
      breadcrumbs={[{ text: b1Label(entity, (k) => i18n.getText(k)), to: `/b1/${entity}` }]} />
  );
}
