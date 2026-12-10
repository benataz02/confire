import { Fragment, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { Label, Menu, MenuItem, MenuSeparator, Text, ToolbarButton, type ToolbarButtonDomRef } from "@ui5/webcomponents-react";
import { useI18n } from "../../i18n.ts";
import { orpc, useCurrency } from "../../orpc.ts";
import { money } from "@confire/ui/format/money.ts";
import { documentTotals } from "./totals.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { confirm, errorBox, promptNote } from "@confire/ui/feedback/confirm.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { stepIcon, stepLabel } from "@confire/ui/timeline/stepView.ts";
import { PrintActions } from "@confire/ui/feedback/PrintActions.tsx";
import { DOCUMENT_STATUS } from "@confire/ui/format/documentStatus.ts";
import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import { formatLocale, numberFormat, toIsoDay } from "@confire/ui/format/format.ts";
import { movedOn } from "@confire/db/draft-lines";
import type { EntityFeature, FilterField, HeaderActionContext, Row } from "@confire/ui/types.ts";

// The B1 marketing documents, declared. One builder for all four: Quotations and Orders are
// writable, DeliveryNotes and Invoices read-only — which is the server's word (entities.metadata
// `writable`/`Editable`), not a flag here. Labels, types and options come from metadata; this file
// says which fields, in what layout, with which value helps and links. A posted quotation is SAP's and
// opens in the quotation form, new or posted (quotations/QuotationCreate.tsx).

/** Close open quotations in SAP (spec §7.3): the Quotations page's header action and the list's
 *  selection action. A refusal is a message box, as PrintActions' is: the button has no field to put
 *  it on. Admins and owners — the server says so. */
export function CloseQuotations({ rows, disabled, onClosed }: { rows: Row[]; disabled?: boolean; onClosed?: () => void }) {
  const i18n = useI18n();
  const qc = useQueryClient();
  const close = useMutation(orpc.entities.close.mutationOptions({
    onError: (e) => void errorBox({ title: i18n.getText("ADMIN_CLOSE"), message: e.message }),
  }));
  const open = rows.filter((r) => r.DocumentStatus === undefined || r.DocumentStatus === "bost_Open");
  const run = async () => {
    const one = open.length === 1;
    const ok = await confirm({
      title: i18n.getText(one ? "ADMIN_CLOSE_QUOTE_TITLE" : "ADMIN_CLOSE_QUOTES_TITLE"),
      message: one
        ? i18n.getText("ADMIN_CLOSE_QUOTE_MSG", String(open[0]!.DocNum ?? open[0]!.DocEntry))
        : i18n.getText("ADMIN_CLOSE_QUOTES_MSG", open.length),
      actionText: i18n.getText("ADMIN_CLOSE"), destructive: true,
    });
    if (!ok) return;
    // One at a time: each is its own SAP action, and the first refusal should stop the rest.
    let done = 0;
    try {
      for (const r of open) { await close.mutateAsync({ entity: "Quotations", key: Number(r.DocEntry) }); done++; }
    } finally {
      void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
      if (done) { toast(done === 1 ? i18n.getText("ADMIN_QUOTE_CLOSED") : i18n.getText("ADMIN_QUOTES_CLOSED", done)); onClosed?.(); }
    }
  };
  return (
    <ToolbarButton icon="locked" design="Transparent" disabled={disabled || close.isPending || !open.length}
      tooltip={open.length ? undefined : i18n.getText("ADMIN_CLOSE_ONLY_OPEN")} onClick={() => void run().catch(() => {})}
      text={i18n.getText("ADMIN_CLOSE")} />
  );
}

const TARGET: Record<string, string> = {
  Orders: "ADMIN_TARGET_ORDER",
  DeliveryNotes: "ADMIN_TARGET_DELIVERY",
  Invoices: "ADMIN_TARGET_INVOICE",
};

/** Copy to: one button, the flows out of `entity` (Quotation -> Order -> Delivery -> Invoice) in its
 *  menu. Every row is a source — the Object Page's one record, or a List Report's selection, merged
 *  into one target, which B1 takes only from one business partner (the server checks again). It
 *  posts nothing: it opens the target's draft (`#copy` on the target's route), and Save there does.
 *  `steps`: after the flows, the steps a person moves the one record to (a portal customer's quotation:
 *  Accepted, Declined) — a step is a copy's sibling, SAP's documents move the rest. */
export function CopyTo({ entity, flows, rows, disabled, steps = [], onStep }: {
  entity: string; flows: { target: string; label: string }[]; rows: Row[]; disabled?: boolean;
  steps?: string[]; onStep?: (step: string) => void;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const opener = useRef<ToolbarButtonDomRef>(null);
  const [open, setOpen] = useState(false);
  // The draft is read before the target opens: a refusal (a configured line with no part code) is a box
  // over this page, which stays as it was. The draft page then draws it from the cache (same input).
  const draft = useMutation({
    mutationFn: (target: string) => qc.fetchQuery({
      ...orpc.entities.copyDraft.queryOptions({
        input: { sourceEntity: entity, targetEntity: target, docEntries: rows.map((r) => Number(r.DocEntry)) },
      }),
      retry: false,
    }),
    onSuccess: (_, target) => void navigate({
      to: "/$slug/$entity",
      params: { entity: target },
      search: { from: entity, docs: rows.map((r) => r.DocEntry).join(",") },
      hash: "copy",
    }),
    onError: (e) => void errorBox({ title: i18n.getText("ADMIN_COPY_TO"), message: e.message }),
  });
  if (!flows.length && !steps.length) return null;
  const partners = new Set(rows.map((r) => r.CardCode)).size;
  // B1 copies nothing out of a closed document; a list view without the status column reads open.
  const closed = rows.some((r) => r.DocumentStatus === "bost_Close");
  return (
    <>
      <ToolbarButton ref={opener} icon="copy" endIcon="slim-arrow-down" design="Transparent"
        disabled={disabled || closed || partners !== 1 || draft.isPending}
        tooltip={closed ? i18n.getText("ADMIN_COPY_ONLY_OPEN")
          : partners > 1 ? i18n.getText("ADMIN_COPY_ONE_PARTNER") : undefined}
        accessibilityAttributes={{ hasPopup: "menu", expanded: open }}
        onClick={() => setOpen(true)} text={i18n.getText("ADMIN_COPY_TO")} />
      {/* On the body: the button sits in a Toolbar, which takes toolbar items only. */}
      {open ? createPortal(
        <Menu open opener={opener.current} onClose={() => setOpen(false)}
          onItemClick={(e) => {
            const { target, step } = (e.detail.item as HTMLElement).dataset;
            if (step) return onStep?.(step);
            draft.mutate(target!);
          }}>
          {flows.map((f) => (
            <MenuItem key={f.target} data-target={f.target} text={TARGET[f.target] ? i18n.getText(TARGET[f.target]!) : f.label} />
          ))}
          {flows.length && steps.length ? <MenuSeparator /> : null}
          {steps.map((s) => (
            <MenuItem key={s} data-step={s} icon={stepIcon({ key: s })} text={stepLabel({ key: s }, (k) => ui.getText(k))} />
          ))}
        </Menu>, document.body) : null}
    </>
  );
}

/** quotations.move: a portal customer's answer, recorded by staff (movesFor). Declining asks an optional note,
 *  which goes on the timeline. Everything the step changes refetches: the lists, the board, the page. */
function useMoveTo() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const qc = useQueryClient();
  const mutation = useMutation(orpc.quotations.move.mutationOptions({
    onSuccess: () => void qc.invalidateQueries({ queryKey: orpc.quotations.key() }),
    onError: (e) => void errorBox({ title: i18n.getText("QUOTATION_ACTION_FAILED"), message: e.message }),
  }));
  const run = async (id: string, to: string) => {
    const label = stepLabel({ key: to }, (k) => ui.getText(k));
    let note: string | null | undefined;
    if (to === "declined") {
      note = await promptNote({ title: i18n.getText("QUOTATION_DECLINE_TITLE", label), actionText: label, message: i18n.getText("QUOTATION_DECLINE_MESSAGE") });
      if (note === null) return false;
    }
    await mutation.mutateAsync({ id, to, ...(note ? { note } : {}) });
    toast(i18n.getText("QUOTATION_TOAST_MOVED", label));
    return true;
  };
  /** Resolves whether it moved: a declined note's Cancel, or a refusal (its message box), did not. */
  return { run: (id: string, to: string) => run(id, to).catch(() => false), pending: mutation.isPending };
}

/** A SAP quotation's Copy to, the answers staff may record on a portal customer's quotation in the same menu
 *  (quotations.moves, by DocEntry), Duplicate (the create form filled from it) and Close. */
function QuotationCopyTo({ ctx, docEntry }: { ctx: HeaderActionContext; docEntry: number }) {
  const i18n = useI18n();
  const navigate = useNavigate({ from: "/$slug" });
  const side = useQuery(orpc.quotations.moves.queryOptions({ input: { docEntry } })).data;
  const mover = useMoveTo();
  return (
    <>
      <ToolbarButton design="Transparent" icon="copy" text={i18n.getText("QUOTATION_DUPLICATE")}
        onClick={() => void navigate({ to: "/$slug/$entity", params: { entity: "Quotations" }, hash: "create", search: { duplicate: String(docEntry) } })} />
      <CopyTo entity="Quotations" flows={ctx.constraints?.flows ?? []} rows={[ctx.formData]} disabled={mover.pending}
        steps={side?.moves} onStep={(to) => mover.run(side!.id!, to)} />
      {ctx.constraints?.writable ? <CloseQuotations rows={[ctx.formData]} /> : null}
    </>
  );
}

/** Print and Copy to on the Object Page; gone while editing (they act on the stored document). */
function DocumentActions({ entity, ctx }: { entity: string; ctx: HeaderActionContext }) {
  if (ctx.isNew || ctx.isEditMode) return null;
  const docEntry = Number(ctx.formData.DocEntry);
  return (
    <>
      {ctx.constraints?.printable ? (
        <PrintActions entity={entity} docEntry={docEntry} />
      ) : null}
      {entity === "Quotations" ? <QuotationCopyTo ctx={ctx} docEntry={docEntry} />
        : <CopyTo entity={entity} flows={ctx.constraints?.flows ?? []} rows={[ctx.formData]} />}
    </>
  );
}

const TOTALS: CSSProperties = {
  display: "grid", gridTemplateColumns: "auto auto auto", justifyContent: "end", justifyItems: "end", alignItems: "baseline",
  columnGap: "1.5rem", rowGap: "0.5rem", width: "100%", paddingBlockStart: "0.75rem", fontVariantNumeric: "tabular-nums",
};
const STRONG: CSSProperties = { fontWeight: "bold" };

/** SAP's document footer under the lines, right-aligned: label, the discount's percent, amount (totals.ts). */
function DocumentTotals({ entity, doc }: { entity: string; doc: Row }) {
  const i18n = useI18n();
  const { currency, rows } = documentTotals(entity, doc, useCurrency());
  const percent = numberFormat(formatLocale(), { style: "percent", maximumFractionDigits: 2 });
  return (
    <div role="group" aria-label={i18n.getText("ADMIN_TOTALS")} style={TOTALS}>
      {rows.map((r) => {
        const strong = r.key === "ADMIN_TOTAL" ? STRONG : undefined;
        return (
          <Fragment key={r.key}>
            <Label showColon style={{ justifySelf: "start", ...strong }}>{i18n.getText(r.key)}</Label>
            <Text>{r.percent === undefined ? "" : percent.format(r.percent / 100)}</Text>
            <Text style={strong}>{money(r.amount, currency)}</Text>
          </Fragment>
        );
      })}
    </div>
  );
}

const plusDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return toIsoDay(d);
};

/** Newest first — DocEntry, not DocNum, which restarts per series. */
const NEWEST = [{ field: "DocEntry", direction: "desc" as const }];

/** No SAP field: the server turns it into SalesPersonCode against the caller's own sales employee
 *  (the user menu's pick) — the seeded "Assigned to me" view filters on it. */
export const MINE_FILTER: FilterField = {
  key: "mine", label: "Assigned to me", type: "enum", visible: false,
  options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }],
};

export function documentFeature(entity: string, o: {
  /** plural, the list's title */
  label: string;
  /** singular, lower case: "New <one>" */
  one: string;
  icon: string;
}): EntityFeature {
  return {
    entity,
    label: o.label,
    icon: o.icon,
    keyField: "DocEntry",
    list: {
      tableId: `b1:${entity}`,
      title: o.label,
      columns: [
        { key: "DocNum", width: 110 },
        { key: "CardCode", width: 140, groupable: true, linkConfig: { route: "/BusinessPartners" } },
        { key: "CardName", groupable: true },
        { key: "DocDate", width: 120 },
        { key: "DocDueDate", width: 120 },
        { key: "NumAtCard" },
        { key: "SalesPersonCode", width: 160, groupable: true },
        { key: "DocumentStatus", width: 120, groupable: true },
        { key: "DocTotal", width: 150, unitField: "DocCurrency" },
      ],
      filterFields: [
        { key: "DocNum", exact: true },
        { key: "CardCode", cfl: { dialogConfig: cfl.customers() } },
        { key: "DocDate" },
        { key: "DocumentStatus" },
        MINE_FILTER,
      ],
      // All / Open / Assigned to me are the workspace's seeded shared views (server ui-views.ts);
      // Standard is the fallback when an admin takes their default away.
      systemViews: [{ key: "default", name: "Standard", isDefault: true, state: { sortBy: NEWEST } }],
    },
    // The grid, filter and form show the sales employee's name, not B1's number.
    codeNames: { SalesPersonCode: { entitySet: "SalesPersons", value: "SalesEmployeeCode", label: "SalesEmployeeName" } },
    detail: {
      header: {
        titleField: "DocNum",
        subtitleFields: ["CardName"],
        createTitle: `New ${o.one}`,
        facets: [
          { field: "DocumentStatus", type: "status", statusMapping: DOCUMENT_STATUS },
          { field: "DocDueDate", type: "date" },
          { field: "DocTotal", type: "numeric", unitField: "DocCurrency" },
        ],
        actions: (ctx) => <DocumentActions entity={entity} ctx={ctx} />,
      },
      sections: [
        {
          id: "general",
          label: "General",
          groups: [
            {
              id: "customer",
              label: "Customer",
              fields: [
                {
                  key: "CardCode", cfl: { dialogConfig: cfl.customers() }, link: true,
                  onRowSelect: (row) => ({ CardName: row.CardName ?? null }),
                },
                { key: "CardName", readonly: true },
                { key: "NumAtCard" },
                { key: "SalesPersonCode", cfl: { dialogConfig: cfl.salesPersons() } },
              ],
            },
            {
              id: "dates",
              label: "Dates",
              fields: [
                { key: "DocDate" }, { key: "DocDueDate" }, { key: "DocumentStatus", readonly: true },
                { key: "Comments", controlType: "textarea" },
              ],
            },
          ],
        },
        {
          id: "lines",
          label: "Lines",
          table: {
            key: "DocumentLines",
            // A line that moved on to another document (copied, closed) is SAP's history: never changed or
            // deleted (document-lines-edit spec §6.1). A closed document's are all closed, and it takes no new one.
            rowLocked: (line, doc) => doc.DocumentStatus === "bost_Close"
              || ((doc.DocumentLines as Row[] | undefined) ?? []).some((b) => b.LineNum === line.LineNum && line.LineNum != null && movedOn(b)),
            fixedRows: (doc) => doc.DocumentStatus === "bost_Close",
            // SAP's totals are the saved document's: not while editing (or creating), when the lines no longer match them.
            footer: (ctx) => (ctx.isEditMode ? null : <DocumentTotals entity={entity} doc={ctx.formData} />),
            columns: [
              { key: "VisualOrder", width: 60, readonly: true },
              // Only a quotation has alternative lines: B1 leaves them out of DocTotal (an offer's options).
              ...(entity === "Quotations" ? [{ key: "LineType", width: 60, readonly: true }] : []),
              {
                // A floor of its own: the grid's default (100px) leaves a value help's code a few characters.
                key: "ItemCode", width: 160, minWidth: 160, cflConfig: cfl.salesItems(), linkConfig: { route: "/Items" },
                // The old item's price is not the new one's: cleared, SAP prices the line on Save (§6.1).
                onRowSelect: (row) => ({ ItemDescription: row.ItemName ?? null, UnitPrice: null }),
              },
              { key: "ItemDescription" },
              { key: "Quantity", width: 110 },
              { key: "RemainingOpenQuantity", width: 110, readonly: true },
              { key: "WarehouseCode", width: 120, cflConfig: cfl.warehouses() },
              { key: "UnitPrice", width: 120 },
              { key: "LineTotal", width: 130, readonly: true },
              { key: "LineStatus", width: 110, readonly: true },
              // Offered in the grid's settings. The calculated ones are SAP's, never sent.
              { key: "ShipDate", width: 120, hidden: true },
              { key: "UoMCode", width: 100, hidden: true },
              { key: "VatGroup", width: 100, hidden: true },
              { key: "Price", width: 120, hidden: true, readonly: true },
              { key: "GrossTotal", width: 130, hidden: true, readonly: true },
              { key: "OpenAmount", width: 130, hidden: true, readonly: true },
              { key: "ProjectCode", width: 120, hidden: true },
              { key: "FreeText", hidden: true },
              // Configured lines (configure-lines spec §5.3): the line's own dimensions, which a model's formulas
              // read (lines_Width1…); the part a configured line becomes on the order copy, whose value help fills
              // the line from a sales item but keeps a code SAP lacks (a new part); its configuration and the
              // price it gave. A UDF column shows where SAP has the field.
              { key: "Width1", width: 110, hidden: true },
              { key: "Lengh1", width: 110, hidden: true },
              {
                key: "U_CF_ItemCode", width: 160, minWidth: 160, hidden: true, cflMustExist: false,
                cflConfig: cfl.salesItems({ columns: [
                  { key: "ItemCode", width: 160 }, { key: "ItemName" },
                  { key: "SalesUnitLength", hidden: true }, { key: "SalesUnitWidth", hidden: true },
                ] }),
                onRowSelect: (row) => ({
                  ItemDescription: row.ItemName ?? null, Lengh1: row.SalesUnitLength ?? null, Width1: row.SalesUnitWidth ?? null,
                }),
              },
              { key: "U_CF_Config", width: 120, hidden: true, readonly: true },
              { key: "U_CF_CalcPrice", width: 130, hidden: true, readonly: true },
            ],
          },
        },
      ],
      // B1 refuses a document without a valid-until date; today + 30 is the usual quote validity.
      createDefaults: () => ({ DocDate: plusDays(0), DocDueDate: plusDays(30) }),
    },
  };
}
