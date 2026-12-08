import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Form, FormGroup, FormItem, Input, Label, MessageStrip, ObjectPage, ObjectPageSection, ObjectPageTitle, Table,
  TableCell, TableHeaderCell, TableHeaderRow, TableRow, Text, Title, Toolbar, ToolbarButton, ToolbarItem,
} from "@ui5/webcomponents-react";
import type { PortalPrice } from "@confire/db/schema";
import { BatchField, configuratorSections } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { GENERAL_SECTION } from "@confire/ui/configurator/formHelpers.ts";
import { overlayForm, useConfigEdit, type InputPatch } from "@confire/ui/configurator/patch.ts";
import { errorBox } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { formatNumber } from "@confire/ui/format/format.ts";
import { PageBreadcrumbs } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { PageMessages, useRefusals, type PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { money } from "@confire/ui/format/money.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { requestTitle } from "./quotation.ts";

// A configured product on one of the company's requests or quotations (quotations spec §5.2; spec §7.1): its configurator and
// its indicative prices. The engine runs on the server: this page holds no model, no lookups and no formula, only
// the projection `blocks.get` and `blocks.preview` return. It shows the configuration as stored; Edit starts an edit
// nothing stores until Save (`blocks.save`), Cancel drops (document-lines-edit spec §6.6). While editing, one commit is
// one preview of the whole edit, queued behind the one in flight, drawn over the stored state. Sending is the
// request's (its page's Submit): this page is done when its request says so.

type Payload = Awaited<ReturnType<typeof client.blocks.get>>;

const NONE: never[] = [];

export function BlockPage({ id }: { id: string }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const ui = useUiI18n();
  const qc = useQueryClient();
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };
  const buyer = me.company.role !== "viewer";
  const currency = me.currency ?? undefined;

  const getKey = orpc.blocks.get.queryKey({ input: { id } });
  const q = useQuery(orpc.blocks.get.queryOptions({ input: { id } }));
  const owner = q.data?.owner;
  const requestId = owner && "requestId" in owner ? owner.requestId : null;
  const docEntry = owner && "docEntry" in owner ? owner.docEntry : null;
  // The breadcrumb's name: its page's own read, usually cached.
  const request = useQuery({ ...orpc.requests.get.queryOptions({ input: { id: requestId ?? "" } }), enabled: !!requestId });

  // A block's change is the request's too: its lines and its list row redraw.
  const setPayload = (p: Payload) => {
    qc.setQueryData(getKey, p);
    void qc.invalidateQueries({ queryKey: orpc.requests.key() });
  };
  const editor = useConfigEdit<Payload>({
    preview: (e) => client.blocks.preview({ id, ...e.buffer }),
    save: (version, e) => client.blocks.save({ id, version, ...e.buffer }),
    saved: setPayload,
  });
  const { queue } = editor;

  const p = q.data && editor.preview ? editor.preview : q.data;
  // What opens the messages by itself: an edit the server refused, a calculation that failed.
  const refused = useRefusals(queue.error?.refused ? queue.error : null, p?.calcError ? `calc:${p.calcError}` : null);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const canEdit = buyer && !!p?.canEdit;
  const editable = canEdit && editor.editing;
  // What the user entered and the server has not answered yet, over the last answer: an echo of input.
  const pending = queue.pending;
  const batches = pending?.batches ?? p?.block.batches ?? NONE;
  const tables = pending?.tables ? { ...p?.block.tables, ...pending.tables } : p?.block.tables ?? {};
  const edit = (patch: InputPatch) => queue.commit(patch);

  if (q.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  if (q.error) return <PageError error={q.error} />;
  if (!p) return null;

  const form = overlayForm(p.form, pending);
  const error = queue.error?.error;
  const name = pending?.name ?? p.block.name;
  const save = () => void editor.save().then(() => toast(t("PORTAL_CONFIG_SAVED")),
    (e: Error) => void errorBox({ title: ui.getText("UI_SAVE_FAILED"), message: e.message }));
  const crumbs = docEntry !== null
    ? [{ text: t("PORTAL_QUOTATIONS"), to: "/Quotations" }, { text: t("PORTAL_QUOTATION"), to: `/Quotations/${docEntry}` }]
    : [{ text: t("PORTAL_REQUESTS"), to: "/Requests" },
      { text: request.data ? requestTitle(t, { DocDate: request.data.header.DocDate }) : t("PORTAL_REQUESTS"), to: `/Requests/${requestId}` }];

  // Everything the block has to say about itself, behind the title's messages button: what the calculation waits
  // on, the rules the inputs break, and whatever a call ran into.
  const general = { group: t("PORTAL_GENERAL"), section: GENERAL_SECTION };
  const messages: PageMessage[] = [
    ...(error ? [{
      id: "error", type: "Negative" as const, detail: error.message, ...general,
      text: t(!queue.error ? "PORTAL_CHANGE_FAILED" : queue.error.refused ? "PORTAL_CHANGE_REFUSED" : "PORTAL_CHANGE_UNSENT"),
    }] : []),
    ...(p.calcError ? [{ id: "calc", type: "Negative" as const, text: t("PORTAL_CALC_FAILED"), detail: p.calcError, ...general }] : []),
    // A conflict's jump goes to the first of its parameters actually drawn (`data-param`).
    ...form.conflicts.map((c, i) => {
      const key = c.params.find((k) => form.fields[k]?.visible);
      return { id: `conflict:${i}`, type: "Negative" as const, text: c.message, ...general, anchor: key ? `[data-param="${key}"]` : undefined };
    }),
    // What the calculation and the submit wait on. Critical: nothing is wrong yet.
    ...p.missing.map((m, i) => ({
      id: `missing:${i}`, type: "Critical" as const, text: m.message, ...general, anchor: m.key ? `[data-param="${m.key}"]` : undefined,
    })),
  ];
  // Focus first: focus entering the content sets the page's scroll padding, so the section lands below the title.
  const goSection = (section: string) => {
    const el = page?.querySelector<HTMLElement>(`[id="ObjectPageSection-${section}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };

  return (
    // One scrolling page, like the staff side's: General, the model's sections, then the indicative prices.
    <ObjectPage hidePinButton ref={setPage}
      titleArea={
        <ObjectPageTitle header={<Title>{p.block.name || p.model.name}</Title>} subHeader={<Text>{p.model.name}</Text>}
          breadcrumbs={<PageBreadcrumbs current={p.block.name || p.model.name}
            items={crumbs} />}
          actionsBar={
            <Toolbar design="Transparent">
              <ToolbarItem overflowPriority="NeverOverflow">
                <PageMessages messages={messages} openOn={refused} onSection={goSection} />
              </ToolbarItem>
              {queue.sending ? <ToolbarItem><BusyIndicator active delay={0} size="S" /></ToolbarItem> : null}
              {/* An edit that never reached the server is kept; this sends it again. */}
              {queue.error && !queue.error.refused ? (
                <ToolbarButton icon="refresh" design="Transparent" text={t("PORTAL_RETRY")} onClick={queue.retry} />
              ) : null}
              {canEdit && !editor.editing ? (
                <ToolbarButton design="Emphasized" text={ui.getText("UI_EDIT")}
                  onClick={() => editor.start(new Date(p.block.updatedAt).toISOString())} />
              ) : null}
              {editor.editing ? (
                <ToolbarButton design="Emphasized" text={ui.getText("UI_SAVE")} disabled={queue.busy || editor.saving} onClick={save} />
              ) : null}
              {editor.editing ? (
                <ToolbarButton design="Transparent" text={ui.getText("UI_CANCEL")} disabled={editor.saving}
                  onClick={() => void editor.cancel()} />
              ) : null}
            </Toolbar>
          } />
      }>
      {/* One flat array: ObjectPage reads sections (or booleans) off its children, one level deep. */}
      {[
        <ObjectPageSection key={GENERAL_SECTION} id={GENERAL_SECTION} titleText={t("PORTAL_GENERAL")}>
          <Form accessibleName={t("PORTAL_GENERAL")} layout={FORM_LAYOUT}
            accessibleMode={editable ? "Edit" : "Display"} itemSpacing={editable ? "Normal" : "Large"}>
            <FormGroup>
              <FormItem labelContent={<Label showColon for={editable ? "block-name" : undefined} required>{t("PORTAL_NAME")}</Label>}>
                {editable ? (
                  <Input id="block-name" value={name} style={{ width: "100%" }} maxlength={200}
                    onChange={(e) => {
                      const v = (e.target.value ?? "").trim();
                      if (v && v !== name) edit({ name: v });
                    }} />
                ) : <Text>{p.block.name}</Text>}
              </FormItem>
              <FormItem labelContent={<Label showColon>{t("PORTAL_PRODUCT")}</Label>}>
                <Text>{p.model.name}</Text>
              </FormItem>
              <BatchField batches={batches} label={t(p.lineCount === 1 ? "PORTAL_EXTRA_QUANTITIES" : "PORTAL_EXTRA_MULTIPLIERS")}
                onChange={editable ? (next) => edit({ batches: next }) : undefined} />
            </FormGroup>
          </Form>
        </ObjectPageSection>,
        ...configuratorSections({
          model: p.model.definition, form, tables: p.lookups.tables,
          readOnly: !editable, querySource: { modelId: p.block.modelId },
          onChange: (key, v) => edit(v === undefined ? { unset: [key] } : { set: { [key]: v } }),
          rows: tables, onRowsChange: editable ? (key, rows) => edit({ tables: { [key]: rows } }) : undefined,
        }),
        // Only a model set to show indicative prices has any, and only until the quotation is posted (then SAP's).
        !!p.prices && (
          <ObjectPageSection key="prices" id="prices" titleText={t("PORTAL_PRICES")}>
            <Prices prices={p.prices} live={canEdit} currency={currency} />
          </ObjectPageSection>
        ),
      ]}
    </ObjectPage>
  );
}

/** The indicative figures, live while the customer edits, then the ones it sent. Only these numbers reach the page. */
function Prices({ prices, live, currency }: { prices: PortalPrice[]; live: boolean; currency?: string }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const priced = (amount: string, from: boolean) => (from ? t("PORTAL_PRICE_FROM", amount) : amount);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "40rem" }}>
      <MessageStrip design="Information" hideCloseButton>{t(live ? "PORTAL_PRICE_LIVE" : "PORTAL_PRICE_SENT")}</MessageStrip>
      {prices.length ? (
        <Table headerRow={
          <TableHeaderRow>
            <TableHeaderCell horizontalAlign="End">{t("PORTAL_QUANTITY")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("PORTAL_UNIT_PRICE")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{t("PORTAL_TOTAL")}</TableHeaderCell>
          </TableHeaderRow>
        }>
          {prices.map((r) => (
            <TableRow key={r.batchQty}>
              <TableCell horizontalAlign="End"><Text>{formatNumber(r.batchQty)}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{priced(money(r.unitPrice, currency), r.from)}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{priced(money(r.total, currency), r.from)}</Text></TableCell>
            </TableRow>
          ))}
        </Table>
      ) : (
        <Text style={{ color: "var(--sapContent_LabelColor)" }}>{t("PORTAL_PRICE_PENDING")}</Text>
      )}
    </div>
  );
}
