import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Bar, Button, Dialog, Icon, Input, Option, Select, Text,
} from "@ui5/webcomponents-react";
import type { LookupRef, ModelDef, TableColumn, TableDef } from "@confire/config-engine";
import { EditGrid } from "@confire/ui/list-report/EditGrid.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { ownColumns } from "@confire/ui/views/metadata.ts";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import type { Control, ListColumn, Row } from "@confire/ui/types.ts";
import {
  checkTable, columnErrors, commitTable, newColumn, tableIssues, tableSections,
} from "./table.ts";
import { useI18n } from "../../i18n.ts";
import { copy, type Translate } from "./builderMessages.ts";
import { builderControls } from "./controls.tsx";
import { useModelDraft } from "./draftScope.tsx";
import { ExprInput } from "./ExprInput.tsx";
import { masterdataRef, modelWithTable, rowVars, sourceBadge, type TableCols } from "./exprHelpers.ts";
import { ManualList, NONE, W, optValue } from "./ParamForm.tsx";
import type { TableSearch } from "./paramRoute.ts";

/** One table of the open model, a record of its own. Save writes it into the model record, saves the
 *  model and returns; placement is the structure tree's job. */
export function TablePage({ search }: { search: TableSearch }) {
  const m = useModelDraft();
  const i18n = useI18n();
  const tr: Translate = (key, ...params) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  // Read once: a new object resets the record, and a Save renames the table in the model.
  const [initial] = useState(() => (m.def.tables ?? []).find((x) => x.key === search.key));
  const [data] = useState<Row | undefined>(() => initial && structuredClone(initial));
  const sections = useMemo(() => tableSections(tr), [i18n]);
  // One check per record object: the page's validate and the Fields grid's cells share it.
  const checked = useMemo(() => {
    const seen = new WeakMap<Row, ReturnType<typeof checkTable>>();
    return (r: Row) => {
      let c = seen.get(r);
      if (!c) seen.set(r, (c = checkTable(m.def, m.tableCols, r as TableDef)));
      return c;
    };
  }, [m.def, m.tableCols]);
  const validate = useCallback((r: Row) => tableIssues(r, m.def, m.tableCols, initial?.key ?? "", tr), [m.def, m.tableCols, initial, i18n]);

  if (!initial || !data) return <PageError error={new Error(tr("MODEL_MISSING_TABLE"))} />;
  const back = () => m.id
    ? navigate({ to: "/$slug/models/$id", params: { id: m.id }, search: { section: "params" } })
    : navigate({ to: "/$slug/models/new", search: { section: "params" } });

  return (
    <ObjectPage entity="ModelTable" localViews data={data} sections={sections} validate={validate} alwaysEdit
      header={{
        titleField: "title",
        createTitle: tr("MODEL_DETAIL_TABLE", tr("MODEL_CALC_TABLE"), initial.title || initial.key),
      }}
      breadcrumbs={[
        { text: tr("NAV_MODELS"), to: "/models" },
        { text: m.def.name.trim() || tr("MODEL_NEW"), to: m.id ? `/models/${m.id}` : "/models/new", search: { section: "params" } },
      ]}
      controls={builderControls({ scope: (c) => modelWithTable(m.def, c.formData as TableDef), tables: m.tableCols })}
      sectionTemplates={{
        fields: (ctx) => (
          <TableFields tb={ctx.formData as TableDef} tables={m.tableCols} checked={checked}
            // One cast, here: spreading a discriminated union loses the tag, and every patch keeps its role.
            edit={(patch) => ctx.update((r) => ({ ...r, ...patch }))} />
        ),
      }}
      onLeave={back}
      onSave={async (_diff, { formData }) => {
        m.saveModel(commitTable(m.def, initial.key, formData as TableDef));
        await back();
      }} />
  );
}

function TableFields({ tb, tables, checked, edit }: {
  tb: TableDef;
  tables: TableCols[];
  checked: (r: Row) => ReturnType<typeof checkTable>;
  edit: (patch: Partial<TableDef>) => void;
}) {
  const i18n = useI18n();
  const tr: Translate = (key, ...params) => i18n.getText(key, ...params);
  // The grid paints the cells the page's messages list, off the same check.
  const deferred = useDeferredValue(tb);
  const errors = useMemo(() => {
    const c = checked(deferred as unknown as Row);
    return columnErrors(deferred, c.mine, c.at, tr);
  }, [deferred, checked, i18n]);
  // The column whose formula is open in FormulaCellDialog.
  const [formulaAt, setFormulaAt] = useState<number>();
  const formulaCol = formulaAt === undefined ? undefined : tb.columns[formulaAt];

  // Memoized: EditGrid keeps a cell mounted while its column stays the same.
  const columns = useMemo<ListColumn[]>(() => ownColumns([
    { key: "key", label: tr("MODEL_KEY"), width: 160, controlType: "columnKey", required: true },
    { key: "label", label: tr("MODEL_COL_LABEL"), width: 180, controlType: "text" },
    { key: "type", label: tr("MODEL_COL_TYPE"), width: 128, required: true, options: (["string", "number", "boolean"] as const).map((v) => ({ value: v, label: v })) },
    { key: "unit", label: tr("MODEL_COL_UNIT"), width: 96, controlType: "optionalText" },
    { key: "cell", label: tr("MODEL_COL_CELL"), width: 160, controlType: "cellKind" },
    { key: "value", label: tr("MODEL_COL_OPTIONS"), controlType: "cellValue" },
  ]), [i18n]);

  const exprs = builderControls({ scope: () => checked(tb as unknown as Row).scope, tables });
  const controls: Record<string, Control> = {
    ...exprs,
    columnKey: (c) => exprs.text!(c),
    cellKind: (c) => (
      <Select style={W} value={(c.value as TableColumn["cell"]).kind} accessibleName={c.field.label}
        onChange={(e) => {
          const kind = optValue(e) as TableColumn["cell"]["kind"];
          c.onChange(kind === "formula" ? { kind: "formula", expr: "0" }
            : kind === "options" ? { kind: "options", ref: { source: "manual", options: [] } }
            : { kind: "input" });
        }}>
        <Option value="input">{tr("MODEL_CELL_INPUT")}</Option>
        <Option value="options">{tr("MODEL_CELL_OPTIONS")}</Option>
        <Option value="formula">{tr("MODEL_CELL_FORMULA")}</Option>
      </Select>
    ),
    // What the cell holds: a formula (the model's names plus this row's earlier columns — the scope
    // check.ts applies; a later column is an error, not a cycle), a source, or nothing to set.
    cellValue: (c) => {
      const col = c.formData as TableColumn;
      const j = c.rowIndex ?? 0;
      if (col.cell.kind === "formula")
        // Read-only here: a grid cell is too narrow to write a formula in, so it opens the dialog.
        return (
          <Input style={W} readonly value={col.cell.expr} accessibleName={col.label || col.key} onClick={() => setFormulaAt(j)}
            valueState={c.error ? "Negative" : "None"} valueStateMessage={<div>{c.error}</div>}
            icon={<Icon name="edit" mode="Interactive" accessibleName={tr("MODEL_FORMULA_EXPR")} onClick={() => setFormulaAt(j)} />} />
        );
      if (col.cell.kind === "options")
        return <OptionsCell lookup={col.cell.ref} type={col.type} tables={tables} error={c.error}
          onChange={(ref) => c.patch({ cell: { kind: "options", ref } })} />;
      return <Text>{tr("MODEL_CELL_INPUT_HINT")}</Text>;
    },
  };
  const rows = useMemo<Row[]>(() => tb.columns.map((c) => ({ ...c })), [tb.columns]);

  return (
    // A Form of its own for the card padding the definition gets, as the shared table sections do.
    <div data-field="columns">
      <GridForm name={tr("MODEL_FIELDS")}>
        <EditGrid title={tr("MODEL_FIELDS")} table="columns" noExport columns={columns} rows={rows} errors={errors}
          controls={controls}
          newRow={(all) => newColumn(all.map((r) => String(r.key)), copy(tr, "MODEL_DEFAULT_FIELD", "Field")) as unknown as Row}
          onChange={(next) => edit({ columns: next.map((c) => c as unknown as TableColumn) })} />
      </GridForm>
      {/* Outside the grid, as ParamsTab's FormulaDialog: inside a cell, the table's row handlers get
          the dialog's clicks (React events bubble through the component tree) and the cell can
          remount under it. */}
      {formulaAt !== undefined && formulaCol?.cell.kind === "formula" ? (
        <FormulaCellDialog initial={formulaCol.cell.expr} label={formulaCol.label || formulaCol.key}
          extraVars={rowVars(tb.columns.slice(0, formulaAt), tables)} tables={tables}
          check={(expr) => {
            const r = checked({ ...tb, columns: tb.columns.with(formulaAt, { ...formulaCol, cell: { kind: "formula", expr } }) } as unknown as Row);
            return { scope: r.scope, issue: r.mine.find((x) => x.path === `tables[${r.at}].columns[${formulaAt}].cell`) };
          }}
          onCancel={() => setFormulaAt(undefined)}
          onOk={(expr) => {
            edit({ columns: tb.columns.with(formulaAt, { ...formulaCol, cell: { kind: "formula", expr } }) });
            setFormulaAt(undefined);
          }} />
      ) : null}
    </div>
  );
}

/** A table column's formula. Buffer-and-commit like FormulaDialog, checked as it will be saved. */
function FormulaCellDialog({ initial, label, extraVars, tables, check, onCancel, onOk }: {
  initial: string;
  label: string;
  /** this row's earlier columns, which the formula may read */
  extraVars: string[];
  tables: TableCols[];
  /** the model with this expression in place, and checkModel's verdict on it */
  check: (expr: string) => { scope: ModelDef; issue?: ReturnType<typeof checkTable>["mine"][number] };
  onCancel: () => void;
  onOk: (expr: string) => void;
}) {
  const i18n = useI18n();
  const t = (key: string) => i18n.getText(key);
  const [draft, setDraft] = useState(initial);
  const res = useMemo(() => check(draft), [draft]);
  const ok = !!draft.trim() && !res.issue;
  return (
    <Dialog open onClose={onCancel} className="confire-pd" headerText={`${t("MODEL_FORMULA")} · ${label}`}
      style={{ width: "min(40rem, 96vw)" }}
      footer={
        <Bar design="Footer" endContent={
          <>
            <Button design="Emphasized" disabled={!ok} onClick={() => onOk(draft)}>{t("MODEL_SAVE")}</Button>
            <Button design="Transparent" onClick={onCancel}>{t("MODEL_CANCEL")}</Button>
          </>
        } />
      }>
      <div style={{ padding: "1rem" }}>
        <ExprInput value={draft} model={res.scope} tables={tables} extraVars={extraVars} rows={4}
          issue={draft.trim() ? res.issue : undefined} onChange={(v) => setDraft(v ?? "")} />
      </div>
    </Dialog>
  );
}

/** Inline source picker: a comma-separated list, or a masterdata source — which takes its key and
 *  label columns by convention (refKeyCols), same as a parameter's domain. */
function OptionsCell({ lookup, type, tables, error, onChange }: {
  lookup: LookupRef;
  /** the column's type — a manual list is parsed into it */
  type: TableColumn["type"];
  tables: TableCols[];
  /** what is wrong with the picked source — it is always about the masterdata, so it sits on the picker */
  error?: string;
  onChange: (ref: LookupRef) => void;
}) {
  const i18n = useI18n();
  return (
    <div style={{ display: "flex", gap: "0.25rem", width: "100%" }}>
      <Select style={{ flex: 1 }} value={lookup.source === "manual" ? NONE : lookup.table}
        valueState={error ? "Negative" : "None"} valueStateMessage={<div>{error}</div>}
        onChange={(e) => {
          const name = optValue(e);
          onChange(name === NONE ? { source: "manual", options: [] } : masterdataRef(tables.find((t) => t.name === name)));
        }}>
        <Option value={NONE}>{i18n.getText("MODEL_LIST_DOTS")}</Option>
        {tables.map((t) => (
          <Option key={t.name} value={t.name} additionalText={sourceBadge(t, (key, ...params) => i18n.getText(key, ...params))}>{t.name}</Option>
        ))}
      </Select>
      {lookup.source === "manual" ? (
        <ManualList style={{ flex: 2 }} ref_={lookup} type={type} accessibleName={i18n.getText("MODEL_OPTIONS")} onChange={onChange} />
      ) : null}
    </div>
  );
}

