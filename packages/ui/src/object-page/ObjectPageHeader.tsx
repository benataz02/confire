import type { ReactElement, ReactNode } from "react";
import {
  Button, FlexBox, Label, ObjectPageHeader, ObjectPageTitle, ObjectStatus, Text, Title, Toolbar, ToolbarButton, ToolbarItem,
  type ObjectPageHeaderPropTypes, type ObjectPageTitlePropTypes,
} from "@ui5/webcomponents-react";
import { formatValue } from "../format/format.ts";
import { useUiI18n } from "../i18n.ts";
import { documentStatusText } from "../format/documentStatus.ts";
import { isIntegerType, type FieldConstraint } from "../views/metadata.ts";
import { PageBreadcrumbs, type Crumb } from "../shell/PageBreadcrumbs.tsx";
import type { Facet, HeaderActionContext, HeaderConfig, Row } from "../types.ts";

// app-object-page-header (LIST-REPORT-OBJECT-PAGE.md §4.3), from the declared header config and
// the record. Functions returning the UI5 elements, not components: ObjectPage clones its
// titleArea/headerArea and expects to find ObjectPageTitle/ObjectPageHeader there.

export type RecordNavigation = {
  first: () => void; prev: () => void; next: () => void; last: () => void; busy?: boolean;
  /** known to be on the first/last record: First+Previous / Next+Last are off */
  atFirst?: boolean; atLast?: boolean;
};

const formatField = (formData: Row, fields: Record<string, FieldConstraint> | undefined, key: string) => {
  const m = fields?.[key];
  return formatValue(formData[key], m?.Type, m?.Options, isIntegerType(m?.EdmType));
};

/** The trail beside the record arrows takes the rest of the row: sized by its content it never
 *  unfolds (Breadcrumbs folds to fit its own width, and folded its content is only the dropdown).
 *  Horizon gives it a 0.5rem bottom margin, which puts its text above the buttons' centre line;
 *  the parameter is declared on its :host, so only the host's own style overrides it. */
const TRAIL_BESIDE_NAV = { flex: 1, minWidth: 0, "--_ui5_breadcrumbs_margin": "0" };

/** The create title, or the record's title field — and while that is empty, its key (an item with no
 *  ItemName reads as its ItemCode, not as "New item"), the create title or the entity's label. */
export function recordTitle(header: HeaderConfig, ctx: HeaderActionContext, label: string, t: (key: string, ...params: Array<string | number>) => string): string {
  if (ctx.isNew) return header.createTitle ?? t("UI_NEW", label);
  const keyField = ctx.constraints?.keys.length === 1 ? ctx.constraints.keys[0] : undefined;
  return formatField(ctx.formData, ctx.constraints?.fields, header.titleField)
    || (keyField ? String(ctx.formData[keyField] ?? "") : "") || header.createTitle || label;
}

/** Title: {@link recordTitle}. Subtitle: the subtitle fields, formatted by their metadata type. */
export function objectPageTitle(o: {
  header: HeaderConfig;
  formData: Row;
  ctx: HeaderActionContext;
  label: string;
  /** Edit, shown in display mode when the page may edit */
  onEdit?: () => void;
  editDisabled?: boolean;
  navigation?: RecordNavigation;
  /** the trail above the title */
  breadcrumbs?: Crumb[];
  /** the messages button: a Toolbar child, first in the actions */
  messages?: ReactNode;
  /** the layout view menu + Adapt layout: Toolbar children, after the page's actions */
  layout?: ReactNode;
  t: (key: string, ...params: Array<string | number>) => string;
}): ReactElement<ObjectPageTitlePropTypes> {
  const { header, formData, ctx } = o;
  const fields = ctx.constraints?.fields;
  const title = recordTitle(header, ctx, o.label, o.t);
  const subtitle = ctx.isNew ? "" : (header.subtitleFields ?? [])
    .map((k) => formatField(formData, fields, k))
    .filter(Boolean)
    .join(" · ");
  const actions = header.actions?.(ctx);
  const navActions = header.navigationActions?.(ctx);
  const recordNav = o.navigation && !ctx.isNew ? o.navigation : undefined;
  // The trail names the record by what users quote: a document's DocNum (its key, DocEntry, is
  // internal), else the key itself (CardCode, ItemCode). A new record by the create title.
  const code = ctx.isNew ? null : formData.DocNum ?? formData[ctx.constraints?.keys[0] ?? ""];
  const crumb = code == null || code === "" ? title : String(code);
  const trail = o.breadcrumbs
    ? <PageBreadcrumbs items={o.breadcrumbs} current={crumb} style={recordNav ? TRAIL_BESIDE_NAV : undefined} />
    : null;
  // The record arrows before the trail, then a separator, as in the B1 Web Client. The title's
  // breadcrumbs area already stops a click there from toggling the header.
  const breadcrumbs = recordNav ? (
    <FlexBox alignItems="Center">
      <Button design="Transparent" icon="close-command-field" tooltip={o.t("UI_FIRST")} accessibleName={o.t("UI_FIRST")}
        disabled={recordNav.busy || recordNav.atFirst} onClick={recordNav.first} />
      <Button design="Transparent" icon="navigation-left-arrow" tooltip={o.t("UI_PREVIOUS")} accessibleName={o.t("UI_PREVIOUS")}
        disabled={recordNav.busy || recordNav.atFirst} onClick={recordNav.prev} />
      <Button design="Transparent" icon="navigation-right-arrow" tooltip={o.t("UI_NEXT")} accessibleName={o.t("UI_NEXT")}
        disabled={recordNav.busy || recordNav.atLast} onClick={recordNav.next} />
      <Button design="Transparent" icon="open-command-field" tooltip={o.t("UI_LAST")} accessibleName={o.t("UI_LAST")}
        disabled={recordNav.busy || recordNav.atLast} onClick={recordNav.last} />
      {trail ? <span role="separator" aria-orientation="vertical"
        style={{ flex: "none", width: "0.0625rem", height: "1rem", margin: "0 0.5rem", background: "var(--sapToolbar_SeparatorColor)" }} /> : null}
      {trail}
    </FlexBox>
  ) : trail ?? undefined;
  return (
    <ObjectPageTitle
      breadcrumbs={breadcrumbs}
      header={<Title>{title}</Title>}
      subHeader={subtitle ? <Text>{subtitle}</Text> : undefined}
      navigationBar={navActions ? <Toolbar design="Transparent"><ToolbarItem>{navActions}</ToolbarItem></Toolbar> : undefined}
      actionsBar={
        <Toolbar design="Transparent">
          {o.messages}
          {o.onEdit && !ctx.isEditMode ? (
            <ToolbarButton design="Emphasized" icon="edit" text={o.t("UI_EDIT")} disabled={o.editDisabled} onClick={o.onEdit} />
          ) : null}
          {/* A Toolbar child has to be a ToolbarButton/Select or be wrapped, or it never overflows. */}
          {actions ? <ToolbarItem>{actions}</ToolbarItem> : null}
          {o.layout}
        </Toolbar>
      }
    />
  );
}

function FacetValue({ facet, formData, meta }: { facet: Facet; formData: Row; meta: FieldConstraint | undefined }) {
  const i18n = useUiI18n();
  const v = formData[facet.field];
  if (facet.type === "status") {
    const code = String(v ?? "");
    const m = facet.statusMapping?.[code];
    const text = documentStatusText(code, m?.text ?? formatValue(v, meta?.Type, meta?.Options, isIntegerType(meta?.EdmType)), i18n.getText.bind(i18n));
    return <ObjectStatus state={m?.state ?? "None"}>{text}</ObjectStatus>;
  }
  if (facet.type === "date") return <Text>{formatValue(v, "date")}</Text>;
  const unit = facet.unitField ? formData[facet.unitField] : undefined;
  return <Title level="H4">{`${formatValue(v, "number")}${unit ? ` ${String(unit)}` : ""}`}</Title>;
}

/** The KPI strip: one block per facet with a value on the record. */
export function objectPageHeaderArea(
  facets: Facet[] | undefined, formData: Row, fields: Record<string, FieldConstraint> | undefined,
  /** page-level information (what posting this record will do), above the facets */
  notice?: ReactNode,
): ReactElement<ObjectPageHeaderPropTypes> | undefined {
  const shown = (facets ?? []).filter((f) => formData[f.field] !== undefined && formData[f.field] !== null && formData[f.field] !== "");
  if (!shown.length && !notice) return undefined;
  return (
    <ObjectPageHeader>
      {notice ? <div style={{ marginBottom: shown.length ? "1rem" : undefined }}>{notice}</div> : null}
      <FlexBox wrap="Wrap" style={{ gap: "2rem" }}>
        {shown.map((f) => (
          <FlexBox key={f.field} direction="Column" style={{ gap: "0.25rem" }}>
            <Label>{f.label ?? fields?.[f.field]?.Label ?? f.field}</Label>
            <FacetValue facet={f} formData={formData} meta={fields?.[f.field]} />
          </FlexBox>
        ))}
      </FlexBox>
    </ObjectPageHeader>
  );
}
