import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Menu, MenuItem, type ButtonPropTypes } from "@ui5/webcomponents-react";
import { stepInfo, type Lifecycle, type MoveKind } from "@confire/db/lifecycle";
import { promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { stepIcon, stepLabel } from "@confire/ui/timeline/stepView.ts";
import { orpc } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";

// Moving a quotation to another custom step (quotations spec §5.4), wherever staff do it: the quotation page's
// title and the board's cards. The targets are movesFor's (`quotations.get` answers them, the board computes them
// off the row); the server checks again.

export type Move = { to: string; kind: MoveKind };

/** quotations.move. Declining asks an optional note, which goes on the timeline. Everything the move changes
 *  refetches: the page, the list and board, the timeline. */
export function useMoveTo() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const mutation = useMutation(orpc.quotations.move.mutationOptions({
    onSuccess: () => void qc.invalidateQueries({ queryKey: orpc.quotations.key() }),
  }));
  const run = async (ref: { id: string } | { docEntry: number }, to: string, o: { lifecycle: Lifecycle }) => {
    const target = stepInfo(o.lifecycle, to);
    const label = stepLabel(target ?? { key: to }, (k) => ui.getText(k));
    let note: string | null | undefined;
    if (target?.outcome === "lost") {
      note = await promptNote({ title: t("QUOTATION_DECLINE_TITLE", label), actionText: label, message: t("QUOTATION_DECLINE_MESSAGE") });
      if (note === null) return;
    }
    await mutation.mutateAsync({ ...ref, to, ...(note ? { note } : {}) });
    toast(t("QUOTATION_TOAST_MOVED", label));
  };
  return { run, pending: mutation.isPending, error: mutation.error };
}

/** "Move to ▾": every target but the one drawn beside it, in lifecycle order. */
export function MoveMenu({ moves, lifecycle, onMove, disabled, design = "Default", compact }: {
  moves: Move[]; lifecycle: Lifecycle;
  onMove: (to: string) => void;
  disabled?: boolean; design?: ButtonPropTypes["design"];
  /** an icon alone, for a card's header (whose own click opens the card) */
  compact?: boolean;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (!moves.length) return null;
  return (
    <>
      <Button design={compact ? "Transparent" : design} icon={compact ? "process" : undefined} endIcon={compact ? undefined : "slim-arrow-down"}
        disabled={disabled} accessibilityAttributes={{ hasPopup: "menu" }}
        tooltip={compact ? i18n.getText("QUOTATION_MOVE_TO") : undefined} accessibleName={i18n.getText("QUOTATION_MOVE_TO")}
        onClick={(e) => { e.stopPropagation(); setOpener(e.currentTarget as HTMLElement); }}>
        {compact ? null : i18n.getText("QUOTATION_MOVE_TO")}
      </Button>
      {opener ? (
        <Menu open opener={opener} onClose={() => setOpener(null)}
          onItemClick={(e) => onMove((e.detail.item as HTMLElement).dataset.to!)}>
          {moves.map((m) => {
            const s = stepInfo(lifecycle, m.to) ?? { key: m.to };
            return <MenuItem key={m.to} data-to={m.to} text={stepLabel(s, (k) => ui.getText(k))} icon={stepIcon(s)} />;
          })}
        </Menu>
      ) : null}
    </>
  );
}
