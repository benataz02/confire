import { useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Button, CheckBox, Input, Option, Select } from "@ui5/webcomponents-react";
import {
  cellDefault, columnOptions, requiredColumn, COST_COL, ITEM_COL, PRICE_COL, QTY_COL,
  type ResolvedTable, type RowMoney, type TableColumn, type TableDef, type Val,
} from "@confire/config-engine";
import { CflField } from "../cfl/CflField.tsx";
import { cfl, type QueryScope } from "../cfl/cfl-configs.ts";
import { CELL_TEXT, Grid, type CellTemplate, type GridState } from "../list-report/Grid.tsx";
import type { ListColumn } from "../types.ts";
import type { FieldMark } from "./ConfiguratorForm.tsx";
import { displayValue } from "./formHelpers.ts";
import { addRow, pasteRows, removeRows, setCell, type Row } from "./configTableOps.ts";
import { money as fmtMoney } from "../format/money.ts";
import { useUiI18n } from "../i18n.ts";
import { useUiSource } from "../source.tsx";

/** The stored row's position, carried on the grid row: Grid hands back row objects (a cell, the
 *  selection), and both have to name the stored row they mean. Not an identifier, so no column
 *  key can collide with it. */
const IDX = "#i";

/** An editor owns its keys. AnalyticalTable's keyboard navigation takes Arrow/Home/End off any
 *  focused cell — caret moves and the value help's type-ahead included — and Enter selects the
 *  row. Grid has no useF2CellEdit (the hook that turns that off while editing), so a cell stops
 *  them before they reach the table. */
const ownKeys = (e: KeyboardEvent) => e.stopPropagation();

/** Formula results are raw floats; trim the noise without pretending to a currency. */
const show = (v: Val): string =>
  v === null || v === undefined ? "—" : typeof v === "number" ? String(Number(v.toFixed(4))) : String(v);

const header = (c: TableColumn) => c.label + (c.unit ? ` (${c.unit})` : "");

/** A display cell keeps the row's height: two lines, cut with an ellipsis, the whole value on hover
 *  (Grid's CELL_TEXT). A bare Text wraps (maxLines is unbounded) and spills out of the row. */
/** A column's narrowest width: its control's, or its header's when that is wider.
 *  ponytail: the header is guessed at 8px a character; measure it if headers come out cut. */
const floor = (label: string, control: number) => Math.max(control, label.length * 8 + 40);

const CellText = ({ text }: { text: string }) => <span className={CELL_TEXT} title={text}>{text}</span>;

/**
 * The one table component for both roles. An `items` table becomes n quotation lines; a `calc`
 * table only feeds sums into the model's formulas — the difference is entirely in what the server
 * does with the rows, so the editing surface is identical.
 *
 * Controlled, like ConfiguratorForm: rows in, rows out. Every computed cell is the server's — a
 * formula cell shows `evaluated`, the rows the last answer evaluated. Each cell commits on change
 * (blur, Enter, a pick), never per keystroke: a commit is a call. The cell controls follow
 * ConfiguratorForm.control()'s branch order so a column and a parameter of the same type look and
 * behave the same.
 */
export function ConfigTable({ def, rows, evaluated, tables, onChange, disabled, readOnly, querySource, money, formulaOverride, actions, cellMark }: {
  def: TableDef;
  /** the stored rows — what the user typed, a pending edit included */
  rows: Row[];
  /** the rows as the server evaluated them, formula cells filled in */
  evaluated: Record<string, Val>[];
  /** the display tables: option cells' lists, query cells' first page */
  tables: Record<string, ResolvedTable>;
  onChange: (rows: Row[]) => void;
  disabled?: boolean;
  /** quoted/locked: cells are Text, add/delete are gone. See ConfiguratorForm. */
  readOnly?: boolean;
  querySource: QueryScope;
  /** Cost/price per row for an `items` grid; null = the columns with nothing in them yet. Absent =
   *  no money columns at all, which is how the builder preview and the portal stay free of cost. */
  money?: { batchQty: number; rows: (RowMoney | null)[] } | null;
  /** a formula cell can be typed over (a salesperson's override); off, it is read-only (a client) */
  formulaOverride?: boolean;
  /** toolbar controls before Add/Delete, kept when read-only: the items grid's batch picker */
  actions?: ReactNode;
  /** the staff app's assistant mark on a cell (ConfiguratorForm's `marks`, by `<table>:<row>:<column>`) */
  cellMark?: (row: number, col: string) => FieldMark | undefined;
}) {
  // Off `me`, not off a prop: the currency is the tenant's, identical for every table on the page,
  // so threading it down from the model was carrying a constant through four components.
  const i18n = useUiI18n();
  const currency = useUiSource().useCurrency();
  // An items grid is never capped and never empty: its rows are the quotation's lines.
  const maxRows = def.role === "calc" ? def.maxRows : undefined;
  const atMax = maxRows !== undefined && rows.length >= maxRows;
  const minRows = def.role === "calc" ? (def.minRows ?? 0) : 1;

  // Two runtime columns on an items grid: what the row costs and what it sells for, per unit, so
  // margin is readable without arithmetic. Neither is a declared column — the cost is never stored
  // and the price is stored only once someone types over it. Shown while `money` is null too (as
  // "—"): a column appearing when the first calculation lands would rebuild every Grid cell, and
  // take the focus out of whatever input the salesperson is typing in.
  const showMoney = def.role === "items" && money !== undefined;
  // The quantity the two figures were priced at — see qtyLabel.
  const at = money?.batchQty ? ` (${i18n.getText("UI_QUANTITY", String(money.batchQty))})` : "";
  const costHeader = `${i18n.getText("UI_UNIT_COST")}${at}`;
  const priceHeader = `${i18n.getText("UI_UNIT_PRICE")}${at}`;
  const moneyText = (n: number | undefined) => (n === undefined ? "—" : fmtMoney(n, currency));

  const priceCell = (ri: number) => {
    // Same contract a formula cell's override follows: the split until someone types, and the
    // clear icon hands it back. The stored cell is what the user typed (the server refuses anything
    // but a price of 0 or more), so it shows as typed until the answer prices it.
    const stored = rows[ri]?.[PRICE_COL];
    const overridden = typeof stored === "number";
    const value = overridden ? stored : money?.rows[ri]?.unitPrice;
    if (readOnly) return <CellText text={moneyText(value)} />;
    return (
      <Input style={{ width: "100%" }} type="Number" accessibleName={priceHeader}
        value={value === undefined ? "" : show(value)}
        showClearIcon={overridden} valueState={overridden ? "Information" : "None"}
        valueStateMessage={<div>{i18n.getText("UI_HAND_PRICE")}</div>}
        disabled={disabled}
        onChange={(e) => {
          const raw = e.target.value ?? "";
          const next = raw === "" ? null : Number(raw);
          if (next !== (stored ?? null)) onChange(setCell(rows, ri, PRICE_COL, next));
        }} />
    );
  };

  const cell = (ri: number, c: TableColumn) => {
    const stored = rows[ri]?.[c.key];
    const set = (v: Val) => onChange(setCell(rows, ri, c.key, v));
    // A computed column is an override, not a lock: the cell shows what the formula says until
    // someone types over it, and clearing it hands the row back to the formula. Both states live
    // in the same cell, so `stored != null` is the whole "is this one overridden" question —
    // evalTableRows applies the same rule server-side, which is what makes the quote agree.
    const computed = c.cell.kind === "formula";
    const overridden = computed && stored !== undefined && stored !== null;
    // An unpicked select reads as its first option (cellDefault). A query pick stays unset:
    // that control is a value help, and the cached first row is not a choice.
    const select = c.cell.kind === "options" && c.cell.ref.source !== "query";
    const value = computed ? (overridden ? stored : evaluated[ri]?.[c.key] ?? null)
      : select ? stored ?? cellDefault(c, tables) : stored;
    // The column's own flag and the cell's emptiness: the asterisk and the red, as on a field.
    const req = requiredColumn(def, c);
    const blank = req && (value === undefined || value === null || value === "");
    const mark = cellMark?.(ri, c.key);
    const ai = mark?.kind === "assistant" ? mark : undefined;

    if (readOnly || (computed && !formulaOverride)) {
      if (computed) return <CellText text={show(value ?? null)} />;
      if (c.type === "boolean")
        return <CellText text={displayValue(stored, [{ value: true, label: i18n.getText("UI_YES") }, { value: false, label: i18n.getText("UI_NO") }])} />;
      if (c.cell.kind === "options") {
        // Items grid: the stored code is what rides to SAP; don't swap it for the lookup label.
        const opts = def.role === "items" ? [] : columnOptions(c, tables);
        return <CellText text={displayValue(value, opts)} />;
      }
      return <CellText text={displayValue(stored, [])} />;
    }

    if (c.type === "boolean")
      return (
        // ponytail: a computed boolean has no "clear" — a checkbox cannot hold three states. Ticking
        // one overrides it for good; give it a Select if a model ever needs to un-override.
        <CheckBox checked={value === true} disabled={disabled} accessibleName={header(c)}
          onChange={(e) => set(e.target.checked)} />
      );

    if (c.cell.kind === "options" && c.cell.ref.source === "query") {
      const ref = c.cell.ref;
      const canonical = tables[ref.table];
      // An items grid shows the code (plain mode): the stored code is what rides to SAP. The server
      // binds the picked row's other columns from the stored cell, even off the first page. Its item
      // code may be a part with no SAP item yet (quoted on the model's quote item, config-quote.ts),
      // so a code the list lacks is not an error there.
      return (
        <CflField
          config={{ dialogConfig: cfl.masterdataQuery(querySource, ref, canonical, { title: header(c), showValue: def.role === "items" }) }}
          mustExist={!(def.role === "items" && c.key === ITEM_COL)}
          value={stored ?? null} disabled={disabled} required={req} accessibleName={header(c)} commitOnly
          onValueChange={(nv) => {
            const next = nv === undefined || nv === "" ? null : (nv as Val);
            if (next !== (stored ?? null)) set(next);
          }} />
      );
    }

    if (c.cell.kind === "options") {
      const opts = columnOptions(c, tables);
      return (
        <LazySelect opts={opts} style={{ width: "100%" }} disabled={disabled} required={req}
          valueState={blank ? "Negative" : "None"} valueStateMessage={<div>{i18n.getText("UI_REQUIRED", header(c))}</div>}
          value={value === undefined || value === null ? "" : JSON.stringify(value)}
          onChange={(e) => {
            const j = (e.detail.selectedOption as HTMLElement).dataset.j;
            set(j === undefined || j === "" ? null : (JSON.parse(j) as Val));
          }} />
      );
    }

    return (
      // A formula's result shows as it is: a Number input blanks text, which made a text-yielding
      // formula in a number column look like it computed nothing.
      <Input style={{ width: "100%" }} type={c.type === "number" && typeof value !== "string" ? "Number" : "Text"}
        accessibleName={header(c)} required={req}
        value={value === undefined || value === null ? "" : computed ? show(value) : String(value)}
        // The clear icon IS the revert, and the value state is how a hand-typed number is told
        // apart from a calculated one at a glance. A cell the assistant wrote and nobody changed
        // since says so, with its source, rather than "by hand".
        // ponytail: input and formula cells only; a value-help or select cell carries no mark yet.
        showClearIcon={overridden} valueState={overridden || ai ? "Information" : blank ? "Negative" : "None"}
        valueStateMessage={<div>{ai ? i18n.getText(overridden ? "UI_AI_FORMULA" : "UI_AI_CELL", ai.tip)
          : overridden ? i18n.getText("UI_HAND_FORMULA") : i18n.getText("UI_REQUIRED", header(c))}</div>}
        disabled={disabled}
        onChange={(e) => {
          const raw = e.target.value ?? "";
          const next = raw === "" ? null : c.type === "number" ? Number(raw) : raw;
          if (next !== (stored ?? null)) set(next);
        }} />
    );
  };

  // The declared columns, then the two money ones. Not sortable: row order is the quotation's line
  // order, and Grid's sort is a server's job it would only ask the view to do.
  // Columns share the width out but never below a floor: past every floor the grid scrolls sideways
  // and a cell cuts what does not fit with an ellipsis, rather than squeezing to the table's 60px.
  // The floor is static (the header and the control), never the cell text, which would change per
  // commit and rebuild every cell.
  // A sole items row ships the batch quantity itself (evalTableRows), so its quantity has nothing to say.
  const soleItem = def.role === "items" && rows.length === 1;
  const columns = useMemo<ListColumn[]>(() => [
    ...def.columns.filter((c) => !(soleItem && c.key === QTY_COL)).map((c) => ({
      key: c.key, label: header(c), type: c.type, sortable: false, required: !readOnly && requiredColumn(def, c),
      // a value help carries two icons beside its code
      minWidth: floor(header(c), !readOnly && c.cell.kind === "options" && c.cell.ref.source === "query" ? 200 : 140),
    })),
    ...(showMoney ? [
      { key: COST_COL, label: costHeader, type: "number" as const, sortable: false, minWidth: floor(costHeader, 140) },
      { key: PRICE_COL, label: priceHeader, type: "number" as const, sortable: false, minWidth: floor(priceHeader, 140) },
    ] : []),
  ], [def, readOnly, showMoney, costHeader, priceHeader, soleItem]);
  const state = useMemo<GridState>(() => ({ columns: columns.map((c) => c.key), sortBy: [], groupBy: [] }), [columns]);
  const data = useMemo(() => rows.map((r, i) => ({ ...r, [IDX]: i })), [rows]);

  // Grid builds one Cell component per column off `cellTemplates`, so a new template is a new
  // component type to React and remounts the input under the cursor. The templates therefore live
  // as long as the column set does and read this render's cells through the ref.
  const render = useRef<(ri: number, key: string) => ReactNode>(null);
  render.current = (ri, key) =>
    key === COST_COL ? <CellText text={moneyText(money?.rows[ri]?.unitCost)} />
    : key === PRICE_COL ? priceCell(ri)
    : cell(ri, def.columns.find((c) => c.key === key)!);
  const cellTemplates = useMemo(
    () => Object.fromEntries(columns.map((c): [string, CellTemplate] => [c.key, (row) => (
      <div style={{ width: "100%" }} onKeyDown={ownKeys}>{render.current?.(row[IDX] as number, c.key)}</div>
    )])),
    [columns],
  );

  const editable = !readOnly && !disabled;
  return (
    <div
      onPaste={(e) => {
        const text = e.clipboardData.getData("text");
        // Only a grid becomes new rows; a single value belongs in the cell being pasted into.
        if (!/[\t\n]/.test(text) || disabled || readOnly) return;
        e.preventDefault();
        onChange(pasteRows(rows, def, text, maxRows));
      }}>
      <Grid title={def.title || def.key} columns={columns} state={state} rows={data} fill={false}
        cellTemplates={cellTemplates}
        noDataText={i18n.getText("UI_NO_ROWS")}
        // Delete works on the selection — the Grid idiom — so a read-only grid has none to make.
        selectionMode={editable ? "Multiple" : "None"}
        toolbarActions={readOnly && !actions ? undefined : (sel) => readOnly ? actions : (
          <>
            {actions}
            <Button icon="add" design="Transparent" disabled={disabled || atMax}
              onClick={() => onChange(addRow(rows))}>{i18n.getText("UI_ADD_ROW")}</Button>
            {/* Copies land at the end, like a new row: positions above stay put, so the selection
                still names the rows it did. Stored cells only — a formula cell nobody typed over
                stays absent and the copy follows the formula too. */}
            <Button icon="copy" design="Transparent"
              disabled={!editable || !sel.rows.length || (maxRows !== undefined && rows.length + sel.rows.length > maxRows)}
              onClick={() => {
                const picked = sel.rows.map((r) => r[IDX] as number).sort((a, b) => a - b);
                onChange([...rows, ...picked.map((i) => ({ ...rows[i] }))]);
              }}>{i18n.getText("UI_DUPLICATE")}</Button>
            <Button icon="delete" design="Transparent"
              disabled={!editable || !sel.rows.length || rows.length - sel.rows.length < minRows}
              onClick={() => {
                const gone = new Set(sel.rows.map((r) => r[IDX] as number));
                // row ids are positions, so a kept selection would land on the rows that moved up
                sel.clear();
                onChange(removeRows(rows, gone));
              }}>{i18n.getText("UI_DELETE")}</Button>
          </>
        )} />
    </div>
  );
}

/** A cell's Select with only its shown option until it is first focused: a table drew every row's
 *  whole list (up to 200 options each) though one opens at a time. Focus comes before the click or key
 *  that opens the list, so the list is whole by then. */
function LazySelect({ opts, value, ...props }: Omit<ComponentProps<typeof Select>, "children"> & {
  opts: { value: Val; label: string }[];
  value: string;
}) {
  const [all, setAll] = useState(false);
  // Each option keeps its index as its key, so the shown one stays the same element when the rest arrive.
  const indexed = opts.map((o, i) => ({ o, i, j: JSON.stringify(o.value) }));
  const picked = indexed.filter((x) => x.j === value).slice(0, 1);
  const shown = all ? indexed : picked.length ? picked : indexed.slice(0, 1);
  return (
    <Select {...props} value={value} onFocus={(e) => { setAll(true); props.onFocus?.(e); }}>
      {/* A select with options always holds one: an empty choice would only snap back to the first. */}
      {opts.length ? null : <Option value="" data-j="">—</Option>}
      {shown.map(({ o, i, j }) => <Option key={i} value={j} data-j={j}>{o.label}</Option>)}
    </Select>
  );
}

