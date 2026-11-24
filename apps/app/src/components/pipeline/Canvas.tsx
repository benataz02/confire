import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button, Card, CardHeader, Icon, Menu, MenuItem, Tag } from "@ui5/webcomponents-react";
import { applyMove, canDrop, stepInfo, type PipelineStep } from "@confire/db/pipeline";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { stepIcon, stepLabel } from "@confire/ui/timeline/stepView.ts";
import { useI18n } from "../../i18n.ts";
import { layoutOf, type Placed } from "./layout.ts";
import { fixedAt, insertAt, nudge, type Insert } from "./edit.ts";

// Settings → Pipelines' canvas (pipelines spec §5.7): n8n's dotted ground, the main chain left to right,
// the lost steps under its start ("from any step"), reclamation under what it hangs off. The geometry is
// layoutOf's; nodes have a fixed size on a fixed grid, so the lines are computed, not measured.

const W = 208, H = 112, NODE_W = 176, NODE_H = 84, PAD = 24; // px: a 13rem × 7rem grid, an 11rem node

const at = (col: number, row: number) => ({ x: PAD + col * W, y: PAD + row * H });

export function Canvas({ steps, beas, selected, problems, onSelect, onChange }: {
  steps: PipelineStep[];
  beas: boolean;
  selected: string | null;
  /** step keys with a Negative problem: outlined */
  problems: Set<string>;
  onSelect: (key: string | null) => void;
  onChange: (steps: PipelineStep[], select?: string) => void;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...p: string[]) => i18n.getText(key, ...p);
  const word = (s: PipelineStep) => stepLabel(s, (k) => ui.getText(k));
  const l = layoutOf(steps, beas);
  const [drag, setDrag] = useState<number | null>(null);
  const [plus, setPlus] = useState<{ at: number; opener: HTMLElement } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const cols = Math.max(l.main.length, l.lost.length, 1);
  const rows = l.lost.length || l.reclamation ? 2 : 1;
  const index = (key: string) => steps.findIndex((s) => s.key === key);
  const remove = (key: string) => { onChange(steps.filter((s) => s.key !== key)); if (selected === key) onSelect(null); };

  // The "+" between two main nodes inserts before the right one; after the last, at the end.
  const insertIndex = (i: number) => (i + 1 < l.main.length ? index(l.main[i + 1]!.key) : steps.length);
  const insert = (what: Insert) => {
    if (!plus) return;
    const label = what.kind === "lost" ? t("PIPELINE_NEW_LOST") : what.kind === "won" ? t("PIPELINE_NEW_WON") : t("PIPELINE_NEW_STEP");
    const r = insertAt(steps, plus.at, what, label);
    onChange(r.steps, r.key);
  };

  // Keyboard (spec §5.7): the nodes in pipeline order; ←/→ focus, Alt+←/→ move, Enter opens, Delete removes.
  const keyDown = (e: KeyboardEvent<HTMLDivElement>, s: PipelineStep) => {
    // Keys typed in the node's "…" button or its menu are theirs: Delete there must not remove the node.
    if (e.target !== e.currentTarget) return;
    // DOM order is the drawing's (chain, exits); focus follows the pipeline's.
    const nodes = [...(root.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])]
      .sort((a, b) => index(a.dataset.step!) - index(b.dataset.step!));
    const here = nodes.findIndex((n) => n.dataset.step === s.key);
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.altKey) {
      const next = nudge(steps, s.key, e.key === "ArrowLeft" ? -1 : 1);
      if (next) { onChange(next, s.key); requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-step="${s.key}"]`)?.focus()); }
      e.preventDefault();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      nodes[here + (e.key === "ArrowLeft" ? -1 : 1)]?.focus();
      e.preventDefault();
    } else if (e.key === "Enter") onSelect(s.key);
    else if (e.key === "Delete") remove(s.key);
  };

  const node = (p: Placed, row: number) => {
    const s = steps.find((x) => x.key === p.key)!;
    const info = stepInfo(steps, s.key, true)!;
    const { x, y } = at(p.col, row);
    const outline = problems.has(s.key) ? "var(--sapErrorBorderColor)" : selected === s.key ? "var(--sapSelectedColor)" : null;
    const i = index(s.key);
    const sub = s.fixed ? t("PIPELINE_FIXED") : [t(`PIPELINE_TURN_${info.turn.toUpperCase()}`), info.outcome !== "open" ? t(`LIST_OUTCOME_${info.outcome.toUpperCase()}`) : null].filter(Boolean).join(" · ");
    return (
      <div key={s.key} role="listitem" tabIndex={0} data-step={s.key} aria-label={word(s)} aria-current={selected === s.key ? "true" : undefined}
        draggable={!s.fixed} onKeyDown={(e) => keyDown(e, s)} onClick={() => onSelect(s.key)}
        onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; }}
        onDragEnd={() => setDrag(null)}
        onDragOver={(e) => { if (drag !== null && canDrop(steps, drag, i)) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); if (drag !== null && canDrop(steps, drag, i)) onChange(applyMove(steps, drag, i), steps[drag]!.key); setDrag(null); }}
        style={{
          position: "absolute", left: x, top: y, width: NODE_W, height: NODE_H, pointerEvents: "auto", opacity: p.dimmed ? 0.55 : 1, cursor: s.fixed ? "pointer" : "grab",
          borderRadius: "var(--sapTile_BorderCornerRadius, .75rem)", outline: outline ? `2px solid ${outline}` : undefined, outlineOffset: 2,
        }}>
        <Card style={{ height: "100%" }} header={
          <CardHeader titleText={word(s)} subtitleText={sub}
            avatar={<Icon name={s.fixed ? "locked" : stepIcon(s)} />}
            action={<NodeMenu canLeft={!!nudge(steps, s.key, -1)} canRight={!!nudge(steps, s.key, 1)} fixed={!!s.fixed}
              onLeft={() => onChange(nudge(steps, s.key, -1)!, s.key)} onRight={() => onChange(nudge(steps, s.key, 1)!, s.key)}
              onDelete={() => remove(s.key)} />} />
        }>
          <div style={{ display: "flex", gap: "0.25rem", padding: "0 1rem", flexWrap: "wrap" }}>
            {s.stallDays ? <Tag design="Set2" colorScheme="8">{t("PIPELINE_STALL_TAG", String(s.stallDays))}</Tag> : null}
            {p.dimmed ? <Tag design="Critical">{t("PIPELINE_NEEDS_BEAS")}</Tag> : null}
          </div>
        </Card>
      </div>
    );
  };

  // Lines: right edge to left edge along the chain, dashed down to the exits.
  const mid = (col: number, row: number) => ({ x: at(col, row).x + NODE_W / 2, y: at(col, row).y + NODE_H / 2 });
  const chain = l.main.slice(1).map((n, i) => {
    const a = at(l.main[i]!.col, 0), b = at(n.col, 0);
    return { d: `M ${a.x + NODE_W} ${a.y + NODE_H / 2} L ${b.x - 6} ${b.y + NODE_H / 2}`, dashed: false };
  });
  const exits = [
    ...l.lost.map((n) => ({ d: `M ${mid(n.col, 0).x} ${at(n.col, 0).y + NODE_H} L ${mid(n.col, 1).x} ${at(n.col, 1).y - 6}`, dashed: true })),
    ...(l.reclamation ? l.reclamation.joins.map((k) => {
      const j = l.main.find((n) => n.key === k)!;
      return { d: `M ${mid(j.col, 0).x} ${at(j.col, 0).y + NODE_H} L ${mid(l.reclamation!.col, 1).x} ${at(l.reclamation!.col, 1).y - 6}`, dashed: true };
    }) : []),
  ];
  const ground: CSSProperties = {
    position: "relative", overflow: "auto", minHeight: PAD * 2 + rows * H, borderRadius: "var(--sapElement_BorderCornerRadius)",
    background: "radial-gradient(var(--sapContent_ForegroundBorderColor) 1px, transparent 1px) 0 0 / 1rem 1rem, var(--sapBackgroundColor)",
    border: "1px solid var(--sapGroup_ContentBorderColor)",
  };

  return (
    <div style={ground} onClick={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
      <div ref={root} style={{ position: "relative", width: PAD * 2 + cols * W, height: PAD + rows * H }}>
        <svg width={PAD * 2 + cols * W} height={PAD + rows * H} style={{ position: "absolute", inset: 0, pointerEvents: "none" }} aria-hidden>
          <defs>
            <marker id="cf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0 L10 5 L0 10 z" fill="var(--sapList_BorderColor)" />
            </marker>
          </defs>
          {[...chain, ...exits].map((p, i) => (
            <path key={i} d={p.d} fill="none" stroke="var(--sapList_BorderColor)" strokeWidth={2} markerEnd="url(#cf-arrow)"
              strokeDasharray={p.dashed ? "5 4" : undefined} />
          ))}
          {l.lost.length ? (
            <text x={mid(l.lost[0]!.col, 0).x + 8} y={at(0, 0).y + NODE_H + (H - NODE_H) / 2 + 4} fontSize="11"
              fill="var(--sapContent_LabelColor)" fontFamily="var(--sapFontFamily)">{t("PIPELINE_FROM_ANY")}</text>
          ) : null}
        </svg>
        {/* "+" on each line, and after the last node. */}
        {l.main.map((n, i) => {
          const a = at(n.col, 0);
          const x = i + 1 < l.main.length ? a.x + NODE_W + (W - NODE_W) / 2 : a.x + NODE_W + 12;
          return (
            <Button key={`plus-${n.key}`} icon="add" design="Default" tooltip={t("PIPELINE_ADD_HERE")} accessibleName={t("PIPELINE_ADD_HERE")}
              accessibilityAttributes={{ hasPopup: "menu" }}
              style={{ position: "absolute", left: x - 14, top: a.y + NODE_H / 2 - 14, minWidth: 28, width: 28, height: 28, borderRadius: "50%", padding: 0 }}
              onClick={(e) => setPlus({ at: insertIndex(i), opener: e.currentTarget as HTMLElement })} />
          );
        })}
        {/* The list holds the nodes only (the "+" buttons are not its items); it lets clicks through to them. */}
        <div role="list" aria-label={t("PIPELINE_STEPS")} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          {l.main.map((n) => node(n, 0))}
          {l.lost.map((n) => node(n, 1))}
          {l.reclamation ? node(l.reclamation, 1) : null}
        </div>
      </div>
      {plus ? (
        <Menu open opener={plus.opener} onClose={() => setPlus(null)}
          onItemClick={(e) => {
            const v = (e.detail.item as HTMLElement).dataset.add!;
            insert(v === "custom" || v === "won" || v === "lost" ? { kind: v } : { kind: "fixed", key: v as never });
          }}>
          <MenuItem data-add="custom" icon="add" text={t("PIPELINE_ADD_CUSTOM")} />
          <MenuItem data-add="won" icon="accept" text={t("PIPELINE_ADD_WON")} />
          <MenuItem data-add="lost" icon="decline" text={t("PIPELINE_ADD_LOST")} />
          {fixedAt(steps, plus.at, beas).map((k) => (
            <MenuItem key={k} data-add={k} icon="locked" text={stepLabel({ key: k }, (x) => ui.getText(x))} />
          ))}
        </Menu>
      ) : null}
    </div>
  );
}

/** A node's "…": Move left, Move right, Delete — a fixed node: Delete only. */
function NodeMenu({ canLeft, canRight, fixed, onLeft, onRight, onDelete }: {
  canLeft: boolean; canRight: boolean; fixed: boolean; onLeft: () => void; onRight: () => void; onDelete: () => void;
}) {
  const i18n = useI18n();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button design="Transparent" icon="overflow" accessibleName={i18n.getText("PIPELINE_NODE_MENU")} accessibilityAttributes={{ hasPopup: "menu" }}
        onClick={(e) => { e.stopPropagation(); setOpener(e.currentTarget as HTMLElement); }} />
      {opener ? (
        <Menu open opener={opener} onClose={() => setOpener(null)}
          onItemClick={(e) => ({ left: onLeft, right: onRight, delete: onDelete })[(e.detail.item as HTMLElement).dataset.act as "left"]()}>
          {fixed ? null : <MenuItem data-act="left" icon="navigation-left-arrow" text={i18n.getText("PIPELINE_MOVE_LEFT")} disabled={!canLeft} />}
          {fixed ? null : <MenuItem data-act="right" icon="navigation-right-arrow" text={i18n.getText("PIPELINE_MOVE_RIGHT")} disabled={!canRight} />}
          <MenuItem data-act="delete" icon="delete" text={i18n.getText("PIPELINE_DELETE_STEP")} />
        </Menu>
      ) : null}
    </>
  );
}
