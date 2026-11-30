import { Fragment, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import {
  Button, Card, CardHeader, Form, FormItem, Icon, Input, Label, Menu, MenuItem, MultiInput, Option, Select, StepInput, Tag, Text, Title, Token,
} from "@ui5/webcomponents-react";
import { dealStepLabel, outcomeOf, type DealOutcome, type DealStep } from "@confire/db/crm";
import { addStep, chainOf, dropBefore, lostOf, patchStep, removeStep, shiftStep } from "./canvasOps.ts";
import { useT } from "./shared.tsx";

// The pipeline editor's canvas (CRM spec 2026-11-23 §5.3): an ordered chain drawn n8n-style from UI5 pieces
// and CSS — no graph library. The layout is computed from the step list (no position is stored): open and
// won steps left to right, lost steps under the start, joined by a dashed line "from any step". The lines
// draw the order only; staff move a deal to any step anyway. A node's settings sit in the side column.

type Line = { d: string; lost: boolean };

const OUTCOME_ICON: Record<DealOutcome, string> = { open: "circle-task", won: "sys-enter-2", lost: "sys-cancel-2" };

export function PipelineCanvas({ steps, onChange, editable, counts, problems }: {
  steps: DealStep[];
  onChange: (steps: DealStep[]) => void;
  editable: boolean;
  /** deals per step: a step deals sit on cannot be removed */
  counts: Record<string, number>;
  /** problem texts by step key (pipelineProblems, worded) */
  problems: Record<string, string[]>;
}) {
  const t = useT();
  const canvas = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const [selected, setSelected] = useState<string | null>(null);
  const [lines, setLines] = useState<{ list: Line[]; w: number; h: number }>({ list: [], w: 0, h: 0 });
  const [drag, setDrag] = useState<{ key: string; over: string | null } | null>(null);
  const [adder, setAdder] = useState<{ opener: HTMLElement; after: string | null } | null>(null);
  const [menu, setMenu] = useState<{ opener: HTMLElement; key: string } | null>(null);
  const chain = chainOf(steps);
  const lost = lostOf(steps);
  const order = [...chain, ...lost];
  const step = steps.find((s) => s.key === selected) ?? null;
  const label = (s: DealStep) => dealStepLabel(s, t);

  // The lines, from the nodes' boxes: re-measured whenever the steps or the canvas's size change.
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const box = (key: string) => {
        const r = nodes.current.get(key)?.getBoundingClientRect();
        return r && { l: r.left - base.left + el.scrollLeft, t: r.top - base.top + el.scrollTop, w: r.width, h: r.height };
      };
      const list: Line[] = [];
      for (let i = 0; i + 1 < chain.length; i++) {
        const a = box(chain[i]!.key), b = box(chain[i + 1]!.key);
        if (a && b) list.push({ d: `M ${a.l + a.w} ${a.t + a.h / 2} L ${b.l - 2} ${b.t + b.h / 2}`, lost: false });
      }
      const start = chain[0] && box(chain[0].key);
      for (const s of lost) {
        const b = box(s.key);
        if (!start || !b) continue;
        const x1 = start.l + start.w / 2, y1 = start.t + start.h, x2 = b.l + b.w / 2, y2 = b.t - 2;
        const mid = (y1 + y2) / 2;
        list.push({ d: `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`, lost: true });
      }
      setLines({ list, w: el.scrollWidth, h: el.scrollHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [steps]);

  const select = (key: string | null) => setSelected(key);
  // The selected step stays in view, also once the settings column has taken its share of the width.
  useLayoutEffect(() => {
    if (selected) nodes.current.get(selected)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  const focusNode = (key: string) => requestAnimationFrame(() => nodes.current.get(key)?.focus());
  const add = (after: string | null, outcome: DealOutcome) => {
    const r = addStep(steps, after, outcome, outcome === "won" ? t("CRM_STEP_WON") : outcome === "lost" ? t("CRM_STEP_LOST") : t("CRM_NEW_STEP"));
    onChange(r.steps);
    select(r.key);
    focusNode(r.key);
  };
  const removable = (key: string) => !(counts[key] ?? 0);
  const remove = (key: string) => {
    if (!removable(key)) return;
    const i = order.findIndex((s) => s.key === key);
    onChange(removeStep(steps, key));
    const next = order[i + 1] ?? order[i - 1];
    select(null);
    if (next) focusNode(next.key);
  };
  const shift = (key: string, dir: -1 | 1) => { onChange(shiftStep(steps, key, dir)); focusNode(key); };

  const onKey = (e: KeyboardEvent, key: string) => {
    const i = order.findIndex((s) => s.key === key);
    if (e.altKey && editable && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      shift(key, e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      const n = order[Math.min(i + 1, order.length - 1)];
      if (n) focusNode(n.key);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = order[Math.max(i - 1, 0)];
      if (n) focusNode(n.key);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(key);
    } else if ((e.key === "Delete" || e.key === "Backspace") && editable) {
      e.preventDefault();
      remove(key);
    }
  };

  const dragProps = (key: string) => editable ? {
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", key); setDrag({ key, over: null }); },
    onDragOver: (e: DragEvent) => { if (drag && drag.key !== key) { e.preventDefault(); if (drag.over !== key) setDrag({ ...drag, over: key }); } },
    onDragLeave: () => { if (drag?.over === key) setDrag({ ...drag, over: null }); },
    onDrop: (e: DragEvent) => { e.preventDefault(); if (drag) onChange(dropBefore(steps, drag.key, key)); setDrag(null); },
    onDragEnd: () => setDrag(null),
  } : {};

  const node = (s: DealStep) => {
    const o = outcomeOf(s);
    const issues = problems[s.key] ?? [];
    const n = counts[s.key] ?? 0;
    return (
      <div key={s.key} role="listitem" tabIndex={0} data-step={s.key} className="confire-canvas-node" data-outcome={o}
        aria-current={selected === s.key} data-problem={issues.length > 0} data-dragging={drag?.key === s.key} data-drop={drag?.over === s.key}
        aria-label={[label(s), t(`CRM_OUTCOME_KIND_${o.toUpperCase()}`), ...issues].join(", ")}
        ref={(el) => { if (el) nodes.current.set(s.key, el); else nodes.current.delete(s.key); }}
        // Capture: CardHeader swallows the native click (it fires its own, for `interactive` headers).
        onClickCapture={() => select(s.key)} onKeyDown={(e) => onKey(e, s.key)} {...dragProps(s.key)}>
        <Card header={
          <CardHeader titleText={label(s)}
            subtitleText={n ? t("CRM_DEALS_N", String(n)) : label(s) === t(`CRM_OUTCOME_KIND_${o.toUpperCase()}`) ? undefined : t(`CRM_OUTCOME_KIND_${o.toUpperCase()}`)}
            avatar={<Icon name={OUTCOME_ICON[o]} mode="Decorative" className={`confire-canvas-icon-${o}`} />}
            action={editable ? (
              <Button design="Transparent" icon="overflow" tooltip={t("CRM_MORE")} accessibleName={t("CRM_STEP_ACTIONS", label(s))}
                accessibilityAttributes={{ hasPopup: "menu" }}
                onClick={(e) => { e.stopPropagation(); setMenu({ opener: e.currentTarget as HTMLElement, key: s.key }); }} />
            ) : undefined} />
        }>
          {s.stallDays || s.criteria?.length ? (
            <div className="confire-canvas-node-meta">
              {s.stallDays ? <Tag design="Neutral" icon={<Icon name="lateness" />}>{t("CRM_STALL_DAYS", String(s.stallDays))}</Tag> : null}
              {s.criteria?.length ? <Tag design="Neutral" title={s.criteria.join("\n")}>{t("CRM_CRITERIA_N", String(s.criteria.length))}</Tag> : null}
            </div>
          ) : null}
        </Card>
      </div>
    );
  };

  const plus = (after: string | null, label: string) => editable ? (
    <div className="confire-canvas-plus">
      <Button icon="add" design="Default" tooltip={label} accessibleName={label} accessibilityAttributes={{ hasPopup: "menu" }}
        onClick={(e) => setAdder({ opener: e.currentTarget as HTMLElement, after })} />
    </div>
  ) : <div className="confire-canvas-gap" />;

  return (
    <div className="confire-canvas-shell">
    <div className="confire-canvas-wrap">
      <div ref={canvas} className="confire-canvas" onClick={(e) => { if (e.target === e.currentTarget) select(null); }}>
        <svg className="confire-canvas-lines" width={lines.w} height={lines.h} aria-hidden="true">
          <defs>
            <marker id="confire-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" />
            </marker>
          </defs>
          {lines.list.map((l, i) => <path key={i} d={l.d} className={l.lost ? "lost" : undefined} markerEnd="url(#confire-arrow)" />)}
        </svg>
        <div role="list" aria-label={t("CRM_PIPELINE_STEPS")} className="confire-canvas-board">
          <div className="confire-canvas-row">
            {plus(null, t("CRM_ADD_STEP_START"))}
            {chain.map((s, i) => (
              <Fragment key={s.key}>{node(s)}{plus(s.key, i + 1 < chain.length ? t("CRM_ADD_STEP_AFTER", label(s)) : t("CRM_ADD_STEP_END"))}</Fragment>
            ))}
          </div>
          <div className="confire-canvas-lost">
            {lost.length ? <Text className="confire-canvas-from-any">{t("CRM_FROM_ANY_STEP")}</Text> : null}
            {lost.map(node)}
            {editable ? (
              <Button icon="add" design="Transparent" onClick={() => add(null, "lost")}>{t("CRM_ADD_LOST")}</Button>
            ) : null}
          </div>
        </div>
      </div>

      {step ? (
      <aside className="confire-canvas-side" aria-label={t("CRM_STEP_SETTINGS")}>
          <StepSettings key={step.key} step={step} editable={editable} count={counts[step.key] ?? 0} issues={problems[step.key] ?? []}
            canLeft={(outcomeOf(step) === "lost" ? lost : chain)[0]?.key !== step.key}
            canRight={(outcomeOf(step) === "lost" ? lost : chain).at(-1)?.key !== step.key}
            onPatch={(p) => onChange(patchStep(steps, step.key, p))}
            onShift={(dir) => shift(step.key, dir)} onRemove={() => remove(step.key)} onClose={() => select(null)} />
      </aside>
      ) : null}

    </div>
    <Text className="confire-canvas-hint">{t(editable ? "CRM_CANVAS_HINT" : "CRM_CANVAS_PICK_READ")}</Text>
      {adder ? (
        <Menu open opener={adder.opener} onClose={() => setAdder(null)}
          onItemClick={(e) => add(adder.after, (e.detail.item as HTMLElement).dataset.outcome as DealOutcome)}>
          <MenuItem data-outcome="open" icon={OUTCOME_ICON.open} text={t("CRM_ADD_OPEN")} />
          <MenuItem data-outcome="won" icon={OUTCOME_ICON.won} text={t("CRM_ADD_WON")} />
          <MenuItem data-outcome="lost" icon={OUTCOME_ICON.lost} text={t("CRM_ADD_LOST")} />
        </Menu>
      ) : null}
      {menu ? (
        <Menu open opener={menu.opener} onClose={() => setMenu(null)}
          onItemClick={(e) => {
            const a = (e.detail.item as HTMLElement).dataset.action;
            if (a === "left") shift(menu.key, -1);
            else if (a === "right") shift(menu.key, 1);
            else if (a === "delete") remove(menu.key);
          }}>
          <MenuItem data-action="left" icon="navigation-left-arrow" text={t("CRM_MOVE_LEFT")} />
          <MenuItem data-action="right" icon="navigation-right-arrow" text={t("CRM_MOVE_RIGHT")} />
          <MenuItem data-action="delete" icon="delete" text={t("CRM_DELETE")} disabled={!removable(menu.key)}
            tooltip={removable(menu.key) ? undefined : t("CRM_STEP_HAS_DEALS")} />
        </Menu>
      ) : null}
    </div>
  );
}

/** One step's settings: name, outcome, stalled after, "passed when". */
function StepSettings({ step, editable, count, issues, canLeft, canRight, onPatch, onShift, onRemove, onClose }: {
  step: DealStep; editable: boolean; count: number; issues: string[]; canLeft: boolean; canRight: boolean;
  onPatch: (p: Partial<DealStep>) => void; onShift: (dir: -1 | 1) => void; onRemove: () => void; onClose: () => void;
}) {
  const t = useT();
  const [criterion, setCriterion] = useState("");
  const criteria = step.criteria ?? [];
  const addCriterion = () => {
    const c = criterion.trim();
    if (c && !criteria.includes(c)) onPatch({ criteria: [...criteria, c] });
    setCriterion("");
  };
  return (
    <>
      <header>
        <Title level="H5" wrappingType="None">{dealStepLabel(step, t)}</Title>
        <Button design="Transparent" icon="decline" tooltip={t("CRM_CLOSE")} accessibleName={t("CRM_CLOSE")} onClick={onClose} />
      </header>
      {issues.map((i) => <Text key={i} style={{ color: "var(--sapNegativeTextColor)" }}>{i}</Text>)}
      <Form layout="S1 M1 L1 XL1">
        <FormItem labelContent={<Label>{t("CRM_NAME")}</Label>}>
          {/* A seeded step shows its translated name until the admin types one of its own. */}
          <Input readonly={!editable} value={step.label ?? dealStepLabel({ key: step.key }, t)} maxlength={60}
            valueState={issues.length && step.label !== undefined && !step.label.trim() ? "Negative" : "None"}
            onInput={(e) => {
              const seeded = dealStepLabel({ key: step.key }, t);
              onPatch({ label: e.target.value === seeded && seeded !== step.key ? undefined : e.target.value });
            }} />
        </FormItem>
        <FormItem labelContent={<Label>{t("CRM_OUTCOME")}</Label>}>
          <Select disabled={!editable} onChange={(e) => onPatch({ outcome: e.detail.selectedOption.dataset.v as DealOutcome })}>
            {(["open", "won", "lost"] as const).map((o) => (
              <Option key={o} data-v={o} icon={OUTCOME_ICON[o]} selected={outcomeOf(step) === o}>{t(`CRM_OUTCOME_KIND_${o.toUpperCase()}`)}</Option>
            ))}
          </Select>
        </FormItem>
        {outcomeOf(step) === "open" ? (
          <FormItem labelContent={<Label>{t("CRM_STALL_AFTER_LABEL")}</Label>}>
            <StepInput readonly={!editable} min={0} max={3650} value={step.stallDays ?? 0}
              accessibleName={t("CRM_STALL_AFTER_LABEL")}
              onChange={(e) => onPatch({ stallDays: e.target.value ? Math.round(e.target.value) : undefined })} />
            <Text className="confire-canvas-hint confire-canvas-hint-field">{t("CRM_STALL_HINT")}</Text>
          </FormItem>
        ) : null}
        <FormItem labelContent={<Label>{t("CRM_PASSED_WHEN")}</Label>}>
          <MultiInput readonly={!editable} value={criterion} placeholder={editable ? t("CRM_CRITERION_HINT") : undefined}
            onInput={(e) => setCriterion(e.target.value)} onChange={addCriterion}
            onTokenDelete={(e) => {
              const gone = new Set(e.detail.tokens.map((tk) => tk.text));
              onPatch({ criteria: criteria.filter((c) => !gone.has(c)) });
            }}
            tokens={criteria.map((c) => <Token key={c} text={c} />)} />
        </FormItem>
      </Form>
      {editable ? (
        <div className="confire-canvas-side-actions">
          <Button icon="navigation-left-arrow" disabled={!canLeft} onClick={() => onShift(-1)}>{t("CRM_MOVE_LEFT")}</Button>
          <Button endIcon="navigation-right-arrow" disabled={!canRight} onClick={() => onShift(1)}>{t("CRM_MOVE_RIGHT")}</Button>
          <Button design="Transparent" icon="delete" disabled={count > 0} tooltip={count > 0 ? t("CRM_STEP_HAS_DEALS") : undefined} onClick={onRemove}>
            {t("CRM_DELETE")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
