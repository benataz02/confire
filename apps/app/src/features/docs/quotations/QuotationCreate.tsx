import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ToolbarButton } from "@ui5/webcomponents-react";
import type { DocLine } from "@confire/db/schema";
import { engineRows, pickOf, priceLines, regularOf } from "@confire/db/draft-lines";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord, type ObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
import type { PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { errorBox } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { withMail } from "@confire/ui/feedback/mailToast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { ConfigOverlay, Configure, useConfigOverlay, type ConfigureApi } from "@confire/ui/configurator/Configure.tsx";
import { configIds, dropForm, loadForm, saveForm, staleConfigs } from "@confire/ui/configurator/lines.ts";
import type { EntityFeature, Row } from "@confire/ui/types.ts";
import { client, meQuery, orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { useNotifyClient } from "../../../shell/NotifyClient.tsx";
import { b1Label, useCodeNames } from "../localize.ts";
import { useDeclineRequest } from "../../requests/requests.tsx";
import { quotationsFeature, RequestComposer } from "./quotations.tsx";
import { formRoute } from "./form.ts";

// New quotation (configure-lines spec §5.2–§5.4, §5.6): SAP's create form for Quotations, held in the browser until
// Save posts it (`quotations.post`, its key the command id). Its lines grid is documents.tsx's; Configure, on its
// toolbar, configures the lines picked. Each configured line's price is its configuration's (`priceLines` over the
// configuration's view): whenever the form's lines differ from a configuration's copy, it is sent them first
// (`configs.calculate`), one call in flight per configuration. The configurator is drawn over the form (Configure.tsx,
// `&config=<id>`), the form kept in session storage under its key (`?form=<key>`, also the post's command id): back on
// the form, only what the configuration changed (its lines' prices) moves.
//
// Seeded, first match: the stored form (`?form`), a portal customer's request (`/Requests/<id>`, its `request`), a
// SAP quotation to duplicate (`?duplicate`), else the create defaults with `?CardCode` (a CRM deal's, with `?deal`).

export type CreateSearch = { form?: unknown; request?: unknown; duplicate?: unknown; CardCode?: unknown; deal?: unknown; config?: unknown };

// The configurator's own chunk (its route's), loaded on the first Configure.
export const ConfigProcessPage = lazy(() => import("../../configurator/ConfigProcessPage.tsx").then((m) => ({ default: m.ConfigProcessPage })));
/** Configure's procedures, staff's. */
export const STAFF_CONFIGURE: ConfigureApi = {
  models: () => client.configs.models(),
  create: (i) => client.configs.create(i),
  calculate: (i) => client.configs.calculate(i),
};

const HEADER_KEYS = ["CardCode", "CardName", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"];
// A customer's request is quoted to the company that drafted it (post.ts refuses another CardCode).
const REQUEST_LOCKED = ["CardCode"];
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
/** A value the post sends: nothing empty (SAP's own default stands), nothing the grid keeps for itself. */
const kept = ([k, v]: [string, unknown]) => !k.startsWith("#") && v !== null && v !== undefined && v !== "";
export const linesOf = (r: Row) => (Array.isArray(r.DocumentLines) ? (r.DocumentLines as DocLine[]) : []);

export function QuotationCreate({ feature: base, search }: { feature: EntityFeature; search: CreateSearch }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  // The search the form was opened with: what the URL gains later (its key, the configurator) never seeds it again,
  // which would reload the form.
  const [first] = useState(search);
  const [key] = useState(() => str(first.form) ?? crypto.randomUUID());
  const [restored] = useState(() => loadForm(key));
  const requestId = str(first.request);
  const duplicate = Number(first.duplicate);
  const request = useQuery({
    ...orpc.requests.get.queryOptions({ input: { id: requestId ?? "" } }),
    enabled: !restored && !!requestId, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  // A duplicate copies the quotation's configurations: read once, the form then kept under its key.
  const copy = useQuery({
    ...orpc.quotations.duplicate.queryOptions({ input: { docEntry: duplicate } }),
    enabled: !restored && !requestId && Number.isInteger(duplicate) && duplicate > 0,
    staleTime: Infinity, gcTime: Infinity, refetchOnWindowFocus: false, retry: false,
  });
  const meta = useFieldConstraints("Quotations");
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  const constraints = useCodeNames(feature, meta.data);

  const seed = useMemo<Row | undefined>(() => {
    if (restored) return restored;
    if (requestId) {
      const v = request.data;
      return v && { ...v.header, DocumentLines: v.lines, requestId: v.id, canDecline: v.canDecline };
    }
    if (Number.isInteger(duplicate) && duplicate > 0) return copy.data && { ...copy.data.header, DocumentLines: copy.data.lines };
    return {
      ...base.detail.createDefaults?.(), DocumentLines: [],
      ...(str(first.CardCode) ? { CardCode: str(first.CardCode) } : {}), ...(str(first.deal) ? { dealId: str(first.deal) } : {}),
    };
  }, [restored, requestId, request.data, duplicate, copy.data, base, first]);

  // The URL names the form's key, so Back from the configurator (which stores the form) or a reload finds it. A seed
  // read from the server is kept at once: a reload neither reads nor copies again. The other params stay: the seed
  // is made from them, and a new seed would reload the form.
  useEffect(() => {
    if (!seed || restored) return;
    const fetched = !!requestId || !!copy.data;
    if (!fetched && str(first.form)) return;
    if (fetched) saveForm(key, seed);
    const r = formRoute(key, seed);
    void navigate({ ...r, to: `/$slug${r.to}`, search: (prev: Record<string, unknown>) => ({ ...prev, form: key }), replace: true, ignoreBlocker: true });
  }, [seed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (meta.isPending || (meta.data && !constraints) || (!seed && (request.isPending || copy.isPending))) return <ObjectPageSkeleton />;
  const error = meta.error ?? request.error ?? copy.error;
  if (error || !constraints || !seed) return <PageError error={error ?? new Error(text("ADMIN_NOT_FOUND"))} />;
  if (!constraints.writable) return <PageError error={new Error(text("ADMIN_READONLY", constraints.label))} />;
  return <CreateForm formKey={key} feature={feature} constraints={constraints} seed={seed} config={str(search.config)} />;
}

function CreateForm({ formKey, feature, constraints, seed, config }: {
  formKey: string; feature: EntityFeature; constraints: NonNullable<ReturnType<typeof useCodeNames>>; seed: Row;
  /** the configuration open over the form */
  config?: string;
}) {
  const i18n = useI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const notifyClient = useNotifyClient("Quotations");
  const me = useQuery(meQuery).data;
  const configurator = !!me?.license?.configurator;
  const decline = useDeclineRequest();
  const requestId = str(seed.requestId);

  const record = useObjectRecord({
    data: seed, sections: feature.detail.sections, constraints, isNew: true,
    ...(requestId ? { lockedFields: REQUEST_LOCKED } : {}),
    onSave: async (_diff, { formData }) => {
      const header = Object.fromEntries(Object.entries(formData).filter(([k, v]) => HEADER_KEYS.includes(k) && kept([k, v])));
      const lines = linesOf(formData).map((l) => Object.fromEntries(Object.entries(l).filter(kept)) as DocLine);
      const r = await client.quotations.post({
        commandId: formKey, header, lines,
        ...(requestId ? { requestId } : {}), ...(str(formData.dealId) ? { dealId: str(formData.dealId) } : {}),
        ...(notifyClient.notify === undefined ? {} : { notify: notifyClient.notify }),
      });
      dropForm(formKey);
      toast(withMail(text("QUOTATION_POSTED", String(r.docNum ?? r.docEntry)), r.mail, text));
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      void qc.invalidateQueries({ queryKey: orpc.requests.key() });
      void qc.invalidateQueries({ queryKey: orpc.entities.rows.key() });
      void navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(r.docEntry) }, ignoreBlocker: true });
    },
    onLeave: () => { dropForm(formKey); void navigate({ to: `/$slug/${requestId ? "Requests" : "Quotations"}` }); },
    // The same form with or without its configurator over it: its key in the URL says so, its pathname cannot.
    sameRecord: (c, n) => c.pathname === n.pathname && n.search.form === formKey,
  });
  // A configured line left without a price says why: Save to SAP would be refused for it.
  const linesLabel = feature.detail.sections.find((x) => x.id === "lines")?.label ?? "";
  const messages: PageMessage[] = usePricedLines(record).map((u) => ({
    id: `unpriced:${u.line}`, type: "Critical", group: linesLabel, section: "lines",
    text: text("QUOTATION_LINE_NO_PRICE", u.line),
    detail: u.candidates > 1 ? text("QUOTATION_PICK_DESIGN", u.candidates) : text("QUOTATION_NOT_PRICED"),
  }));

  const overlay = useConfigOverlay({ formKey, config, formData: record.formData, store: (next) => saveForm(formKey, next) });
  const back = { text: requestId ? text("NAV_REQUESTS") : text("ADMIN_NEW_QUOTATION"), ...formRoute(formKey, record.formData), onPress: overlay.close };

  return (
    <ConfigOverlay config={config} page={(id) => (
      <Suspense fallback={<ObjectPageSkeleton />}><ConfigProcessPage id={id} back={back} /></Suspense>
    )}>
    <ObjectPage record={record} entity="Quotations" sections={feature.detail.sections}
      // A request's conversation and the quotation made from it: tabs, the timeline first, its comment box the footer
      // there (Save to SAP is the quotation's); the quotation's SAP user-defined fields (useObjectRecord's auto `udf`
      // section) in its tab.
      {...(requestId ? {
        mode: "tabs" as const,
        groups: [{ id: "document", label: text("QUOTATION_SECTION_DOCUMENT"), sections: ["general", "lines", "udf"] }],
        tabFooters: { timeline: <RequestComposer id={requestId} /> },
      } : {})}
      header={{
        ...feature.detail.header,
        actions: () => requestId && seed.canDecline === true ? (
          <ToolbarButton design="Transparent" icon="decline" disabled={decline.pending}
            onClick={() => void decline.run(requestId).then((declined) => {
              if (!declined) return;
              dropForm(formKey);
              void navigate({ to: "/$slug/Requests", ignoreBlocker: true });
            })} text={text("QUOTATION_DECLINE")} />
        ) : null,
      }}
      sectionTemplates={feature.detail.templates?.sectionTemplates}
      tableActions={configurator ? {
        lines: (sel) => <Configure sel={sel} record={record} linesKey="DocumentLines" api={STAFF_CONFIGURE} open={overlay.open} />,
      } : undefined}
      messages={messages}
      createLabel={text("QUOTATION_SAVE")} createControls={requestId ? undefined : notifyClient.control}
      breadcrumbs={[requestId ? { text: text("NAV_REQUESTS"), to: "/Requests" } : { text: b1Label("Quotations", text), to: "/Quotations" }]} />
    </ConfigOverlay>
  );
}

/** A posted quotation's edit (document-lines-edit spec §6.3): it opens with SAP's prices. */
export type EditPricing = {
  /** configurations with a line that moved on: never sent anything, never priced */
  frozen: ReadonlySet<string>;
  /** each configuration's engine rows when the edit started (JSON): until they change, it is sent nothing */
  lineBase: ReadonlyMap<string, string>;
  /** each such configuration's first answer in the edit (JSON of its `priced`): until that changes, its lines keep
   *  SAP's prices. Filled here as answers come; kept with the form for the configurator's round trip. */
  pricedBase: Record<string, string>;
};

/**
 * Each configured line priced by its configuration (§5.4, §5.5): a configuration whose copy of its lines differs
 * from the form's is sent them (one call in flight each; the next difference is sent when it answers), and once
 * every configuration agrees with the form, `priceLines` puts their prices and alternative lines on it. In a posted
 * quotation's edit (`edit`), only while editing, and only for what changes in it: a configuration there from the
 * start is sent its lines once they change, and priced once it changes (a recalculation, the configurator's Save).
 * Answers the regular configured lines (1-based) still without a price once every configuration has answered, and
 * how many designs theirs has to pick from (none: not calculated).
 */
export function usePricedLines(record: ObjectRecord, edit?: EditPricing): { line: number; candidates: number }[] {
  const qc = useQueryClient();
  const lines = linesOf(record.formData);
  const ids = !edit || record.isEditMode ? configIds(lines).filter((id) => !edit?.frozen.has(id)) : [];
  const views = useQueries({
    queries: ids.map((id) => ({ ...orpc.configs.get.queryOptions({ input: { id } }), staleTime: 0, retry: false })),
  });
  const inFlight = useRef(new Set<string>());
  const sent = useRef(new Set<string>());
  const [, bump] = useState(0);
  const byId = new Map(ids.flatMap((id, i) => (views[i]?.data ? [[id, views[i]!.data!] as const] : [])));
  const rowsOf = (id: string) => JSON.stringify(engineRows(regularOf(lines, id)));
  const changed = (id: string) => !edit?.lineBase.has(id) || sent.current.has(id) || edit.lineBase.get(id) !== rowsOf(id);
  const stale = staleConfigs(lines, byId).filter(changed);
  const pricedNow = (id: string) => JSON.stringify(byId.get(id)?.priced);
  // The first answer read in this edit, not a cached one from before it.
  if (edit) ids.forEach((id, i) => {
    if (views[i]?.isFetchedAfterMount && edit.lineBase.has(id) && !(id in edit.pricedBase)) edit.pricedBase[id] = pricedNow(id);
  });
  const priceable = ids.filter((id) => !edit?.lineBase.has(id) || (id in edit.pricedBase && edit.pricedBase[id] !== pricedNow(id)));
  const settled = byId.size === ids.length && !stale.length && !inFlight.current.size;

  useEffect(() => {
    for (const id of stale) {
      if (inFlight.current.has(id)) continue;
      inFlight.current.add(id);
      sent.current.add(id);
      client.configs.calculate({ id, lines: regularOf(lines, id) })
        .then((v) => qc.setQueryData(orpc.configs.get.queryKey({ input: { id } }), (old) => (old ? { ...old, ...v } : old)))
        .catch((e: Error) => void errorBox({ title: e.message, message: e.message }))
        .finally(() => { inFlight.current.delete(id); bump((n) => n + 1); });
    }
  }, [stale.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!settled || !priceable.length) return;
    const priced = priceable.reduce((ls, id) => priceLines(ls, byId.get(id)!.priced), lines);
    if (JSON.stringify(priced) !== JSON.stringify(lines)) record.update((r) => ({ ...r, DocumentLines: priced }));
  }, [settled, JSON.stringify(lines), priceable.join(), views.map((v) => v.dataUpdatedAt).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new edit starts over: the next first answers are its baseline.
  useEffect(() => {
    if (record.isEditMode || !edit) return;
    sent.current.clear();
    for (const k of Object.keys(edit.pricedBase)) delete edit.pricedBase[k];
  }, [record.isEditMode]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!settled) return [];
  return lines.flatMap((l, i) => {
    const p = l.U_CF_Config && l.LineType !== "dlt_Alternative" ? byId.get(l.U_CF_Config)?.priced : undefined;
    return p && pickOf(p) === null ? [{ line: i + 1, candidates: p.candidates.length }] : [];
  });
}
