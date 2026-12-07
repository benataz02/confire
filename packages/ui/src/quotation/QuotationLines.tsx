import { useMemo } from "react";
import { Button, Icon, Label, Link, ObjectStatus } from "@ui5/webcomponents-react";
import type { ViewLine } from "@confire/db/schema";
import { useUiI18n } from "../i18n.ts";
import { formatValue } from "../format/format.ts";
import { money } from "../format/money.ts";
import { FormField } from "../object-page/FormField.tsx";
import { ownKeys } from "../list-report/EditGrid.tsx";
import { CELL_TEXT, Grid, GridForm, type CellTemplate, type GridState, type Selection } from "../list-report/Grid.tsx";
import type { ListColumn, Row } from "../types.ts";
import { moveLine } from "./lines.ts";

// A quotation's lines (quotations spec §5.2), for both apps: the `lines` section template of the Quotations
// object page, on the Grid a B1 document's lines use (EditGrid): inline cells, the toolbar acting on the
// selection. Plain lines (an existing item, a new item) are edited in place; a configured block is a header
// row (its name, which opens it in the configurator, and its model) over its lines, which are its
// configuration's and read-only here. Selecting any row of a block selects the block (Move, Duplicate,
// Delete). Alternative lines (a block's extra quantities) are marked. The form holds the lines as read
// (`ViewLine[]`) and gets them back edited; lines.ts turns them into the save.
// Not EditGrid itself: its columns are editable or not for every row, and here that depends on the line.

type Plain = Extract<ViewLine, { kind: "item" | "new" }>;

/** a grid row's id (the selection follows it through edits and moves) and its line's position */
const K = "#k";
const I = "#i";

// A plain line's row id: lines carry no id while unsaved, so it follows the line object — moved lines keep
// theirs, an edited line hands its own to its replacement (`set`). Lines read anew (after a save) get new ids.
const KEYS = new WeakMap<object, string>();
let lastKey = 0;
const keyOf = (l: object) => {
  let k = KEYS.get(l);
  if (!k) KEYS.set(l, (k = `l${++lastKey}`));
  return k;
};
const rowKey = (r: Row) => r[K] as string;

const BOLD = { fontFamily: "var(--sapFontBoldFamily)" };

export function QuotationLines({
  lines, editable, prices, currency, modelName, onChange, onAddItem, onAddNew, onAddBlock, onOpenBlock, onDuplicateBlock, onRemoveBlock,
}: {
  lines: ViewLine[];
  editable: boolean;
  /** Prices show, and while editable a plain line's price is typed (staff; empty = SAP's price on post) and a
   *  new item's code with it. Off in a portal draft: no price typed, and only a block's indicative prices
   *  (the server's) show. */
  prices: boolean;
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
  const movable = editable && lines.length > 1;
  const amount = (n: unknown) => (typeof n === "number" ? money(n, currency) : "");

  // Grid builds one cell component per column off these, so they change only with the column set.
  const columns = useMemo(() => ([
    { key: "#", label: "#", minWidth: 48 },
    { key: "ItemCode", label: i18n.getText("UI_LINES_ITEM") },
    { key: "ItemDescription", label: i18n.getText("UI_LINES_DESCRIPTION"), minWidth: 192 },
    { key: "Quantity", label: i18n.getText("UI_LINES_QUANTITY"), type: "number" as const },
    ...(showPrices ? [
      { key: "UnitPrice", label: i18n.getText("UI_LINES_PRICE"), type: "number" as const },
      { key: "LineTotal", label: i18n.getText("UI_LINES_TOTAL"), type: "number" as const },
    ] : []),
  ] as ListColumn[]).map((c) => ({ ...c, sortable: false })), [i18n, showPrices]);
  const state = useMemo<GridState>(
    () => ({ columns: columns.map((c) => c.key), sortBy: [], groupBy: [], columnWidths: { "#": 64 } }), [columns]);

  // One row per plain line, a block's header row, then its lines; numbered as SAP will number them.
  const { rows, count } = useMemo(() => {
    const out: Row[] = [];
    let no = 0;
    lines.forEach((l, i) => {
      if (l.kind === "block") {
        out.push({ [K]: `b:${l.configId}`, [I]: i, kind: "block", ItemCode: l.name.trim() || i18n.getText("UI_LINES_BLOCK"),
          ItemDescription: modelName?.(l.modelId) ?? "" });
        l.lines.forEach((x, j) => out.push({ ...x, [K]: `b:${l.configId}:${j}`, [I]: i, "#": ++no }));
      } else out.push({ ...l, [K]: keyOf(l), [I]: i, "#": ++no, ItemCode: l.kind === "new" ? l.code : l.ItemCode });
    });
    return { rows: out, count: no };
  }, [lines, modelName, i18n]);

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
    <div style={{ width: "100%" }} onKeyDown={ownKeys}>
      <FormField inline editable field={{ key, label, type, placeholder: o.placeholder, validators: o.maxLength ? { maxLength: o.maxLength } : undefined }}
        value={value} formData={{}} error={o.error}
        // A cleared quantity is NaN, not 0: the field stays empty while the user retypes (and flags it).
        onChange={(v) => set(i, key === "Quantity" ? { Quantity: (v as number | null) ?? Number.NaN }
          : key === "UnitPrice" ? { UnitPrice: v as number | null }
          : key === "code" ? { code: (v as string | null) || null }
          : { ItemDescription: (v as string | null) ?? "" })} />
    </div>
  );
  const text = (s: string, style?: object) => <span className={CELL_TEXT} title={s || undefined} style={style}>{s}</span>;
  /** the row's line, when it is a plain one */
  const plainOf = (r: Row) => {
    const l = r.kind === "item" || r.kind === "new" ? lines[r[I] as number] : undefined;
    return l?.kind === "block" ? undefined : l;
  };

  // Read through Grid's ref each render, so they see this render's lines.
  const cellTemplates: Record<string, CellTemplate> = {
    "#": (r) => (r.kind === "block" ? <Icon name="action-settings" accessibleName={t("UI_LINES_BLOCK")} /> : text(String(r["#"]))),
    ItemCode: (r) => {
      const l = plainOf(r);
      if (r.kind === "block") {
        const b = lines[r[I] as number];
        return b?.kind === "block"
          ? <Link wrappingType="None" style={BOLD} onClick={() => onOpenBlock(b.configId)}>{String(r.ItemCode)}</Link> : null;
      }
      if (l?.kind === "new" && typePrice)
        return cell(r[I] as number, "code", "string", l.code, t("UI_LINES_CODE"), { placeholder: t("UI_LINES_NEW"), maxLength: 50 });
      if (l?.kind === "new" && !l.code) return <ObjectStatus inverted state="Information">{t("UI_LINES_NEW")}</ObjectStatus>;
      return text(String(r.ItemCode ?? ""));
    },
    ItemDescription: (r) => {
      const l = plainOf(r);
      if (r.kind === "block") {
        const b = lines[r[I] as number];
        const status = b?.kind !== "block" ? null : !b.calculated ? t("UI_LINES_NOT_CALCULATED") : b.issue;
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.125rem", minWidth: 0 }}>
            {r.ItemDescription ? <Label wrappingType="None">{String(r.ItemDescription)}</Label> : null}
            {status ? <ObjectStatus state="Critical" showDefaultIcon>{status}</ObjectStatus> : null}
          </div>
        );
      }
      if (l && editable)
        return cell(r[I] as number, "ItemDescription", "string", l.ItemDescription, t("UI_LINES_DESCRIPTION"), {
          maxLength: 100, error: l.kind === "new" && !l.ItemDescription.trim() ? t("UI_LINES_DESCRIPTION_REQUIRED") : undefined,
        });
      return (
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0 }}>
          {text(String(r.ItemDescription ?? ""))}
          {r.alternative ? <ObjectStatus inverted state="Information">{t("UI_LINES_ALTERNATIVE")}</ObjectStatus> : null}
        </div>
      );
    },
    Quantity: (r) => {
      const l = plainOf(r);
      if (l && editable)
        return cell(r[I] as number, "Quantity", "number", Number.isNaN(l.Quantity) ? null : l.Quantity, t("UI_LINES_QUANTITY"),
          { error: l.Quantity > 0 ? undefined : t("UI_LINES_QTY_POSITIVE") });
      return text(r.kind === "block" ? "" : formatValue(r.Quantity, "number"));
    },
    UnitPrice: (r) => {
      const l = plainOf(r);
      if (l && typePrice)
        return cell(r[I] as number, "UnitPrice", "number", l.UnitPrice, t("UI_LINES_PRICE"), { placeholder: t("UI_LINES_SAP_PRICE") });
      return text(amount(r.UnitPrice));
    },
    LineTotal: (r) => text(amount(r.LineTotal)),
  };

  // The selection as line positions, read off this render's rows: Grid hands back the rows as selected.
  const picked = (sel: Selection) => {
    const at = new Map(rows.map((r) => [rowKey(r), r[I] as number]));
    return [...new Set(sel.rows.map((r) => at.get(rowKey(r))).filter((i): i is number => i !== undefined))];
  };
  const toolbar = (sel: Selection) => {
    const at = picked(sel);
    const one = at.length === 1 ? at[0]! : undefined;
    const block = one === undefined ? undefined : lines[one];
    const blockId = block?.kind === "block" ? block.configId : undefined;
    const deletable = at.filter((i) => lines[i]!.kind !== "block");
    const move = (by: number) => onChange(moveLine(lines, one!, one! + by));
    return (
      <>
        <Button design="Transparent" icon="add" onClick={onAddItem}>{t("UI_LINES_ADD_ITEM")}</Button>
        <Button design="Transparent" icon="add-product" onClick={onAddNew}>{t("UI_LINES_ADD_NEW")}</Button>
        {onAddBlock ? <Button design="Transparent" icon="action-settings" onClick={onAddBlock}>{t("UI_LINES_ADD_BLOCK")}</Button> : null}
        {movable ? <>
          <Button design="Transparent" icon="navigation-up-arrow" tooltip={t("UI_MOVE_UP")} accessibleName={t("UI_MOVE_UP")}
            disabled={one === undefined || one === 0} onClick={() => move(-1)} />
          <Button design="Transparent" icon="navigation-down-arrow" tooltip={t("UI_MOVE_DOWN")} accessibleName={t("UI_MOVE_DOWN")}
            disabled={one === undefined || one === lines.length - 1} onClick={() => move(1)} />
        </> : null}
        {onDuplicateBlock ? (
          <Button design="Transparent" icon="copy" disabled={!blockId} onClick={() => { sel.clear(); onDuplicateBlock(blockId!); }}>
            {t("UI_DUPLICATE")}
          </Button>
        ) : null}
        {/* A block goes through the page (it confirms, then deletes the configuration); plain lines go at once. */}
        <Button design="Transparent" icon="delete" disabled={!deletable.length && !(blockId && onRemoveBlock)}
          onClick={() => {
            sel.clear();
            if (blockId) return onRemoveBlock?.(blockId);
            const gone = new Set(deletable);
            onChange(lines.filter((_, j) => !gone.has(j)));
          }}>{t("UI_DELETE")}</Button>
      </>
    );
  };

  return (
    <GridForm name={t("UI_LINES")}>
      <Grid title={t("UI_LINES")} total={count} columns={columns} state={state} rows={rows} keyOf={rowKey} fill={false}
        cellTemplates={cellTemplates} exportName={t("UI_LINES")} noDataText={t("UI_NO_LINES")}
        selectionMode={editable ? "Multiple" : "None"} toolbarActions={editable ? toolbar : undefined} />
    </GridForm>
  );
}
