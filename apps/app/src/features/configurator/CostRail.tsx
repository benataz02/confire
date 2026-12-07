import { createPortal } from "react-dom";
import {
  Card, CardHeader, IllustratedMessage, List, ListItemGroup, ListItemStandard,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import type { CostBreakdown, CostLine, LineRow } from "@confire/config-engine";
import { money } from "@confire/ui/format/money.ts";
import { useI18n } from "../../i18n.ts";
import { percent } from "./runView.ts";

// The cost rail beside every section of the process page, sticky under the title and anchor bar.
// ObjectPage has no slot for side content (each child becomes an anchor), so the rail is portaled
// into its content area and global.css reserves a quarter of that area for it; its sticky offset is
// ObjectPage's own header height (global.css). Every figure is the view's (config-engine costBreakdown). While an
// edit is out they are the last answer's: dimmed, not hidden.
// ponytail: no fall-down below the sections on a narrow screen; the title's toggle hides the rail.

/** `page` is the ObjectPage's root; `lines` the configuration's lines, which name each line's share. */
export function CostRail({ page, cost: c, lines, cur, busy, footerUp }: {
  page: HTMLElement | null;
  cost: CostBreakdown | undefined;
  lines: LineRow[];
  cur?: string;
  busy: boolean;
  footerUp: boolean;
}) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const content = page?.querySelector<HTMLElement>('[data-component-name="ObjectPageContent"]');
  if (!page || !content) return null;

  const line = (l: CostLine, key: string | number = l.label) =>
    <ListItemStandard key={key} type="Inactive" text={l.label} additionalText={money(l.amount, cur)} />;
  const group = (ls: CostLine[], title: string) =>
    ls.length ? <ListItemGroup headerText={title}>{ls.map((l) => line(l))}</ListItemGroup> : null;
  // The line's part code, else its description, else its number.
  const byItem = c?.lines.flatMap((r, i) => r
    ? [{ label: String(lines[i]?.U_CF_ItemCode ?? lines[i]?.ItemDescription ?? "").trim() || t("CONFIG_ITEM", String(i + 1)), amount: r.lineCost }]
    : []) ?? [];

  return createPortal(
    <aside className="confire-rail" aria-label={t("CONFIG_COST_ELEMENTS")}>
      <div style={{ maxHeight: `calc(${page.clientHeight}px - var(--_ui5wcr_ObjectPage_header_height) - ${footerUp ? "4.5rem" : "1rem"})` }}>
        {/* Read like a checkout: what the cost is made of, then the totals under a rule. */}
        <Card accessibleName={t("CONFIG_COST_ELEMENTS")} style={busy ? { opacity: 0.6 } : undefined}
          header={<CardHeader titleText={t("CONFIG_COST_ELEMENTS")} subtitleText={c ? t("CONFIG_COST_SUB", String(c.batchQty)) : undefined} />}>
          {c ? (
            <>
              <List separators="Inner">
                {group(c.materials, t("CONFIG_MATERIALS"))}
                {group(c.operations, t("CONFIG_OPERATIONS"))}
                {group(c.other, t("CONFIG_OTHER_COSTS"))}
              </List>
              <List separators="None" style={{ borderBlockStart: "1px solid var(--sapList_GroupHeaderBorderColor)" }}>
                <ListItemStandard type="Inactive" className="confire-total" text={t("CONFIG_TOTAL_COST")} additionalText={money(c.cost, cur)} />
                {line({ label: t("CONFIG_UNIT_COST"), amount: c.unitCost })}
                {line({ label: t("CONFIG_PRICE"), amount: c.price })}
                {/* Negative only below zero: any other threshold would be a policy this app does not have. */}
                <ListItemStandard type="Inactive" text={t("CONFIG_MARGIN")} additionalText={percent(c.margin)}
                  additionalTextState={c.margin !== null && c.margin < 0 ? "Negative" : "None"} />
              </List>
              {/* The same total on the other axis, by quotation line. One line would only repeat the
                  total, so it earns its space from two lines up. */}
              {byItem.length > 1 ? (
                <List separators="Inner">
                  <ListItemGroup headerText={t("CONFIG_COST_BY_ITEM")}>{byItem.map((l, i) => line(l, i))}</ListItemGroup>
                </List>
              ) : null}
            </>
          ) : (
            <IllustratedMessage name="NoData" design="ExtraSmall" titleText={t("CONFIG_NO_COSTS")}
              subtitleText={t("CONFIG_NO_COSTS_SUB")} />
          )}
        </Card>
      </div>
    </aside>,
    content,
  );
}
