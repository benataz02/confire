import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, Button, Dialog, List, ListItemStandard, MessageStrip, ToolbarButton, type ToolbarButtonDomRef,
} from "@ui5/webcomponents-react";
import { createPortal } from "react-dom";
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
import type { Selection } from "@confire/ui/list-report/Grid.tsx";
import type { EntityFeature, Row } from "@confire/ui/types.ts";
import { client, meQuery, orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { useNotifyClient } from "../../../shell/NotifyClient.tsx";
import { b1Label, useCodeNames } from "../localize.ts";
import { useDeclineRequest } from "../../requests/requests.tsx";
import { quotationsFeature, RequestComposer } from "./quotations.tsx";
import { configIds, configureTarget, dropForm, formRoute, loadForm, saveForm, staleConfigs, tagLines } from "./form.ts";

// New quotation (configure-lines spec §5.2–§5.4, §5.6): SAP's create form for Quotations, held in the browser until
// Save posts it (`quotations.post`, its key the command id). Its lines grid is documents.tsx's; Configure, on its
// toolbar, configures the lines picked. Each configured line's price is its configuration's (`priceLines` over the
// configuration's view): whenever the form's lines differ from a configuration's copy, it is sent them first
// (`configs.calculate`), one call in flight per configuration. The configurator is a page of its own: opening it
// keeps the form in session storage (`?form=<key>`). Opened from here, it is drawn over the form (`&config=<id>`), which
// stays mounted beneath it: back on the form, only what the configuration changed (its lines' prices) moves.
//
// Seeded, first match: the stored form (`?form`), a portal customer's request (`/Requests/<id>`, its `request`), a
// SAP quotation to duplicate (`?duplicate`), else the create defaults with `?CardCode` (a CRM deal's, with `?deal`).

export type CreateSearch = { form?: unknown; request?: unknown; duplicate?: unknown; CardCode?: unknown; deal?: unknown; config?: unknown };

// The configurator's own chunk (its route's), loaded on the first Configure.
const ConfigProcessPage = lazy(() => import("../../configurator/ConfigProcessPage.tsx").then((m) => ({ default: m.ConfigProcessPage })));
// The form and the configurator over it share one cell; the form stays laid out (its scroll, its grid) while hidden.
const STACK: CSSProperties = { display: "grid", height: "100%" };
const LAYER: CSSProperties = { gridArea: "1 / 1", minWidth: 0, minHeight: 0 };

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
  const router = useRouter();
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

  // Opened from this page: the way back is Back, so Save there leaves no configurator ahead in the history. The
  // control that opened it gets focus back.
  const openedHere = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  /** The configurator over the form, the form also kept for a reload. `next`: the record as just changed (state lands
   *  later); `from`: the control that opened it. */
  const open = (configId: string, next: Row = record.formData, from?: HTMLElement | null) => {
    saveForm(formKey, next);
    openedHere.current = true;
    opener.current = from ?? null;
    const r = formRoute(formKey, next);
    void navigate({ to: `/$slug${r.to}`, hash: r.hash, search: (prev: Record<string, unknown>) => ({ ...prev, form: formKey, config: configId }), ignoreBlocker: true });
  };
  const close = () => {
    if (openedHere.current) return router.history.back();
    const r = formRoute(formKey, record.formData);
    void navigate({ to: `/$slug${r.to}`, hash: r.hash, search: (prev: Record<string, unknown>) => ({ ...prev, config: undefined }), replace: true, ignoreBlocker: true });
  };
  useEffect(() => {
    if (config || !opener.current) return;
    opener.current.focus();
    opener.current = null;
  }, [config]);

  return (
    <div style={STACK}>
    <div style={{ ...LAYER, ...(config ? { visibility: "hidden" } : {}) }} inert={!!config}>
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
      tableActions={configurator ? { lines: (sel) => <Configure sel={sel} record={record} open={open} /> } : undefined}
      messages={messages}
      createLabel={text("QUOTATION_SAVE")} createControls={requestId ? undefined : notifyClient.control}
      breadcrumbs={[requestId ? { text: text("NAV_REQUESTS"), to: "/Requests" } : { text: b1Label("Quotations", text), to: "/Quotations" }]} />
    </div>
    {config ? (
      <div style={LAYER}>
        <Suspense fallback={<ObjectPageSkeleton />}>
          <ConfigProcessPage key={config} id={config} form={formKey} onBack={close} />
        </Suspense>
      </div>
    ) : null}
    </div>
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

/** Configure on the lines grid's toolbar (§5.3). `frozen`: in a posted quotation's edit, whether lines (positions)
 *  or a configuration may not be configured (a line that moved on, a configuration with one). */
export function Configure({ sel, record, open, frozen }: {
  sel: Selection; record: ObjectRecord; open: (configId: string, next?: Row, from?: HTMLElement | null) => void;
  frozen?: (positions: number[], configId?: string) => boolean;
}) {
  const i18n = useI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const models = useQuery(orpc.configs.models.queryOptions()).data ?? [];
  const [picking, setPicking] = useState(false);
  // What focus goes back to when the configurator closes: the model dialog has taken it by then.
  const button = useRef<ToolbarButtonDomRef>(null);
  const failed = (e: Error) => void errorBox({ title: text("QUOTATION_CONFIGURE"), message: e.message });
  const create = useMutation(orpc.configs.create.mutationOptions({ onError: failed }));
  const calculate = useMutation(orpc.configs.calculate.mutationOptions({ onError: failed }));
  const lines = linesOf(record.formData);
  const busy = create.isPending || calculate.isPending;
  /** The form with these lines, kept for the configurator and put on the page. */
  const withLines = (next: DocLine[]) => {
    const r = { ...record.formData, DocumentLines: next };
    record.update((x) => ({ ...x, DocumentLines: next }));
    return r;
  };

  const run = async () => {
    const picked = sel.rows.map((r) => r["#i"] as number).sort((a, b) => a - b);
    const t = configureTarget(lines, picked, models);
    if (frozen?.(picked, "configId" in t ? t.configId : undefined))
      return void errorBox({ title: text("QUOTATION_CONFIGURE"), message: text("QUOTATION_CONFIG_FROZEN") });
    switch (t.kind) {
      case "pick": return setPicking(true);
      case "open": return open(t.configId, undefined, button.current);
      case "refused": return void errorBox({ title: text("QUOTATION_CONFIGURE"), message: text(t.reason) });
      case "join": {
        const next = tagLines(lines, t.positions, t.configId);
        await calculate.mutateAsync({ id: t.configId, lines: regularOf(next, t.configId) });
        sel.clear();
        return open(t.configId, withLines(next), button.current);
      }
      case "new": {
        const c = await create.mutateAsync({ modelId: t.modelId, lines: t.positions.map((p) => lines[p]!) });
        sel.clear();
        return open(c.configId, withLines(tagLines(lines, t.positions, c.configId)), button.current);
      }
    }
  };

  return (
    <>
      <ToolbarButton ref={button} design="Transparent" icon="settings" disabled={busy} onClick={() => void run().catch(() => {})} text={text("QUOTATION_CONFIGURE")} />
      {/* On the body: the button sits in the grid's Toolbar, which takes toolbar items only. */}
      {picking ? createPortal(
        <Dialog open headerText={text("QUOTATION_CONFIGURE_PICK")} onClose={() => setPicking(false)} style={{ width: "30rem" }}
          footer={<Bar design="Footer" endContent={<Button design="Transparent" onClick={() => setPicking(false)}>{text("QUOTATION_CANCEL")}</Button>} />}>
          {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{text("QUOTATION_NO_MODELS")}</MessageStrip> : (
            <List onItemClick={(e) => {
              const id = (e.detail.item as HTMLElement).dataset.id;
              setPicking(false);
              if (id) void create.mutateAsync({ modelId: id }).then((c) =>
                open(c.configId, withLines([...linesOf(record.formData), { ...c.line, U_CF_Config: c.configId }]), button.current));
            }}>
              {models.map((m) => <ListItemStandard key={m.id} data-id={m.id} description={m.name}>{m.quoteItemCode}</ListItemStandard>)}
            </List>
          )}
        </Dialog>, document.body) : null}
    </>
  );
}
