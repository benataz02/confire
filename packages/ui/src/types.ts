import type { ReactNode } from "react";
import type { FilterCond, FilterValue, ViewState } from "@confire/db";
import type { EntityConstraints } from "./views/metadata.ts";
import type { LookupRef } from "@confire/config-engine";
import type { Templates } from "./object-page/ObjectPageSection.tsx";

// The config shapes a feature declares and the two shells read — LIST-REPORT-OBJECT-PAGE.md §9 and
// VALUE-HELP-AND-KEY-NAVIGATION.md §2, typed. A feature writes object literals of these; metadata
// only fills in what a declared entry left out (label, type, options, maxLength, editability).

export type { FilterCond, FilterValue, ListQuery, ObjectViewState, ViewState } from "@confire/db";

export type Row = Record<string, unknown>;

/** What a value is — the metadata `Type`. Decides formatting, the filter control and the editor. */
export type FieldType = "string" | "number" | "boolean" | "date" | "time" | "enum" | "collection";

export type Option = { value: string | number | boolean; label: string };

export type ValueState = "None" | "Positive" | "Critical" | "Negative" | "Information";

/** Key navigation (value-help doc §7): `route` + the value (or `row[idField]`), or an action. */
export type LinkConfig = {
  route?: string;
  idField?: string;
  action?: (value: unknown, row: Row) => void;
};

/** §9.1 grid column. `key` is both the row property and the column id. */
export type ListColumn = {
  key: string;
  label?: string;
  type?: FieldType;
  options?: Option[];
  /** the export's column width, and the grid's floor up to Grid's MIN_COLUMN_WIDTH (the grid shares
   *  its width out among the columns) */
  width?: number;
  /** the narrowest the table may lay it out; past every column's, the grid scrolls sideways */
  minWidth?: number;
  /** a unit read off the row and drawn after the value (DocTotal's DocCurrency); fetched with it */
  unitField?: string;
  /** not visible by default — still offered in the settings dialog and as a hidden filter */
  hidden?: boolean;
  sortable?: boolean;
  /** false: no auto filter in the pool */
  filterable?: boolean;
  /** true: offered in the Group tab, as in Beas */
  groupable?: boolean;
  /** a string filter on this column is `eq`, not `contains` */
  exact?: boolean;
  linkConfig?: LinkConfig;
  // --- edit mode (array data) ---
  readonly?: boolean;
  required?: boolean;
  /** the cell's value help — a dialog config, not the `{dialogConfig}` wrapper (§8) */
  cflConfig?: CflDialogConfig;
  /** false: a value the help lacks is kept, never marked (a new part's code) */
  cflMustExist?: false;
  /** a picked value-help row patches the line, e.g. ItemCode fills ItemDescription */
  onRowSelect?: (row: Row) => Row;
  /** the cell's editor: a key of the page's `controls` (one entry serves every cell of its kind) */
  controlType?: string;
  placeholder?: string;
  // --- filled from metadata ---
  maxLength?: number;
  /** metadata Editable — the write allowlist reached this column */
  metaEditable?: boolean;
  udf?: boolean;
  /** BoYesNoEnum: the value travels as tYES/tNO */
  yesNo?: boolean;
  /** an Edm integer (a key, document number or code): shown without digit grouping */
  integer?: boolean;
  /** BoStatus (DocumentStatus, LineStatus): drawn as an ObjectStatus */
  status?: boolean;
};

/** §9.2 filter field. `key` is the property the filter compiles against. */
export type FilterField = {
  key: string;
  label?: string;
  type?: FieldType;
  options?: Option[];
  exact?: boolean;
  /** false: hidden until Adapt Filters shows it */
  visible?: boolean;
  cfl?: CflFieldConfig;
  /** reset when one of these filters changes */
  dependsOn?: string[];
  defaultValue?: FilterValue;
};

/** Where a value help reads. Beas' `endpoint`, as data: an entity set paged through entities.rows,
 *  or a masterdata query table paged through configs.queryPage. */
export type CflSource =
  | { kind: "entity"; entitySet: string }
  | { kind: "masterdata"; modelId: string; table: string; where?: Extract<LookupRef, { source: "query" }>["where"] }
  /** A live Beas entity set, paged through the admin-only masterdata.queryPage (the model builder's
   *  pickers). Beas pages only in a fixed order, hence `orderby`; `filter` is OData declared in code
   *  (`Active eq true`), never user input. */
  | { kind: "beas"; entitySet: string; orderby: string; filter?: string }
  /** Rows the app reads whole (a portal customer's items), searched and matched in the browser. `key` names it in
   *  the cache and the dialog's stored layout; `rows` should cache its own read (the type-ahead calls it per key). */
  | { kind: "rows"; key: string; rows: () => Promise<Row[]> };

/** Value-help doc §2. `keyField ?? columns[0].key` is the key everywhere. */
export type CflDialogConfig = {
  title: string;
  source: CflSource;
  columns: ListColumn[];
  searchFields: string[];
  keyField?: string;
  /** multi-select token label */
  displayField?: string;
  /** single select: show these instead of the raw key ("label mode") */
  displayColumns?: string[];
  /** detail route of the entity — what `link: true` opens */
  route?: string;
  /** in the dialog, clicking a row navigates instead of selecting */
  onRowNavigate?: (row: Row) => void;
  /** browse only: no Select */
  readOnly?: boolean;
  multiSelect?: boolean;
  /** ANDed into every read: search, probe, label lookup. Compiled server-side — no raw OData. */
  fixedFilters?: FilterCond[];
  filterFields?: FilterField[];
  excludeAdaptFilters?: string[];
  showAdaptFilters?: boolean;
};

export type CflFieldConfig = {
  dialogConfig: CflDialogConfig;
  /** overrides `dialogConfig.source` for the type-ahead and the existence probe */
  searchEndpoint?: CflSource;
  /** default true; filter bars force false */
  mustExist?: boolean;
};

/** A rule that may depend on the record being edited. */
export type Dyn<T> = T | ((formData: Row, isEditMode: boolean, isNew: boolean) => T);

/** §9.3 form field. */
export type FormField = {
  key: string;
  label?: string;
  type?: FieldType;
  options?: Option[];
  /** the form's whole width, a row of its own: a long text (a query's $filter) */
  wide?: true;
  readonly?: boolean;
  /** editable only while creating (with `readonly`, Beas' ItemCode pattern) */
  editableOnCreate?: boolean;
  required?: Dyn<boolean>;
  visible?: Dyn<boolean>;
  disabled?: Dyn<boolean>;
  validators?: {
    maxLength?: number;
    min?: number;
    max?: number;
    pattern?: string;
    custom?: (value: unknown, formData: Row) => string | null;
  };
  /** runs in updateField; what it returns is merged into the record too (`previous`: before the edit) */
  onChange?: (value: unknown, formData: Row, previous: Row) => Row | void;
  /** a built-in control, or a key of the page's `controls`. `input`: one line whatever its maxLength
   *  (a name or a URL, not a long text) */
  controlType?: "textarea" | "input" | "checkbox" | "combobox" | "fieldGroup" | (string & {});
  /** the ⓘ beside the label: what the field means */
  help?: string;
  placeholder?: string;
  /** fieldGroup children: one label, several controls */
  fields?: FormField[];
  cfl?: CflFieldConfig;
  /** a picked (or typed-and-found) value-help row patches the record, e.g. CardCode fills CardName */
  onRowSelect?: (row: Row) => Row;
  link?: true | LinkConfig;
  // --- filled from metadata ---
  udf?: boolean;
  yesNo?: boolean;
  integer?: boolean;
  status?: boolean;
  metaEditable?: boolean;
  metaRequired?: boolean;
};

export type Group = { id: string; label?: string; fields: FormField[] };

/** A collection drawn as a grid. `fixedRows`: lines may be edited and deleted but not added (a
 *  copy's draft, whose every line names the source line it copies). */
export type SectionTable = {
  key: string;
  columns: ListColumn[];
  fixedRows?: boolean | ((record: Row) => boolean);
  /** what Add line starts with; default an empty line */
  newRow?: (rows: Row[]) => Row;
  /** an existing record's line that stays read-only and is never deleted, judged on the record as last saved
   *  (`baseline`): an edit on screen never locks a line */
  rowLocked?: (row: Row, baseline: Row) => boolean;
  /** runs on every edit of the lines, as a field's `onChange` does: what it returns is merged in */
  onChange?: (rows: Row[], formData: Row, previous: Row) => Row | void;
  /** drawn under the grid, in its card: a SAP document's totals */
  footer?: (ctx: FormContext) => ReactNode;
};

/** One block of a section: a form (fields, groups) or a grid. UI5: only where a section has two
 *  or more blocks — a section with one puts it straight in the section. */
export type Subsection = { id: string; label: string; fields?: FormField[]; groups?: Group[]; table?: SectionTable };

/** §4.4. A section holds fields, groups, subsections — or one collection as a grid. */
export type Section = {
  id: string;
  label: string;
  visible?: Dyn<boolean>;
  fields?: FormField[];
  groups?: Group[];
  subsections?: Subsection[];
  table?: SectionTable;
};

export type Facet = {
  field: string;
  label?: string;
  type: "status" | "numeric" | "date";
  statusMapping?: Record<string, { state: ValueState; text?: string }>;
  /** a numeric facet's unit, read off the record (DocTotal's DocCurrency) */
  unitField?: string;
};

export type HeaderActionContext = {
  formData: Row;
  isEditMode: boolean;
  isNew: boolean;
  /** unsaved edits: an action that writes the record itself would make them a stale save */
  dirty: boolean;
  constraints: EntityConstraints | undefined;
};

/** §9.5. */
export type HeaderConfig = {
  titleField: string;
  subtitleFields?: string[];
  createTitle?: string;
  facets?: Facet[];
  actions?: (ctx: HeaderActionContext) => ReactNode;
  /** controls in the title's navigation bar, before the record navigation; drawn on a new record too */
  navigationActions?: (ctx: HeaderActionContext) => ReactNode;
};

/** A view a feature declares in code (Beas `systemViews`). `state: null` = the declared defaults;
 *  a partial state overrides only what it names. Key `default` replaces Standard. */
export type SystemView<S> = { key: string; name: string; state: Partial<S> | null; isDefault?: boolean };

/** A declared list — the XxxView of a Beas feature. */
export type ListFeature = {
  tableId: string;
  title: string;
  columns: ListColumn[];
  filterFields?: FilterField[];
  systemViews?: SystemView<ViewState>[];
};

/** A declared object page — the XxxView (detail) of a Beas feature. */
export type DetailFeature = {
  header: HeaderConfig;
  sections: Section[];
  /** one section at a time behind a tab bar, the open one in the URL (`?section=`); default is one
   *  scrolling page */
  mode?: "tabs";
  /** no messages button in the title. Field and cell errors stay on the controls; a save the server
   *  refused without naming a field is a strip above the sections. */
  noMessages?: boolean;
  /** what a new record starts with in create mode */
  createDefaults?: () => Row;
  /** section/field templates, keyed by id — a section drawn by the app (the BP's Portal section) */
  templates?: Templates;
};

/** One entity's declared pages: its list, its object page, and where its records live. */
export type EntityFeature = {
  entity: string;
  /** side nav / search menu text */
  label: string;
  icon: string;
  /** the single key a row opens by */
  keyField: string;
  list: ListFeature;
  detail: DetailFeature;
  /** Codes people know by name (ItemsGroupCode → ItemGroups.GroupName): the app reads the code
   *  table and lays its names over the field's metadata as options. */
  codeNames?: Record<string, { entitySet: string; value: string; label: string }>;
};

/** Template hooks (§5). Each gets the form and `content`, the default rendering it replaces. */
export type FormContext = {
  formData: Row;
  isEditMode: boolean;
  isNew: boolean;
  /** unsaved edits */
  dirty: boolean;
  updateField: (key: string, value: unknown) => void;
  /** one edit over several fields */
  update: (fn: (r: Row) => Row) => void;
};
export type SectionTemplate = (ctx: FormContext & { content: ReactNode }) => ReactNode;
export type FieldTemplate = (ctx: FormContext & {
  field: FormField; value: unknown; error?: string; isEditable: boolean;
}) => ReactNode;

/** What a control kind draws with: a form field, or a grid cell (`table` + `rowIndex`, and
 *  `formData` is then the line). */
export type ControlContext = {
  field: FormField;
  value: unknown;
  formData: Row;
  editable: boolean;
  disabled?: boolean;
  error?: string;
  onChange: (value: unknown) => void;
  /** several values at once: the record's fields, or a cell's line (a pick that fills a neighbour) */
  patch: (values: Row) => void;
  table?: string;
  rowIndex?: number;
};
/** A control kind, named by `controlType`: one entry serves every field and cell of its kind. */
export type Control = (ctx: ControlContext) => ReactNode;
