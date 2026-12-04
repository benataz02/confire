import { useNavigate, useSearch } from "@tanstack/react-router";
import { SegmentedButton, SegmentedButtonItem } from "@ui5/webcomponents-react";
import { useUiI18n } from "../i18n.ts";

/** The list's own page draws its board in the grid's place behind `?view=board`. Read off the route's
 *  own match, not `location`: `location` is already the next page's while it loads, so opening a card
 *  flashed the list before the configuration came up. */
export function useBoardView() {
  return useSearch({ strict: false, select: (s) => (s as { view?: string }).view === "board" });
}

/** A list's List | Board switch, last in the grid's bar. The filters in the URL stay: both draw them. */
export function ViewToggle() {
  const i18n = useUiI18n();
  const navigate = useNavigate();
  const board = useBoardView();
  return (
    <SegmentedButton accessibleName={i18n.getText("UI_BOARD_VIEW")}
      onSelectionChange={(e) => {
        const next = (e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.view === "board";
        void navigate({ to: ".", search: ((prev: Record<string, unknown>) => ({ ...prev, view: next ? "board" : undefined })) as never });
      }}>
      <SegmentedButtonItem data-view="list" icon="list" selected={!board} tooltip={i18n.getText("UI_BOARD_AS_LIST")} accessibleName={i18n.getText("UI_BOARD_AS_LIST")} />
      <SegmentedButtonItem data-view="board" icon="grid" selected={board} tooltip={i18n.getText("UI_BOARD_AS_BOARD")} accessibleName={i18n.getText("UI_BOARD_AS_BOARD")} />
    </SegmentedButton>
  );
}
