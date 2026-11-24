import { SegmentedButton, SegmentedButtonItem } from "@ui5/webcomponents-react";
import { useI18n } from "../../i18n.ts";

/** A list's List | Board switch (`?view=board`), in its title bar. */
export function ViewToggle({ board, onChange }: { board: boolean; onChange: (board: boolean) => void }) {
  const i18n = useI18n();
  return (
    <SegmentedButton accessibleName={i18n.getText("BOARD_VIEW")}
      onSelectionChange={(e) => onChange((e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.view === "board")}>
      <SegmentedButtonItem data-view="list" icon="list" selected={!board} tooltip={i18n.getText("BOARD_AS_LIST")} accessibleName={i18n.getText("BOARD_AS_LIST")} />
      <SegmentedButtonItem data-view="board" icon="grid" selected={board} tooltip={i18n.getText("BOARD_AS_BOARD")} accessibleName={i18n.getText("BOARD_AS_BOARD")} />
    </SegmentedButton>
  );
}
