import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Bar, Button, Dialog, Menu, MenuItem, ObjectPage as Ui5ObjectPage, SplitButton, Tab, TabContainer,
  ToolbarButton, type ObjectPageDomRef,
} from "@ui5/webcomponents-react";
import { errorBox } from "../feedback/confirm.ts";
import { useUiI18n } from "../i18n.ts";
import { ColumnsTab, type ColumnItem } from "../list-report/GridSettingsDialog.tsx";
import { ViewMenu } from "../list-report/FilterHeader.tsx";
import { sectionFields, sectionTables } from "../views/metadata.ts";
import { negativeCount, PageMessages, type PageMessage } from "../feedback/PageMessages.tsx";
import { evalDyn } from "../views/validation.ts";
import { useViews } from "../views/views.ts";
import { ObjectPageSkeleton } from "./ObjectPageSkeleton.tsx";
import { applyObjectView, resolveObjectState, withTableColumns } from "./objectView.ts";
import { objectPageHeaderArea, objectPageTitle, recordTitle, type RecordNavigation } from "./ObjectPageHeader.tsx";
import type { Crumb } from "../shell/PageBreadcrumbs.tsx";
import { objectPageGroup, objectPageSection, type SectionContext, type Templates } from "./ObjectPageSection.tsx";
import { useSectionParam } from "./sectionParam.ts";
import { useObjectRecord, type CreateAction, type ObjectRecord, type RecordOptions } from "./useObjectRecord.ts";
import type { FormField, HeaderConfig, ObjectViewState, Section } from "../types.ts";

// app-object-page (LIST-REPORT-OBJECT-PAGE.md §4): a declared section tree over one record, merged
// with the entity's metadata when there is one. The record's lifecycle is useObjectRecord's; this
// draws it — title, sections (one scrolling page, or tabs), the footer, and every problem the record
// has as one messages button in the title (`noMessages` leaves field errors on the controls).

export type { CreateAction } from "./useObjectRecord.ts";

/** Object views are stored under `<entity>::object` (OBJECT_TABLE_SUFFIX on the server). */
export const objectTableId = (entity: string) => `${entity}::object`;

type PageProps = Templates & {
  /** names the layout views and the remembered create action */
  entity: string;
  header: HeaderConfig;
  /** one section at a time behind a tab bar, the open one in the URL (`?section=`) */
  mode?: "tabs";
  /** sections drawn together as one section's subsections (in tabs mode, one tab), in the place of the first shown */
  groups?: { id: string; label: string; sections: string[] }[];
  /** tabs mode: a tab's own footer while it is open (a timeline's comment box), in place of the edit footer */
  tabFooters?: Record<string, ReactElement>;
  /** Edit is offered but disabled — no ETag came with the row */
  editDisabled?: boolean;
  /** layout views without server calls or save chrome */
  localViews?: boolean;
  /** one create button with this text, instead of the create-and-view/new/back split button */
  createLabel?: string;
  /** drawn in the create footer before the create button: a choice that goes with the post (the
   *  sales documents' "Notify the client") */
  createControls?: ReactNode;
  /** what a saved record goes on to (a portal request's Send): the footer's button while nothing is
   *  unsaved; while something is, Save's split menu offers `saveText` (Save, then this). */
  next?: { text: string; saveText: string; disabled?: boolean; tooltip?: string; run: () => unknown };
  navigation?: RecordNavigation;
  /** the parent pages, above the title */
  breadcrumbs?: Crumb[];
  /** an informational strip in the header — information, never a problem */
  notice?: ReactNode;
  /** the caller's own messages beside the record's: a failed read, a refused Delete */
  messages?: PageMessage[];
  /** no messages button. A save the server refused without naming a field is a strip instead. */
  noMessages?: boolean;
};

/** A record made outside (kept alive across routes), or the options the page makes one from. */
export type ObjectPageProps = PageProps & ({ record: ObjectRecord } | RecordOptions);

export function ObjectPage(p: ObjectPageProps) {
  return "record" in p ? <Page {...p} record={p.record} /> : <OwnRecord {...p} />;
}

function OwnRecord(p: PageProps & RecordOptions) {
  const record = useObjectRecord(p);
  return <Page {...p} record={record} />;
}

function Page({ record: r, ...p }: PageProps & { record: ObjectRecord }) {
  const i18n = useUiI18n();
  const t = (key: string, ...params: Array<string | number>) => i18n.getText(key, ...params);
  const createText = (a: CreateAction) =>
    a === "new" ? t("UI_CREATE_AND_NEW") : a === "back" ? t("UI_CREATE_AND_BACK") : t("UI_CREATE_AND_VIEW");
  const fields = r.constraints?.fields;
  const label = r.constraints?.label ?? "";
  const tabs = p.mode === "tabs";
  const section = useSectionParam();
  const pageRef = useRef<ObjectPageDomRef>(null);
  // A message's jump: the tab in tabs mode (a URL, so Back leaves the record), else the section
  // scrolled in. Focus first: focus entering the content sets the page's scroll padding (the sticky
  // title and anchor bar), so the section lands below them rather than under.
  const groupOf = (id: string) => p.groups?.find((g) => g.sections.includes(id));
  const goSection = (sectionId: string) => {
    const id = groupOf(sectionId)?.id ?? sectionId;
    if (tabs) return section.go(id);
    const el = pageRef.current?.querySelector<HTMLElement>(`[id="ObjectPageSection-${id}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };

  // --- layout views ---------------------------------------------------------------------------
  const resolveLayout = useCallback((s: Partial<ObjectViewState> | null) => resolveObjectState(s, r.sections), [r.sections]);
  const layout = useViews<ObjectViewState>({ tableId: objectTableId(p.entity), resolve: resolveLayout, local: p.localViews });
  const [layoutOpen, setLayoutOpen] = useState(false);
  // Whatever the layout says, edit mode shows what it can write and what it must send.
  const mustShow = useCallback(
    (f: FormField) => r.isEditMode && (r.isEditable(f) || !!evalDyn(f.required, r.formData, r.isEditMode, r.isNew)),
    [r.isEditMode, r.isEditable, r.formData, r.isNew],
  );
  const shown = useMemo(() => {
    const ids = new Set(r.visible.map((s) => s.id));
    return (layout.state ? applyObjectView(r.sections, layout.state, mustShow) : r.sections).filter((s) => ids.has(s.id));
  }, [r.sections, r.visible, layout.state, mustShow]);

  // --- messages -------------------------------------------------------------------------------
  // Every problem the record has, under the section it belongs to, plus the caller's own.
  const headerCtx = { formData: r.formData, isEditMode: r.isEditMode, isNew: r.isNew, dirty: r.dirty, constraints: r.constraints };
  const title = recordTitle(p.header, headerCtx, label, t);
  const messages = useMemo<PageMessage[]>(() => {
    const where = new Map<string, { section: Section; label: string }>();
    for (const s of r.sections) {
      for (const f of sectionFields(s)) where.set(f.key, { section: s, label: f.label ?? f.key });
      for (const tb of sectionTables(s)) where.set(tb.key, { section: s, label: s.subsections?.find((x) => x.table === tb)?.label ?? s.label });
    }
    const out: PageMessage[] = [];
    for (const [key, text] of Object.entries(r.errors)) {
      const w = where.get(key);
      out.push({ id: `field:${key}`, type: "Negative", text, detail: w?.label, group: w?.section.label ?? title, section: w?.section.id, anchor: `[data-field="${key}"]` });
    }
    for (const [key, cells] of Object.entries(r.cellErrors)) {
      const w = where.get(key);
      const cols = (w ? sectionTables(w.section).find((x) => x.key === key)?.columns : undefined) ?? [];
      for (const [cell, text] of Object.entries(cells)) {
        const [row = "0", col = ""] = cell.split(":");
        out.push({
          id: `cell:${key}:${cell}`, type: "Negative", text,
          detail: t("UI_CELL", w?.label ?? key, Number(row) + 1, cols.find((c) => c.key === col)?.label ?? col),
          group: w?.section.label ?? title, section: w?.section.id, anchor: `[data-field="${key}"]`,
        });
      }
    }
    for (const m of r.other) {
      const s = r.sections.find((x) => x.id === m.section);
      out.push({ ...m, id: `other:${m.id}`, type: "Negative", group: s?.label ?? title });
    }
    if (r.saveError) out.push({ id: "save", type: "Negative", text: t("UI_SAVE_FAILED"), detail: r.saveError, group: title });
    return [...out, ...(p.messages ?? [])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.sections, r.errors, r.cellErrors, r.other, r.saveError, p.messages, title, i18n]);

  // --- create action --------------------------------------------------------------------------
  const storageKey = `confire.createAction.${p.entity}`;
  const [createAction, setCreateAction] = useState<CreateAction>(
    () => (localStorage.getItem(storageKey) as CreateAction | null) ?? "view",
  );
  const [createMenu, setCreateMenu] = useState(false);
  const menuId = `confire-create-${p.entity}`;
  const creating = r.isNew && !r.alwaysEdit;

  // --- render ---------------------------------------------------------------------------------
  const ctx: SectionContext = {
    formData: r.formData, isEditMode: r.isEditMode, isNew: r.isNew, dirty: r.dirty, updateField: r.updateField, update: r.update,
    errors: r.errors,
    cellErrors: r.cellErrors,
    isEditable: r.isEditable,
    isTableEditable: r.isTableEditable,
    baseline: r.baseline,
    onExistenceError: r.onExistenceError,
    onCheckStarted: r.onCheckStarted,
    onRowSelect: r.onRowSelect,
    onTableColumns: layout.state ? (id, keys) => layout.setState((s) => withTableColumns(s, id, keys)) : undefined,
    templates: p,
    titleOf: (s) => {
      const n = negativeCount(messages, s.id);
      return n ? t("UI_SECTION_COUNT", s.label, n) : s.label;
    },
  };

  // With the button gone, a refusal that names no field (a Service Layer error) is a message box,
  // once per refused Save: `saving` clears saveError, so a set one here is this Save's.
  useEffect(() => {
    if (p.noMessages && r.saveError) void errorBox({ title: t("UI_SAVE_FAILED"), message: r.saveError });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.refused]);

  const layoutControl = p.localViews ? undefined : (
    <>
      <ViewMenu title={t("UI_LAYOUT")} views={layout} />
      <ToolbarButton design="Transparent" icon="action-settings" tooltip={t("UI_ADAPT_LAYOUT")} accessibleName={t("UI_ADAPT_LAYOUT")}
        disabled={!layout.state} onClick={() => setLayoutOpen(true)} />
    </>
  );

  // The saved layout reorders and hides sections: drawn before it lands, the page would jump.
  if (!p.localViews && !layout.state) return <ObjectPageSkeleton />;

  const drawn = shown.flatMap((s) => {
    const g = groupOf(s.id);
    if (!g) return [objectPageSection(s, ctx)];
    const members = shown.filter((x) => g.sections.includes(x.id));
    if (members[0] !== s) return [];
    const n = members.reduce((sum, x) => sum + negativeCount(messages, x.id), 0);
    return [objectPageGroup(g.id, n ? t("UI_SECTION_COUNT", g.label, n) : g.label, members, ctx)];
  });
  // The open tab: the URL's, else the first (UI5's own default).
  const ids = drawn.map((e) => e.props.id);
  const asked = section.props.selectedSectionId;
  const open = asked && ids.includes(asked) ? asked : ids[0];
  const tabFooter = tabs && open ? p.tabFooters?.[open] : undefined;

  return (
    <>
      <Ui5ObjectPage
        ref={pageRef}
        hidePinButton
        mode={tabs ? "IconTabBar" : "Default"}
        className={tabs ? "confire-tabs" : undefined}
        {...(tabs ? section.props : {})}
        titleArea={objectPageTitle({
          header: p.header, formData: r.formData, label, ctx: headerCtx,
          onEdit: !r.readonly && r.constraints?.writable && !r.isEditMode ? r.startEdit : undefined,
          t,
          editDisabled: p.editDisabled,
          navigation: p.navigation,
          breadcrumbs: p.breadcrumbs,
          messages: p.noMessages ? undefined : <PageMessages messages={messages} onSection={goSection} openOn={r.refused} />,
          layout: layoutControl,
        })}
        headerArea={objectPageHeaderArea(p.header.facets, r.formData, fields, p.notice)}
        footerArea={tabFooter ?? (r.isEditMode ? (
          <Bar design="FloatingFooter" endContent={
            <>
              {creating ? p.createControls : null}
              {!creating && p.next && !r.dirty ? (
                <Button design="Emphasized" icon="paper-plane" disabled={r.saving || p.next.disabled} tooltip={p.next.tooltip}
                  onClick={() => void p.next!.run()}>{p.next.text}</Button>
              ) : !creating && p.next ? (
                <SplitButton id={menuId} design="Emphasized" disabled={r.saving}
                  accessibilityAttributes={{ arrowButton: { hasPopup: "menu", expanded: createMenu } }}
                  onClick={() => void r.save()} onArrowClick={() => setCreateMenu(true)}>
                  {r.saving ? t("UI_SAVING") : t("UI_SAVE")}
                </SplitButton>
              ) : !creating ? (
                // A new record is unsaved by definition: pressing Save is what shows what it still needs.
                <Button design="Emphasized" disabled={r.saving || (!r.dirty && !r.isNew)} onClick={() => void r.save()}>
                  {r.saving ? t("UI_SAVING") : t("UI_SAVE")}
                </Button>
              ) : p.createLabel ? (
                <Button design="Emphasized" disabled={r.saving} onClick={() => void r.save()}>
                  {r.saving ? t("UI_CREATING") : p.createLabel}
                </Button>
              ) : (
                <SplitButton id={menuId} design="Emphasized" disabled={r.saving}
                  accessibilityAttributes={{ arrowButton: { hasPopup: "menu", expanded: createMenu } }}
                  onClick={() => void r.save(undefined, createAction)} onArrowClick={() => setCreateMenu(true)}>
                  {r.saving ? t("UI_CREATING") : createText(createAction)}
                </SplitButton>
              )}
              <Button disabled={r.saving} onClick={() => void r.cancel()}>{t("UI_CANCEL")}</Button>
            </>
          } />
        ) : undefined)}
      >
        {drawn}
      </Ui5ObjectPage>
      {createMenu ? (
        <Menu open opener={menuId} onClose={() => setCreateMenu(false)}
          onItemClick={(e) => {
            setCreateMenu(false);
            // An existing record's menu is the one Save and `next`.
            if (!creating) return void r.save().then((saved) => saved && p.next?.run());
            const a = (e.detail.item as HTMLElement).dataset.action as CreateAction;
            setCreateAction(a);
            localStorage.setItem(storageKey, a);
            void r.save(undefined, a);
          }}>
          {creating ? (["view", "new", "back"] as CreateAction[]).map((a) => (
            <MenuItem key={a} data-action={a} text={createText(a)} icon={a === createAction ? "accept" : undefined} />
          )) : <MenuItem text={p.next?.saveText} icon="paper-plane" disabled={p.next?.disabled} />}
        </Menu>
      ) : null}
      {layoutOpen && layout.state ? (
        <LayoutDialog sections={r.sections} state={layout.state} mustShow={mustShow}
          onClose={() => setLayoutOpen(false)}
          onConfirm={(next) => { layout.setState(next); setLayoutOpen(false); }} />
      ) : null}
    </>
  );
}

/** "Adapt layout": the GridSettingsDialog Columns tab, once for the sections and once per section
 *  for its fields (or its table's columns). */
function LayoutDialog({ sections, state, mustShow, onConfirm, onClose }: {
  sections: Section[];
  state: ObjectViewState;
  mustShow: (f: FormField) => boolean;
  onConfirm: (next: ObjectViewState) => void;
  onClose: () => void;
}) {
  const i18n = useUiI18n();
  const [draft, setDraft] = useState(state);
  const byId = new Map(sections.map((s) => [s.id, s]));
  const labelOf = (s: Section, key: string) =>
    (s.table?.columns.find((c) => c.key === key)?.label ?? sectionFields(s).find((f) => f.key === key)?.label) ?? key;
  const fieldOf = (s: Section, key: string) => sectionFields(s).find((f) => f.key === key);

  const sectionItems: ColumnItem[] = draft.sections.map((v) => {
    const s = byId.get(v.id);
    return { key: v.id, label: s?.label ?? v.id, visible: v.visible };
  });

  return (
    <Dialog open onClose={onClose} headerText={i18n.getText("UI_ADAPT_LAYOUT")} resizable className="confire-flush"
      style={{ width: "min(56rem, 95vw)", height: "min(40rem, 85vh)" }}
      footer={
        <Bar design="Footer" endContent={
          <>
            <Button design="Emphasized" onClick={() => onConfirm(draft)}>{i18n.getText("UI_OK")}</Button>
            <Button design="Transparent" onClick={onClose}>{i18n.getText("UI_CANCEL")}</Button>
          </>
        } />
      }>
      <TabContainer className="confire-flush" style={{ height: "100%" }}>
        <Tab text={i18n.getText("UI_SECTIONS")} selected>
          <ColumnsTab items={sectionItems}
            onChange={(items) => setDraft((d) => ({
              sections: items.map((it) => ({ ...d.sections.find((x) => x.id === it.key)!, visible: it.visible })),
            }))} />
        </Tab>
        {draft.sections.map((v) => {
          const s = byId.get(v.id);
          if (!s) return null;
          const items: ColumnItem[] = v.fields.map((f) => {
            const field = fieldOf(s, f.key);
            return { key: f.key, label: labelOf(s, f.key), visible: f.visible, locked: field ? mustShow(field) : false };
          });
          return (
            <Tab key={v.id} text={s.label}>
              <ColumnsTab items={items}
                onChange={(next) => setDraft((d) => ({
                  sections: d.sections.map((x) => (x.id !== v.id ? x : {
                    ...x,
                    fields: next.map((it) => ({ key: it.key, visible: it.visible })),
                  })),
                }))} />
            </Tab>
          );
        })}
      </TabContainer>
    </Dialog>
  );
}
