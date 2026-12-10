import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, MessageStrip, ObjectPageSection, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, Text, ToolbarItem,
} from "@ui5/webcomponents-react";
import type { PortalPrice } from "@confire/db/schema";
import { configuratorSections } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { ConfiguratorPage } from "@confire/ui/configurator/ConfiguratorPage.tsx";
import { GENERAL_SECTION } from "@confire/ui/configurator/formHelpers.ts";
import { overlayForm, useConfigEdit } from "@confire/ui/configurator/patch.ts";
import { formatNumber } from "@confire/ui/format/format.ts";
import type { Crumb } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { useRefusals, type PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { money } from "@confire/ui/format/money.ts";
import { client, meQuery, orpc, type Me } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// A configured product of the company's (quotations spec §5.2; spec §7.1), the customer's side of @confire/ui's
// ConfiguratorPage: the model's sections and the indicative prices. The engine runs on the server: this page holds no
// model, no lookups and no formula, only the projection `blocks.get` and `blocks.preview` return. It is drawn over the
// request form it was configured from (`back`, Configure.tsx): there it opens editing, and Save (`blocks.save`) or
// Cancel go back to the form. Sending is the request's (its page's Submit).

type Payload = Awaited<ReturnType<typeof client.blocks.get>>;

const NONE: never[] = [];

export function BlockPage({ id, back }: { id: string; back: Crumb & { onPress: () => void } }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };
  const buyer = me.company.role !== "viewer";
  const currency = me.currency ?? undefined;

  const getKey = orpc.blocks.get.queryKey({ input: { id } });
  const q = useQuery(orpc.blocks.get.queryOptions({ input: { id } }));
  // A configuration's change is its request's too: its lines and its list row redraw.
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
  const canEdit = buyer && !!p?.canEdit;
  // What the user entered and the server has not answered yet, over the last answer: an echo of input.
  const pending = queue.pending;
  const batches = pending?.batches ?? p?.block.batches ?? NONE;
  const tables = pending?.tables ? { ...p?.block.tables, ...pending.tables } : p?.block.tables ?? {};

  if (q.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  if (q.error) return <PageError error={q.error} />;
  if (!p) return null;

  const form = overlayForm(p.form, pending);
  const error = queue.error?.error;
  const editable = canEdit && editor.editing;
  // Everything the configuration has to say about itself, behind the title's messages button: what the calculation
  // waits on, the rules the inputs break, and whatever a call ran into.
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

  return (
    <ConfiguratorPage name={pending?.name ?? p.block.name} product={{ name: p.model.name }}
      crumbs={[{ text: t("PORTAL_REQUESTS"), to: "/Requests" }, back]} editor={editor}
      version={new Date(q.data!.block.updatedAt).toISOString()} canEdit={canEdit} onBack={back.onPress}
      messages={messages} refused={refused} lineCount={p.lineCount} batches={batches}
      tools={queue.sending ? <ToolbarItem><BusyIndicator active delay={0} size="S" /></ToolbarItem> : null}>
      {[
        ...configuratorSections({
          model: p.model.definition, form, tables: p.lookups.tables,
          readOnly: !editable, querySource: { modelId: p.block.modelId },
          onChange: (key, v) => queue.commit(v === undefined ? { unset: [key] } : { set: { [key]: v } }),
          rows: tables, onRowsChange: editable ? (key, rows) => queue.commit({ tables: { [key]: rows } }) : undefined,
        }),
        // Only a model set to show indicative prices has any, and only until the quotation is posted (then SAP's).
        !!p.prices && (
          <ObjectPageSection key="prices" id="prices" titleText={t("PORTAL_PRICES")}>
            <Prices prices={p.prices} live={canEdit} currency={currency} />
          </ObjectPageSection>
        ),
      ]}
    </ConfiguratorPage>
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
