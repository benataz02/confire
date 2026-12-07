import type { CSSProperties, ReactNode } from "react";
import {
  Icon, Label, ObjectStatus, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, TableRowAction, Text, Title, Toolbar,
  ToolbarButton, ToolbarSpacer,
} from "@ui5/webcomponents-react";
import type { ViewLine } from "@confire/db/schema";
import { useUiI18n } from "../i18n.ts";
import { formatValue } from "../format/format.ts";
import { money } from "../format/money.ts";
import { FormField } from "../object-page/FormField.tsx";
import { GridForm } from "../list-report/Grid.tsx";
import { dropTarget, moveLine } from "./lines.ts";

// A quotation's lines (quotations spec §5.2), for both apps: the `lines` section template of the Quotations
// object page. Plain lines (an existing item, a new item) are edited in place; a configured block is a header
// row (its name and model, Open/Duplicate/Remove) over its lines, which are its configuration's and read-only
// here: Open edits them in the configurator. Alternative lines (a block's extra quantities) are marked. The
// form holds the lines as read (`ViewLine[]`) and gets them back edited; lines.ts turns them into the save.
// A UI5 Table, not the object page's AnalyticalTable grid: a block's rows are a group of their own, and the
// lines are a few dozen at most.

type Plain = Extract<ViewLine, { kind: "item" | "new" }>;

const NUM: CSSProperties = { width: "100%", textAlign: "end" };
// ponytail: a TableGroupRow draws text only (no actions, no cells), so a block's header is a plain row in the
// group header's colours; re-check when UI5's group row takes actions.
const BLOCK_ROW: CSSProperties = { background: "var(--sapList_TableGroupHeaderBackground)" };

// A plain line's React key: lines carry no id while unsaved, so a key follows the line object — moved and
// deleted lines keep theirs, an edited line hands its own to its replacement (`set`). Lines read anew (after
// a save) get new keys, which is a fresh table anyway.
const KEYS = new WeakMap<object, string>();
let lastKey = 0;
const keyOf = (l: object) => {
  let k = KEYS.get(l);
  if (!k) KEYS.set(l, (k = `l${++lastKey}`));
  return k;
};

export function QuotationLines({
  lines, editable, prices, posted, currency, modelName, onChange, onAddItem, onAddNew, onAddBlock, onOpenBlock, onDuplicateBlock, onRemoveBlock,
}: {
  lines: ViewLine[];
  editable: boolean;
  /** Prices show, and while editable a plain line's price is typed (staff; empty = SAP's price on post) and a
   *  new item's code with it. Off in a portal draft: no price typed, and only a block's indicative prices
   *  (the server's) show. */
  prices: boolean;
  /** SAP's lines (a reopened quotation): an update neither drops nor reorders them, so neither is offered */
  posted?: boolean;
  currency?: string;
  /** a block's model as words; the id is all the view carries */
  modelName?: (modelId: string) => string | undefined;
  onChange: (lines: ViewLine[]) => void;
  onAddItem: () => void;
  onAddNew: () => void;
  /** absent: no Add configured product (no Configurator) */
  onAddBlock?: () => void;
  /** a block's configurator page */
  onOpenBlock: (configId: string) => void;
  onDuplicateBlock?: (configId: string) => void;
  onRemoveBlock?: (configId: string) => void;
}) {
  const i18n = useUiI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const showPrices = prices || lines.some((l) => (l.kind === "block" ? l.lines.some((x) => x.UnitPrice !== null) : l.UnitPrice !== null));
  const typePrice = editable && prices;
  const movable = editable && !posted && lines.length > 1;
  const amount = (n: number | null) => (n === null ? "" : money(n, currency));

  const set = (i: number, patch: Partial<Plain>) => {
    const next = [...lines];
    // A changed quantity or price leaves the total to the server, the one source of every figure.
    const stale = "Quantity" in patch || "UnitPrice" in patch ? { LineTotal: null } : {};
    next[i] = { ...(lines[i] as Plain), ...patch, ...stale };
    KEYS.set(next[i]!, keyOf(lines[i]!));
    onChange(next);
  };
  const cell = (i: number, key: "ItemDescription" | "Quantity" | "UnitPrice" | "code", type: "string" | "number", value: unknown,
    label: string, o: { placeholder?: string; error?: string; maxLength?: number } = {}) => (
    <FormField inline editable field={{ key, label, type, placeholder: o.placeholder, validators: o.maxLength ? { maxLength: o.maxLength } : undefined }}
      value={value} formData={{}} error={o.error}
      // A cleared quantity is NaN, not 0: the field stays empty while the user retypes (and flags it).
      onChange={(v) => set(i, key === "Quantity" ? { Quantity: (v as number | null) ?? Number.NaN }
        : key === "UnitPrice" ? { UnitPrice: v as number | null }
        : key === "code" ? { code: (v as string | null) || null }
        : { ItemDescription: (v as string | null) ?? "" })} />
  );

  let no = 0;
  const rows: ReactNode[] = [];
  lines.forEach((l, i) => {
    if (l.kind === "block") {
      const model = modelName?.(l.modelId);
      const status = !l.calculated ? t("UI_LINES_NOT_CALCULATED") : l.issue;
      rows.push(
        // aria-roledescription: announced as the block's header rather than one more row (unverified with UI5's row role)
        <TableRow key={`b:${l.configId}`} rowKey={`b${i}`} data-idx={i} movable={movable} style={BLOCK_ROW}
          aria-roledescription={t("UI_LINES_BLOCK")}
          actions={<>
            <TableRowAction data-act="open" icon={editable ? "edit" : "detail-view"} text={editable ? t("UI_EDIT") : t("UI_OPEN")} />
            {editable && onDuplicateBlock ? <TableRowAction data-act="duplicate" icon="copy" text={t("UI_DUPLICATE")} /> : null}
            {editable && onRemoveBlock ? <TableRowAction data-act="remove" icon="delete" text={t("UI_REMOVE")} /> : null}
          </>}>
          <TableCell><Icon name="action-settings" accessibleName={t("UI_LINES_BLOCK")} /></TableCell>
          <TableCell><Text style={{ fontFamily: "var(--sapFontBoldFamily)" }}>{l.name.trim() || t("UI_LINES_BLOCK")}</Text></TableCell>
          <TableCell>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
              {model ? <Label>{model}</Label> : null}
              {status ? <ObjectStatus state="Critical" showDefaultIcon>{status}</ObjectStatus> : null}
            </div>
          </TableCell>
          <TableCell />
          {showPrices ? <><TableCell /><TableCell /></> : null}
        </TableRow>,
      );
      l.lines.forEach((x, j) => {
        no += 1;
        rows.push(
          <TableRow key={`b:${l.configId}:${j}`} rowKey={`b${i}-${j}`} data-idx={i}>
            <TableCell><Text>{no}</Text></TableCell>
            <TableCell><Text>{x.ItemCode}</Text></TableCell>
            <TableCell>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
                <Text>{x.ItemDescription}</Text>
                {x.alternative ? <ObjectStatus inverted state="Information">{t("UI_LINES_ALTERNATIVE")}</ObjectStatus> : null}
              </div>
            </TableCell>
            <TableCell><Text style={NUM}>{formatValue(x.Quantity, "number")}</Text></TableCell>
            {showPrices ? <>
              <TableCell><Text style={NUM}>{amount(x.UnitPrice)}</Text></TableCell>
              <TableCell><Text style={NUM}>{amount(x.LineTotal)}</Text></TableCell>
            </> : null}
          </TableRow>,
        );
      });
      return;
    }
    no += 1;
    const isNew = l.kind === "new";
    // A line in SAP stays: an update never drops one.
    const deletable = editable && l.lineNum === null;
    rows.push(
      <TableRow key={keyOf(l)} rowKey={keyOf(l)} data-idx={i} movable={movable}
        actions={deletable ? <TableRowAction data-act="delete" icon="delete" text={t("UI_DELETE")} /> : undefined}>
        <TableCell><Text>{no}</Text></TableCell>
        <TableCell>
          {isNew && typePrice
            ? cell(i, "code", "string", l.code, t("UI_LINES_CODE"), { placeholder: t("UI_LINES_NEW"), maxLength: 50 })
            : isNew && !l.code
              ? <ObjectStatus inverted state="Information">{t("UI_LINES_NEW")}</ObjectStatus>
              : <Text>{isNew ? l.code : l.ItemCode}</Text>}
        </TableCell>
        <TableCell>
          {editable
            ? cell(i, "ItemDescription", "string", l.ItemDescription, t("UI_LINES_DESCRIPTION"), {
              maxLength: 100, error: isNew && !l.ItemDescription.trim() ? t("UI_LINES_DESCRIPTION_REQUIRED") : undefined,
            })
            : <Text>{l.ItemDescription}</Text>}
        </TableCell>
        <TableCell>
          {editable
            ? cell(i, "Quantity", "number", Number.isNaN(l.Quantity) ? null : l.Quantity, t("UI_LINES_QUANTITY"),
              { error: l.Quantity > 0 ? undefined : t("UI_LINES_QTY_POSITIVE") })
            : <Text style={NUM}>{formatValue(l.Quantity, "number")}</Text>}
        </TableCell>
        {showPrices ? <>
          <TableCell>
            {typePrice
              ? cell(i, "UnitPrice", "number", l.UnitPrice, t("UI_LINES_PRICE"), {
                placeholder: t("UI_LINES_SAP_PRICE"),
                // A SAP line's price cannot go back to SAP's own through an update (lineEdits sends none).
                error: l.lineNum !== null && l.UnitPrice === null ? t("UI_LINES_PRICE_REQUIRED") : undefined,
              })
              : <Text style={NUM}>{amount(l.UnitPrice)}</Text>}
          </TableCell>
          <TableCell><Text style={NUM}>{amount(l.LineTotal)}</Text></TableCell>
        </> : null}
      </TableRow>,
    );
  });

  const idxOf = (el: unknown) => {
    const v = (el as HTMLElement | null)?.dataset?.idx;
    return v === undefined ? undefined : Number(v);
  };
  // The widest row's actions: a block's Open (and Duplicate, Remove), a new line's Delete.
  const blockActions = 1 + (editable && onDuplicateBlock ? 1 : 0) + (editable && onRemoveBlock ? 1 : 0);
  const actions = Math.max(lines.some((l) => l.kind === "block") ? blockActions : 0,
    lines.some((l) => l.kind !== "block" && editable && l.lineNum === null) ? 1 : 0);

  return (
    <GridForm name={t("UI_LINES")}>
      <Toolbar design="Transparent">
        <Title level="H5">{lines.length ? t("UI_LINES_COUNT", String(no)) : t("UI_LINES")}</Title>
        <ToolbarSpacer />
        {editable ? <>
          <ToolbarButton design="Transparent" icon="add" text={t("UI_LINES_ADD_ITEM")} onClick={onAddItem} />
          <ToolbarButton design="Transparent" icon="add-product" text={t("UI_LINES_ADD_NEW")} onClick={onAddNew} />
          {onAddBlock ? <ToolbarButton design="Transparent" icon="action-settings" text={t("UI_LINES_ADD_BLOCK")} onClick={onAddBlock} /> : null}
        </> : null}
      </Toolbar>
      <Table accessibleName={t("UI_LINES")} overflowMode="Popin" noDataText={t("UI_NO_LINES")} rowActionCount={actions}
        headerRow={
          <TableHeaderRow sticky>
            <TableHeaderCell width="3.5rem" importance={1}><span>#</span></TableHeaderCell>
            <TableHeaderCell minWidth="9rem" importance={1}><span>{t("UI_LINES_ITEM")}</span></TableHeaderCell>
            <TableHeaderCell minWidth="12rem" importance={1}><span>{t("UI_LINES_DESCRIPTION")}</span></TableHeaderCell>
            <TableHeaderCell width="8rem" horizontalAlign="End"><span>{t("UI_LINES_QUANTITY")}</span></TableHeaderCell>
            {showPrices ? <>
              <TableHeaderCell width="9rem" horizontalAlign="End"><span>{t("UI_LINES_PRICE")}</span></TableHeaderCell>
              <TableHeaderCell width="9rem" horizontalAlign="End"><span>{t("UI_LINES_TOTAL")}</span></TableHeaderCell>
            </> : null}
          </TableHeaderRow>
        }
        onRowActionClick={(e) => {
          const i = idxOf(e.detail.row);
          const l = i === undefined ? undefined : lines[i];
          if (!l) return;
          const act = (e.detail.action as unknown as HTMLElement).dataset.act;
          if (l.kind === "block") {
            if (act === "open") onOpenBlock(l.configId);
            else if (act === "duplicate") onDuplicateBlock?.(l.configId);
            else if (act === "remove") onRemoveBlock?.(l.configId);
          } else if (act === "delete") onChange(lines.filter((_, j) => j !== i));
        }}
        onMoveOver={(e) => { if (movable && idxOf(e.detail.source.element) !== undefined) e.preventDefault(); }}
        onMove={(e) => {
          const from = idxOf(e.detail.source.element);
          const dst = idxOf(e.detail.destination.element);
          if (from === undefined || dst === undefined) return;
          const keyboard = e.detail.originalEvent instanceof KeyboardEvent;
          onChange(moveLine(lines, from, dropTarget(from, dst, e.detail.destination.placement === "After", keyboard)));
        }}>
        {rows}
      </Table>
    </GridForm>
  );
}
