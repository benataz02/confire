import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, Button, Dialog, List, ListItemStandard, MessageStrip } from "@ui5/webcomponents-react";
import type { DocLine } from "@confire/db/schema";
import { priceLines, regularOf } from "@confire/db/draft-lines";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useObjectRecord, type ObjectRecord } from "@confire/ui/object-page/useObjectRecord.ts";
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
import { useMoveTo } from "../documents.tsx";
import { quotationsFeature } from "./quotations.tsx";
import { configIds, configureTarget, dropForm, loadForm, saveForm, staleConfigs, tagLines } from "./form.ts";

// New quotation (configure-lines spec §5.2–§5.4, §5.6): SAP's create form for Quotations, held in the browser until
// Save posts it (`quotations.post`, its key the command id). Its lines grid is documents.tsx's; Configure, on its
// toolbar, configures the lines picked. Each configured line's price is its configuration's (`priceLines` over the
// configuration's view): whenever the form's lines differ from a configuration's copy, it is sent them first
// (`configs.calculate`), one call in flight per configuration. The configurator is a page of its own: opening it
// keeps the form in session storage, restored on return (`?form=<key>`).
//
// Seeded, first match: the stored form (`?form`), a portal customer's draft (`?quotation`), a SAP quotation to
// duplicate (`?duplicate`), else the create defaults with `?CardCode` (a CRM deal's, with `?deal`).

export type CreateSearch = { form?: unknown; quotation?: unknown; duplicate?: unknown; CardCode?: unknown; deal?: unknown };

const HEADER_KEYS = ["CardCode", "CardName", "DocDate", "DocDueDate", "Comments", "SalesPersonCode", "DocCurrency", "NumAtCard"];
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
/** A value the post sends: nothing empty (SAP's own default stands), nothing the grid keeps for itself. */
const kept = ([k, v]: [string, unknown]) => !k.startsWith("#") && v !== null && v !== undefined && v !== "";
const linesOf = (r: Row) => (Array.isArray(r.DocumentLines) ? (r.DocumentLines as DocLine[]) : []);

export function QuotationCreate({ feature: base, search }: { feature: EntityFeature; search: CreateSearch }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  const [key] = useState(() => str(search.form) ?? crypto.randomUUID());
  const [restored] = useState(() => loadForm(key));
  const quotationId = str(search.quotation);
  const duplicate = Number(search.duplicate);
  const draft = useQuery({
    ...orpc.quotations.get.queryOptions({ input: { id: quotationId ?? "" } }),
    enabled: !restored && !!quotationId, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  // A duplicate copies the quotation's configurations: read once, the form then kept under its key.
  const copy = useQuery({
    ...orpc.quotations.duplicate.queryOptions({ input: { docEntry: duplicate } }),
    enabled: !restored && !quotationId && Number.isInteger(duplicate) && duplicate > 0,
    staleTime: Infinity, gcTime: Infinity, refetchOnWindowFocus: false, retry: false,
  });
  const meta = useFieldConstraints("Quotations");
  const feature = useMemo(() => quotationsFeature(text, (k) => ui.getText(k)), [i18n, ui]); // eslint-disable-line react-hooks/exhaustive-deps
  const constraints = useCodeNames(feature, meta.data);

  const seed = useMemo<Row | undefined>(() => {
    if (restored) return restored;
    if (quotationId) {
      const v = draft.data;
      return v && { ...v.header, DocumentLines: v.lines, quotationId: v.id, OnPortal: v.onPortal, moves: v.moves, id: v.id };
    }
    if (Number.isInteger(duplicate) && duplicate > 0) return copy.data && { ...copy.data.header, DocumentLines: copy.data.lines };
    return {
      ...base.detail.createDefaults?.(), DocumentLines: [],
      ...(str(search.CardCode) ? { CardCode: str(search.CardCode) } : {}), ...(str(search.deal) ? { dealId: str(search.deal) } : {}),
    };
  }, [restored, quotationId, draft.data, duplicate, copy.data, base, search.CardCode, search.deal]);

  // A seed read from the server is kept at once, and the URL says so: a reload neither reads nor copies again.
  useEffect(() => {
    if (!seed || restored || (!quotationId && !copy.data)) return;
    saveForm(key, seed);
    void navigate({ to: "/$slug/$entity", params: { entity: "Quotations" }, hash: "create", search: { form: key }, replace: true, ignoreBlocker: true });
  }, [seed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (meta.isPending || (meta.data && !constraints) || (!seed && (draft.isPending || copy.isPending))) return <ObjectPageSkeleton />;
  const error = meta.error ?? draft.error ?? copy.error;
  if (error || !constraints || !seed) return <PageError error={error ?? new Error(text("ADMIN_NOT_FOUND"))} />;
  if (!constraints.writable) return <PageError error={new Error(text("ADMIN_READONLY", constraints.label))} />;
  return <CreateForm formKey={key} feature={feature} constraints={constraints} seed={seed} />;
}

function CreateForm({ formKey, feature, constraints, seed }: {
  formKey: string; feature: EntityFeature; constraints: NonNullable<ReturnType<typeof useCodeNames>>; seed: Row;
}) {
  const i18n = useI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const notifyClient = useNotifyClient("Quotations");
  const me = useQuery(meQuery).data;
  const configurator = !!me?.license?.configurator;
  const mover = useMoveTo();
  const quotationId = str(seed.quotationId);

  const record = useObjectRecord({
    data: seed, sections: feature.detail.sections, constraints, isNew: true,
    onSave: async (_diff, { formData }) => {
      const header = Object.fromEntries(Object.entries(formData).filter(([k, v]) => HEADER_KEYS.includes(k) && kept([k, v])));
      const lines = linesOf(formData).map((l) => Object.fromEntries(Object.entries(l).filter(kept)) as DocLine);
      const r = await client.quotations.post({
        commandId: formKey, header, lines,
        ...(quotationId ? { quotationId } : {}), ...(str(formData.dealId) ? { dealId: str(formData.dealId) } : {}),
        ...(notifyClient.notify === undefined ? {} : { notify: notifyClient.notify }),
      });
      dropForm(formKey);
      toast(withMail(text("QUOTATION_POSTED", String(r.docNum ?? r.docEntry)), r.mail, text));
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      void qc.invalidateQueries({ queryKey: orpc.entities.rows.key() });
      void navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(r.docEntry) }, ignoreBlocker: true });
    },
    onLeave: () => { dropForm(formKey); void navigate({ to: "/$slug/$entity", params: { entity: "Quotations" } }); },
  });
  usePricedLines(record);

  /** The configurator, the form kept for the way back. `next`: the record as just changed (state lands later). */
  const open = (configId: string, next: Row = record.formData) => {
    saveForm(formKey, next);
    void navigate({ to: "/$slug/configurations/$cid", params: { cid: configId }, search: { form: formKey }, ignoreBlocker: true });
  };

  return (
    <ObjectPage record={record} entity="Quotations" sections={feature.detail.sections}
      header={{
        ...feature.detail.header,
        actions: () => quotationId && (seed.moves as string[] | undefined)?.includes("declined") ? (
          <Button design="Transparent" icon="decline" disabled={mover.pending}
            onClick={() => void mover.run(quotationId, "declined").then((moved) => {
              if (!moved) return;
              dropForm(formKey);
              void navigate({ to: "/$slug/$entity", params: { entity: "Quotations" }, ignoreBlocker: true });
            })}>
            {text("QUOTATION_DECLINE")}
          </Button>
        ) : null,
      }}
      sectionTemplates={feature.detail.templates?.sectionTemplates}
      tableActions={configurator ? { lines: (sel) => <Configure sel={sel} record={record} open={open} /> } : undefined}
      createLabel={text("QUOTATION_SAVE")} createControls={quotationId ? undefined : notifyClient.control}
      breadcrumbs={[{ text: b1Label("Quotations", text), to: "/quotations" }]} />
  );
}

/**
 * Each configured line priced by its configuration (§5.4, §5.5): a configuration whose copy of its lines differs
 * from the form's is sent them (one call in flight each; the next difference is sent when it answers), and once
 * every configuration agrees with the form, `priceLines` puts their prices and alternative lines on it.
 */
function usePricedLines(record: ObjectRecord) {
  const qc = useQueryClient();
  const lines = linesOf(record.formData);
  const ids = configIds(lines);
  const views = useQueries({
    queries: ids.map((id) => ({ ...orpc.configs.get.queryOptions({ input: { id } }), staleTime: 0, retry: false })),
  });
  const inFlight = useRef(new Set<string>());
  const [, bump] = useState(0);
  const byId = new Map(ids.flatMap((id, i) => (views[i]?.data ? [[id, views[i]!.data!] as const] : [])));
  const stale = staleConfigs(lines, byId);
  const settled = byId.size === ids.length && !stale.length && !inFlight.current.size;

  useEffect(() => {
    for (const id of stale) {
      if (inFlight.current.has(id)) continue;
      inFlight.current.add(id);
      client.configs.calculate({ id, lines: regularOf(lines, id) })
        .then((v) => qc.setQueryData(orpc.configs.get.queryKey({ input: { id } }), (old) => (old ? { ...old, ...v } : old)))
        .catch((e: Error) => void errorBox({ title: e.message, message: e.message }))
        .finally(() => { inFlight.current.delete(id); bump((n) => n + 1); });
    }
  }, [stale.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!settled || !ids.length) return;
    const priced = ids.reduce((ls, id) => priceLines(ls, byId.get(id)!.priced), lines);
    if (JSON.stringify(priced) !== JSON.stringify(lines)) record.update((r) => ({ ...r, DocumentLines: priced }));
  }, [settled, JSON.stringify(lines), ...ids.map((id) => byId.get(id)?.priced)]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Configure on the lines grid's toolbar (§5.3). */
function Configure({ sel, record, open }: { sel: Selection; record: ObjectRecord; open: (configId: string, next?: Row) => void }) {
  const i18n = useI18n();
  const text = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a);
  const models = useQuery(orpc.configs.models.queryOptions()).data ?? [];
  const [picking, setPicking] = useState(false);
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
    switch (t.kind) {
      case "pick": return setPicking(true);
      case "open": return open(t.configId);
      case "refused": return void errorBox({ title: text("QUOTATION_CONFIGURE"), message: text(t.reason) });
      case "join": {
        const next = tagLines(lines, t.positions, t.configId);
        await calculate.mutateAsync({ id: t.configId, lines: regularOf(next, t.configId) });
        sel.clear();
        return open(t.configId, withLines(next));
      }
      case "new": {
        const c = await create.mutateAsync({ modelId: t.modelId, lines: t.positions.map((p) => lines[p]!) });
        sel.clear();
        return open(c.configId, withLines(tagLines(lines, t.positions, c.configId)));
      }
    }
  };

  return (
    <>
      <Button design="Transparent" icon="settings" disabled={busy} onClick={() => void run().catch(() => {})}>{text("QUOTATION_CONFIGURE")}</Button>
      {picking ? (
        <Dialog open headerText={text("QUOTATION_CONFIGURE_PICK")} onClose={() => setPicking(false)} style={{ width: "30rem" }}
          footer={<Bar design="Footer" endContent={<Button design="Transparent" onClick={() => setPicking(false)}>{text("QUOTATION_CANCEL")}</Button>} />}>
          {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{text("QUOTATION_NO_MODELS")}</MessageStrip> : (
            <List onItemClick={(e) => {
              const id = (e.detail.item as HTMLElement).dataset.id;
              setPicking(false);
              if (id) void create.mutateAsync({ modelId: id }).then((c) =>
                open(c.configId, withLines([...linesOf(record.formData), { ...c.line, U_CF_Config: c.configId }])));
            }}>
              {models.map((m) => <ListItemStandard key={m.id} data-id={m.id} description={m.name}>{m.quoteItemCode}</ListItemStandard>)}
            </List>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
