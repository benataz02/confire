import { useEffect, useMemo, useState } from "react";
import { createFileRoute, notFound, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageStrip, ToolbarButton } from "@ui5/webcomponents-react";
import { client, orpc, useIsAdmin } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { canRead } from "@confire/db/sap-access";
import { b1Feature, BEAS_PAGES } from "../../features/docs/index.ts";
import { b1Label, localizedB1Feature, useCodeNames } from "../../features/docs/localize.ts";
import { ListReport, ListReportSkeleton } from "@confire/ui/list-report/ListReport.tsx";
import { viewsQuery } from "@confire/ui/views/views.ts";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { useListView } from "@confire/ui/views/useListView.ts";
import { useDetailView } from "@confire/ui/views/useDetailView.ts";
import { useEntityNav } from "@confire/ui/shell/EntityLink.tsx";
import { toast } from "@confire/ui/feedback/toast.ts";
import { errorBox } from "@confire/ui/feedback/confirm.ts";
import { withMail } from "@confire/ui/feedback/mailToast.ts";
import { useNotifyClient } from "../../shell/NotifyClient.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { CopyTo } from "../../features/docs/documents.tsx";
import { QuotationCreate, type CreateSearch } from "../../features/docs/quotations/QuotationCreate.tsx";
import { QuotationsList } from "../../features/docs/quotations/QuotationsList.tsx";
import { InviteNewClientDialog } from "../../features/docs/BpPortal.tsx";
import { t, title } from "../../head.ts";
import type { EntityFeature, ListQuery, Row } from "@confire/ui/types.ts";

// One declared B1 entity's list — or, with the `#create` fragment, its object page in create mode
// (Beas' createModeMatch: `/items#create` is the detail component, `/items` the list), or with
// `#copy`, a copy's draft (`?from=Orders&docs=1,2`, opened by Copy to). Only the declared features
// have a page; any other entity set name goes home.

export const Route = createFileRoute("/$slug/$entity")({
  head: ({ params }) => title(b1Label(params.entity, t)),
  beforeLoad: ({ params, context }) => {
    // Every path under the tenant no other route takes lands here: one that names no SAP set is not found.
    if (!b1Feature(params.entity)) throw notFound();
    // The server refuses the read anyway; this shows the not-found page instead of an error.
    if (!canRead(context.me.sap, params.entity)) throw notFound();
    // Beas' pages only while the agent serves Beas (`me.beas`), as the nav shows them.
    if (BEAS_PAGES.has(params.entity) && !context.me.beas) throw notFound();
  },
  // The list's views alone (Postgres): the metadata and the rows go through the agent to SAP, which a
  // hover never calls. Not awaited, so a click never waits for it.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(viewsQuery(orpc, b1Feature(params.entity)!.list.tableId)),
  // Free-form: a list's URL filters live here too (`?CardCode=C1,C2`); only Copy to's two are typed.
  // The default parser turns `docs=5` into a number, hence String().
  validateSearch: (s: Record<string, unknown>): Record<string, unknown> & { from?: string; docs?: string } => ({
    ...s,
    ...(s.from !== undefined && { from: String(s.from) }),
    ...(s.docs !== undefined && { docs: String(s.docs) }),
  }),
  component: EntityPage,
});

function EntityPage() {
  const { entity } = Route.useParams();
  // Every render, not just in the create branch: a hook behind `#create` broke the hook order on /Quotations ⇄ #create.
  const search: CreateSearch = Route.useSearch();
  const i18n = useI18n();
  // The hash of the location these params are from. The pending one runs ahead of them (Copy to's jump from /Orders to
  // /DeliveryNotes#copy drew Orders' draft for one render); the resolved one lags behind them coming from another
  // route (the configurator's way back to /Quotations#create drew the list, whose URL sync then dropped the form).
  const hash = useRouterState({ select: (s) => [s.location, s.resolvedLocation].find((l) => l?.pathname.endsWith(`/${entity}`))?.hash ?? "" });
  // beforeLoad already checked the English registry. This copy is what the page draws.
  const feature = useMemo(
    () => localizedB1Feature(entity, (key, ...args) => i18n.getText(key, ...args))!,
    [entity, i18n],
  );
  // Quotations: SAP's list with Confire's step, and a create form with Configure on its lines (§5.2).
  if (entity === "Quotations") return hash === "create" ? <QuotationCreate feature={feature} search={search} /> : <QuotationsList />;
  if (hash === "create") return <EntityCreate key={entity} feature={feature} />;
  if (hash === "copy") return <EntityCopy key={entity} feature={feature} />;
  return <EntityList key={entity} feature={feature} />;
}

const NO_QUERY: ListQuery = { select: [], filter: [], orderby: [] };

function EntityList({ feature }: { feature: EntityFeature }) {
  const i18n = useI18n();
  const { entity } = feature;
  const qc = useQueryClient();
  const meta = useFieldConstraints(entity);
  const constraints = useCodeNames(feature, meta.data);
  const [query, setQuery] = useState<ListQuery | null>(null);
  // The cursor is B1's own @odata.nextLink, sealed server-side; page 1 also asks for the count.
  const data = useListView(
    {
      ...orpc.entities.rows.infiniteOptions({
        input: (cursor: string | undefined) => ({ entity, query: query ?? NO_QUERY, ...(cursor ? { cursor } : { count: true }) }),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor,
      }),
      enabled: !!query && !!meta.data,
    },
    { route: `/${entity}`, keyOf: (r) => r[feature.keyField], create: meta.data?.writable ? true : undefined },
  );
  // The server never re-reads $metadata on its own (a UDF added in B1 waits for this button).
  const refresh = useMutation({
    mutationFn: () => client.entities.metadata({ entity, refresh: true }),
    onSuccess: (fresh) => qc.setQueryData(orpc.entities.metadata.queryOptions({ input: { entity } }).queryKey, fresh),
  });
  const [inviting, setInviting] = useState(false);
  // Inviting a client writes a portal invitation (adminProcedure). Opening the partner does not.
  const isAdmin = useIsAdmin();

  if (meta.error) return <PageError error={meta.error} />;
  // The code names too: landing after the rows, they would rebuild every column under the user.
  if (meta.isPending || !constraints) return <ListReportSkeleton />;
  const printable = meta.data.printable;

  return (
    <>
      <ListReport
        feature={feature.list}
        constraints={constraints.fields}
        data={data}
        onQuery={setQuery}
        keyOf={(r) => String(r[feature.keyField] ?? "")}
        readOnly={!meta.data.writable}
        error={refresh.error}
        headerActions={
          <>
            {/* A new client, no CardCode yet (spec §5.1). The invitation itself is admin-only. */}
            {entity === "BusinessPartners" && isAdmin ? (
              <ToolbarButton design="Transparent" icon="paper-plane" text={i18n.getText("ADMIN_INVITE_NEW_CLIENT")} onClick={() => setInviting(true)} />
            ) : null}
            <ToolbarButton design="Transparent" icon="refresh" tooltip={i18n.getText("ADMIN_REFRESH_SAP_FIELDS")} accessibleName={i18n.getText("ADMIN_REFRESH_SAP_FIELDS")}
              disabled={refresh.isPending} onClick={() => refresh.mutate()} />
          </>
        }
        toolbarActions={printable ? ({ rows }) => {
          const docEntry = rows.length === 1 ? Number((rows[0] as Row).DocEntry) : NaN;
          return (
            <>
              {/* Keyed by the selected document: a new selection remounts it, which closes any open
                  preview — PrintActions releases the blob URL in its own
                  cleanup. No single row selected is NaN, which draws it disabled. */}
              <PrintActions key={docEntry} entity={entity} docEntry={docEntry} />
              <CopyTo entity={entity} flows={meta.data.flows} rows={rows as Row[]} />
            </>
          );
        } : undefined}
      />
      {inviting ? <InviteNewClientDialog onClose={() => setInviting(false)} /> : null}
    </>
  );
}

function EntityCreate({ feature }: { feature: EntityFeature }) {
  const i18n = useI18n();
  const open = useEntityNav();
  const route = `/${feature.entity}`;
  const d = useDetailView({ entity: feature.entity, route, isNew: true });
  // Fresh per "Create and new": the epoch is what makes a new, empty record.
  const seed = useMemo(() => feature.detail.createDefaults?.() ?? {}, [feature, d.createEpoch]);
  const constraints = useCodeNames(feature, d.constraints);
  const notifyClient = useNotifyClient(feature.entity);

  if (d.loading || (d.constraints && !constraints)) return <ObjectPageSkeleton />;
  if (d.error || !constraints) return <PageError error={d.error ?? new Error(i18n.getText("ADMIN_NO_METADATA"))} />;
  if (!constraints.writable) return <PageError error={new Error(i18n.getText("ADMIN_READONLY", constraints.label))} />;
  return (
    <ObjectPage key={d.createEpoch} isNew entity={feature.entity} constraints={constraints} data={seed}
      sections={feature.detail.sections} header={feature.detail.header} noMessages={feature.detail.noMessages}
      createControls={notifyClient.control}
      onSave={(diff, o) => d.save(diff, { createAction: o.createAction, notify: notifyClient.notify })} onLeave={() => open(route)}
      breadcrumbs={[{ text: b1Label(feature.entity, (k) => i18n.getText(k)), to: route }]} />
  );
}

const CREATED: Record<string, string> = {
  Orders: "ADMIN_CREATED_ORDER",
  DeliveryNotes: "ADMIN_CREATED_DELIVERY",
  Invoices: "ADMIN_CREATED_INVOICE",
};

/** Copy to's draft: the target document built from its sources, unposted, on the target's own
 *  object page in create mode. The server draws the form (`copyDraft`: only the copy's allowlist is
 *  editable) and Save posts through `copy`, which rebuilds the document from the sources and lays the
 *  changes over it — the browser never sends a line's base. DeliveryNotes and Invoices have no other
 *  create page. In the URL, so a reload rebuilds it. */
function EntityCopy({ feature }: { feature: EntityFeature }) {
  const i18n = useI18n();
  // One Create, not the create-and-new split: a second post of the same draft would copy it twice.
  const ui = useUiI18n();
  const qc = useQueryClient();
  const open = useEntityNav();
  const search = Route.useSearch();
  const input = {
    sourceEntity: search.from ?? "",
    targetEntity: feature.entity,
    docEntries: (search.docs ?? "").split(",").filter(Boolean).map(Number).filter(Number.isInteger),
  };
  // A draft is the sources as they were on opening: a refetch would replace the form under the user.
  const draft = useQuery({ ...orpc.entities.copyDraft.queryOptions({ input }), staleTime: Infinity, refetchOnWindowFocus: false, retry: false });
  const copy = useMutation(orpc.entities.copy.mutationOptions());
  const notifyClient = useNotifyClient(feature.entity);
  const sections = useMemo(
    () => feature.detail.sections.map((s) => (s.table ? { ...s, table: { ...s.table, fixedRows: true } } : s)),
    [feature],
  );
  const back = () => open(`/${input.sourceEntity}`, input.docEntries.length === 1 ? input.docEntries[0] : undefined);
  // A refused draft here is a reload or a link (Copy to checks first): the box, over the source it came from.
  useEffect(() => {
    if (!draft.error) return;
    void errorBox({ title: i18n.getText("ADMIN_COPY_TO"), message: draft.error.message });
    back();
  }, [draft.error]);

  if (draft.isPending || draft.error) return <ObjectPageSkeleton />;
  return (
    <ObjectPage isNew entity={feature.entity} constraints={draft.data.constraints} data={draft.data.draft}
      sections={sections} header={feature.detail.header} noMessages={feature.detail.noMessages} createLabel={ui.getText("UI_CREATE")}
      createControls={notifyClient.control}
      // Configured parts with no item yet: posting makes them items first and puts them on the quotation.
      notice={draft.data.newItems.length ? (
        <MessageStrip design="Information" hideCloseButton>
          {i18n.getText("ADMIN_COPY_NEW_ITEMS", draft.data.newItems.join(", "))}
        </MessageStrip>
      ) : undefined}
      onSave={async (diff) => {
        // The diff holds what changed: header fields, and the lines whole once any was edited or
        // deleted. Lines left alone are all of them (an emptied grid never gets here: lines are required).
        const { DocumentLines, ...header } = diff;
        const lines = Array.isArray(DocumentLines)
          ? (DocumentLines as Row[]).map((l) => ({ baseEntry: Number(l.BaseEntry), baseLine: Number(l.BaseLine), quantity: Number(l.Quantity) }))
          : undefined;
        const r = await copy.mutateAsync({ ...input, header, lines, notify: notifyClient.notify });
        // The sources' lines are closed now; their status in any cached list or record is stale.
        void qc.invalidateQueries({ queryKey: orpc.entities.one.key() });
        void qc.invalidateQueries({ queryKey: orpc.entities.rows.key() });
        const num = String(r.docNum ?? r.docEntry);
        toast(withMail(CREATED[r.entity] ? i18n.getText(CREATED[r.entity]!, num) : `${r.entity} ${num} created`, r.mail,
          (k, ...a) => i18n.getText(k, ...a)));
        open(`/${r.entity}`, r.docEntry);
      }}
      onLeave={back}
      breadcrumbs={[{ text: b1Label(feature.entity, (k) => i18n.getText(k)), to: `/${feature.entity}` }]} />
  );
}
