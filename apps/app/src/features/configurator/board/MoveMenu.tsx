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

// Moving a configuration to another custom step (lifecycle spec 2026-11-29, rule 2), wherever staff do it: the
// configuration page's footer and the board's cards. The targets are movesFor's (the server answers them
// on `configs.get`, the board computes them off the row); the server checks again.

export type Move = { to: string; kind: MoveKind };

/** configs.move, with the note a client reads: a move into the client's own step (changes requested) or
 *  into a lost step asks one on a request. Everything the move changes refetches. */
export function useMoveTo() {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const mutation = useMutation(orpc.configs.move.mutationOptions({
    onSuccess: (_r, input) => {
      void qc.invalidateQueries({ queryKey: orpc.configs.get.queryKey({ input: { id: input.id } }) });
      void qc.invalidateQueries({ queryKey: orpc.configs.rows.key() });
      void qc.invalidateQueries({ queryKey: orpc.requests.rows.key() });
      void qc.invalidateQueries({ queryKey: orpc.timeline.list.queryKey({ input: { configId: input.id } }) });
    },
  }));
  const run = async (id: string, to: string, o: { lifecycle: Lifecycle; cardName?: string }) => {
    const target = stepInfo(o.lifecycle, to);
    const label = stepLabel(target ?? { key: to }, (k) => ui.getText(k));
    let note: string | null | undefined;
    if (o.lifecycle.kind === "request" && target && (target.outcome === "lost" || target.turn === "client")) {
      note = await promptNote(target.outcome === "lost"
        ? { title: t("CONFIG_DECLINE_TITLE", label), actionText: label, message: t("CONFIG_DECLINE_MESSAGE", o.cardName ?? "") }
        : { title: t("CONFIG_SEND_BACK_TITLE"), actionText: label, message: t("CONFIG_SEND_BACK_MESSAGE", o.cardName ?? "") });
      if (note === null) return;
    }
    await mutation.mutateAsync({ id, to, ...(note ? { note } : {}) });
    toast(t("CONFIG_TOAST_MOVED", label));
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
        tooltip={compact ? i18n.getText("CONFIG_MOVE_TO") : undefined} accessibleName={i18n.getText("CONFIG_MOVE_TO")}
        onClick={(e) => { e.stopPropagation(); setOpener(e.currentTarget as HTMLElement); }}>
        {compact ? null : i18n.getText("CONFIG_MOVE_TO")}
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
