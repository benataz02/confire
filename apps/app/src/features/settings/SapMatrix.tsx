import { createContext, useContext, useEffect, useMemo, useRef, type RefObject } from "react";
import {
  AnalyticalTable, Button, FlexBox, ObjectStatus, SegmentedButton, SegmentedButtonItem, Text,
  type AnalyticalTableCellInstance, type AnalyticalTableColumnDefinition, type AnalyticalTableInstance,
} from "@ui5/webcomponents-react";
import type { SapLevel } from "@confire/db/sap-access";
import { useI18n } from "../../i18n.ts";
import type { Row } from "./accessTree.ts";

const LEVELS: readonly SapLevel[] = ["none", "read", "write"];
const LEVEL_TEXT: Record<SapLevel, string> = { none: "ACCESS_NONE", read: "ACCESS_READ", write: "ACCESS_WRITE" };
const groupText = (g: string) => `SAP_GROUP_${g.replace(/-/g, "_").toUpperCase()}`;
const muted = { color: "var(--sapContent_LabelColor)" };

/** What the access cells read that changes while the table stays: through a context, because a column's
 *  `Cell` must keep its identity — a new one is a new component type, and every visible row's buttons
 *  were torn down and laid out again on each save (the matrix's slowness, not the row count). */
const Live = createContext<{
  disabled: boolean; nonce: number; onSet: (row: Row, level: SapLevel) => void; last: RefObject<string | null>;
} | null>(null);

function AccessCell({ row }: AnalyticalTableCellInstance) {
  const { disabled, nonce, onSet, last } = useContext(Live)!;
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  const r = row.original as Row;
  const group = !!r.subRows;
  return (
    // The table moves between cells on the arrow keys; inside the buttons they belong to the
    // buttons (None/Read/Write), as everywhere else in UI5.
    <FlexBox alignItems="Center" style={{ gap: "0.25rem" }}
      onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation(); }}>
      {/* A group: Multiple, so a mixed group shows no item selected. What was drawn is known (none
          when mixed, else r.level), so the picked item is the selected one that is not r.level —
          read off selection-change, which Enter/Space fire too (an item's click is the mouse's
          only). None of them: the drawn level was clicked off, and onSet with it only redraws. */}
      <SegmentedButton key={`${r.id}|${r.level}|${nonce}`} data-access-row={r.id} itemsFitContent
        selectionMode={group ? "Multiple" : "Single"}
        accessibleName={`${t("ACCESS_COL_ACCESS")}: ${group ? t(groupText(r.group!)) : r.label}`}
        onSelectionChange={(e) => {
          const levels = e.detail.selectedItems.map((i) => (i as HTMLElement).dataset.level as SapLevel);
          const l = levels.find((x) => x !== r.level);
          last.current = r.id;
          if (l) onSet(r, l);
          else if (group && r.level !== "mixed") onSet(r, r.level);
        }}>
        {LEVELS.map((l) => (
          <SegmentedButtonItem key={l} data-level={l} selected={r.level === l} disabled={disabled}>
            {t(LEVEL_TEXT[l])}
          </SegmentedButtonItem>
        ))}
      </SegmentedButton>
      {r.changed ? (
        <Button design="Transparent" icon="reset" disabled={disabled} tooltip={t("ACCESS_RESET_ROW")}
          accessibleName={t("ACCESS_RESET_ROW")} onClick={() => { last.current = r.id; onSet(r, r.base!); }} />
      ) : null}
    </FlexBox>
  );
}

/** Settings → Users' matrix: SAP's entity sets in their groups, each with its None/Read/Write. A group
 *  row's buttons set every entity under it (the ones a search left). `nonce` changes after every answer:
 *  UI5 keeps the clicked item selected and React never rewrites an unchanged `selected`, so a refused
 *  pick remounts every button, and a kept one the rows whose level moved (their key) — which drops the
 *  keyboard's focus, so the row last set gets it back (a keyboard user sets one row after another). */
export function SapMatrix({ tree, userView, search, disabled, nonce, onSet }: {
  tree: Row[]; userView: boolean; search: string; disabled: boolean; nonce: number;
  onSet: (row: Row, level: SapLevel) => void;
}) {
  const i18n = useI18n();
  const t = i18n.getText.bind(i18n);
  // The row whose buttons were last used; after the answer's remount, focus returns to its buttons.
  const last = useRef<string | null>(null);
  useEffect(() => {
    const id = last.current;
    // Only when the remount dropped it: focus the user moved elsewhere stays where it went.
    if (!id || (document.activeElement && document.activeElement !== document.body)) return;
    const seg = document.querySelector(`[data-access-row="${CSS.escape(id)}"]`);
    (seg?.querySelector<HTMLElement>("[selected]") ?? seg?.querySelector<HTMLElement>("[data-level]"))?.focus();
  }, [nonce, tree]);

  const columns = useMemo<AnalyticalTableColumnDefinition[]>(() => [
    {
      id: "label", Header: t("ACCESS_COL_TYPE"), accessor: "label", minWidth: 160,
      Cell: ({ row }: AnalyticalTableCellInstance) => {
        const r = row.original as Row;
        if (r.subRows) {
          return <Text style={{ fontWeight: "bold" }}>{`${t(groupText(r.group!))} (${r.summary!.total})`}</Text>;
        }
        return (
          <FlexBox alignItems="Center" style={{ gap: "0.5rem", minWidth: 0 }}>
            <Text maxLines={1}>{r.label}</Text>
            {r.changed ? <ObjectStatus state="Information">{t("ACCESS_CHANGED")}</ObjectStatus> : null}
          </FlexBox>
        );
      },
    },
    {
      // The first to go on a narrow table: the record type and its access are the matrix.
      id: "name", Header: t("ACCESS_COL_NAME"), accessor: "name", minWidth: 160, responsiveMinWidth: 640,
      Cell: ({ row }: AnalyticalTableCellInstance) => {
        const r = row.original as Row;
        const s = r.summary;
        return <Text maxLines={1} style={muted}>{s ? t("ACCESS_SUMMARY", String(s.write), String(s.read), String(s.total - s.read - s.write)) : r.name}</Text>;
      },
    },
    ...(userView ? [{
      // Next to go: on a phone the row's Changed mark and reset button say it differs from the role.
      id: "base", Header: t("ACCESS_COL_ROLE"), accessor: "base", width: 110, responsiveMinWidth: 480,
      Cell: ({ row }: AnalyticalTableCellInstance) =>
        (row.original as Row).base ? <Text style={muted}>{t(LEVEL_TEXT[(row.original as Row).base!])}</Text> : null,
    }] : []),
    {
      id: "access", Header: t("ACCESS_COL_ACCESS"), width: 220, disableResizing: true,
      Cell: AccessCell,
    },
  ], [i18n, userView]); // `t` is i18n's own getText

  // A search opens the groups it hit and clearing it folds them again. Not by remounting the table on
  // the search (it was): a remount lays out every visible row's buttons again, ~200 ms a keystroke.
  const table = useRef<AnalyticalTableInstance>(null);
  useEffect(() => table.current?.toggleAllRowsExpanded?.(!!search), [search]);
  const reactTableOptions = useMemo(() => ({
    getRowId: (r: Row) => r.id,
    autoResetExpanded: false, autoResetSortBy: false, autoResetFilters: false,
  }), []);
  const highlight = useMemo(() => (r: Record<string, unknown>) => ((r as Row).changed ? "Information" : "None"), []);

  const live = useMemo(() => ({ disabled, nonce, onSet, last }), [disabled, nonce, onSet]);
  return (
    <Live.Provider value={live}>
      <AnalyticalTable tableInstance={table} data={tree} columns={columns}
        isTreeTable subRowsKey="subRows" selectionMode="None" sortable={false}
        visibleRowCountMode="AutoWithEmptyRows" reactTableOptions={reactTableOptions}
        withRowHighlight={userView} highlightField={highlight}
        noDataText={t("ACCESS_NO_MATCH")} style={{ height: "100%" }} />
    </Live.Provider>
  );
}
