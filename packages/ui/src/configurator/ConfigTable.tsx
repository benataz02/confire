import { useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { CheckBox, Input, Option, Select, ToolbarButton } from "@ui5/webcomponents-react";
import {
  cellDefault, columnOptions, requiredColumn,
  type ResolvedTable, type TableColumn, type TableDef, type Val,
} from "@confire/config-engine";
import { CflField } from "../cfl/CflField.tsx";
import { cfl, type QueryScope } from "../cfl/cfl-configs.ts";
import { CELL_TEXT, Grid, type CellTemplate, type GridState } from "../list-report/Grid.tsx";
import type { ListColumn } from "../types.ts";
import type { FieldMark } from "./ConfiguratorForm.tsx";
import { displayValue } from "./formHelpers.ts";
import { addRow, pasteRows, removeRows, setCell, type Row } from "./configTableOps.ts";
import { useUiI18n } from "../i18n.ts";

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
 * A model's calculation table: its rows feed sums into the model's formulas (`<table>_<col>`).
 *
 * Controlled, like ConfiguratorForm: rows in, rows out. Every computed cell is the server's — a
 * formula cell shows `evaluated`, the rows the last answer evaluated. Each cell commits on change
 * (blur, Enter, a pick), never per keystroke: a commit is a call. The cell controls follow
 * ConfiguratorForm.control()'s branch order so a column and a parameter of the same type look and
 * behave the same.
 */
export function ConfigTable({ def, rows, evaluated, tables, onChange, disabled, readOnly, querySource, formulaOverride, actions, cellMark }: {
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
  /** a formula cell can be typed over (a salesperson's override); off, it is read-only (a client) */
  formulaOverride?: boolean;
  /** toolbar controls before Add/Delete, kept when read-only */
  actions?: ReactNode;
  /** the staff app's assistant mark on a cell (ConfiguratorForm's `marks`, by `<table>:<row>:<column>`) */
  cellMark?: (row: number, col: string) => FieldMark | undefined;
}) {
  const i18n = useUiI18n();
  const maxRows = def.maxRows;
  const atMax = maxRows !== undefined && rows.length >= maxRows;
  const minRows = def.minRows ?? 0;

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
    const req = requiredColumn(c);
    const blank = req && (value === undefined || value === null || value === "");
    const mark = cellMark?.(ri, c.key);
    const ai = mark?.kind === "assistant" ? mark : undefined;

    if (readOnly || (computed && !formulaOverride)) {
      if (computed) return <CellText text={show(value ?? null)} />;
      if (c.type === "boolean")
        return <CellText text={displayValue(stored, [{ value: true, label: i18n.getText("UI_YES") }, { value: false, label: i18n.getText("UI_NO") }])} />;
      if (c.cell.kind === "options") return <CellText text={displayValue(value, columnOptions(c, tables))} />;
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
      // The server binds the picked row's other columns from the stored cell, even off the first page.
      return (
        <CflField
          config={{ dialogConfig: cfl.masterdataQuery(querySource, ref, canonical, { title: header(c) }) }}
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

  // The declared columns. Not sortable: Grid's sort is a server's job it would only ask the view to do.
  // Columns share the width out but never below a floor: past every floor the grid scrolls sideways
  // and a cell cuts what does not fit with an ellipsis, rather than squeezing to the table's 60px.
  // The floor is static (the header and the control), never the cell text, which would change per
  // commit and rebuild every cell.
  const columns = useMemo<ListColumn[]>(() => def.columns.map((c) => ({
    key: c.key, label: header(c), type: c.type, sortable: false, required: !readOnly && requiredColumn(c),
    // a value help carries two icons beside its code
    minWidth: floor(header(c), !readOnly && c.cell.kind === "options" && c.cell.ref.source === "query" ? 200 : 140),
  })), [def, readOnly]);
  const state = useMemo<GridState>(() => ({ columns: columns.map((c) => c.key), sortBy: [], groupBy: [] }), [columns]);
  const data = useMemo(() => rows.map((r, i) => ({ ...r, [IDX]: i })), [rows]);

  // Grid builds one Cell component per column off `cellTemplates`, so a new template is a new
  // component type to React and remounts the input under the cursor. The templates therefore live
  // as long as the column set does and read this render's cells through the ref.
  const render = useRef<(ri: number, key: string) => ReactNode>(null);
  render.current = (ri, key) => cell(ri, def.columns.find((c) => c.key === key)!);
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
            <ToolbarButton icon="add" design="Transparent" disabled={disabled || atMax}
              onClick={() => onChange(addRow(rows))} text={i18n.getText("UI_ADD_ROW")} />
            {/* Copies land at the end, like a new row: positions above stay put, so the selection
                still names the rows it did. Stored cells only — a formula cell nobody typed over
                stays absent and the copy follows the formula too. */}
            <ToolbarButton icon="copy" design="Transparent"
              disabled={!editable || !sel.rows.length || (maxRows !== undefined && rows.length + sel.rows.length > maxRows)}
              onClick={() => {
                const picked = sel.rows.map((r) => r[IDX] as number).sort((a, b) => a - b);
                onChange([...rows, ...picked.map((i) => ({ ...rows[i] }))]);
              }} text={i18n.getText("UI_DUPLICATE")} />
            <ToolbarButton icon="delete" design="Transparent"
              disabled={!editable || !sel.rows.length || rows.length - sel.rows.length < minRows}
              onClick={() => {
                const gone = new Set(sel.rows.map((r) => r[IDX] as number));
                // row ids are positions, so a kept selection would land on the rows that moved up
                sel.clear();
                onChange(removeRows(rows, gone));
              }} text={i18n.getText("UI_DELETE")} />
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

