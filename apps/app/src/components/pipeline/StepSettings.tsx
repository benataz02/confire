import { useState } from "react";
import {
  Bar, Button, Card, CardHeader, Form, FormItem, Input, Label, MultiInput, Option, SegmentedButton, SegmentedButtonItem, Select, Switch, Text, Token,
} from "@ui5/webcomponents-react";
import type { Outcome, PipelineStep, Turn } from "@confire/db/pipeline";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { FORM_LAYOUT } from "@confire/ui/formLayout.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { useI18n } from "../../i18n.ts";

// A node's settings (pipelines spec §5.7), beside the canvas: a custom step's name, turn, outcome,
// editability, stall and "passed when"; a fixed step says what enters it, read-only.

export function StepSettings({ step, errors, canLeft, canRight, onChange, onLeft, onRight, onDelete, onClose }: {
  step: PipelineStep;
  /** this step's problems by field (`label`, `turn`, `stallDays`, `key`…) */
  errors: Record<string, string>;
  canLeft: boolean; canRight: boolean;
  onChange: (next: PipelineStep) => void;
  onLeft: () => void; onRight: () => void; onDelete: () => void; onClose: () => void;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...p: string[]) => i18n.getText(key, ...p);
  const [criterion, setCriterion] = useState("");
  const set = (patch: Partial<PipelineStep>) => {
    const next = { ...step, ...patch };
    for (const k of Object.keys(patch) as (keyof PipelineStep)[]) if (patch[k] === undefined) delete next[k];
    onChange(next);
  };
  const state = (field: string) => (errors[field] ? "Negative" as const : "None" as const);
  const msg = (field: string) => (errors[field] ? <div>{errors[field]}</div> : undefined);
  const name = stepLabel(step, (k) => ui.getText(k));

  return (
    <Card style={{ width: "22rem", flex: "0 0 22rem", alignSelf: "flex-start" }}
      header={<CardHeader titleText={name} subtitleText={step.fixed ? t("PIPELINE_FIXED") : t("PIPELINE_CUSTOM")}
        action={<Button design="Transparent" icon="decline" accessibleName={t("PIPELINE_CLOSE")} onClick={onClose} />} />}>
      <div style={{ padding: "0 1rem 0.5rem" }}>
        {step.fixed ? (
          <Text style={{ display: "block", paddingBlock: "0.5rem" }}>{t(`PIPELINE_FIXED_${step.fixed.toUpperCase()}`)}</Text>
        ) : (
          <Form layout={FORM_LAYOUT} accessibleName={name}>
            <FormItem labelContent={<Label showColon for="ps-name">{t("PIPELINE_NAME")}</Label>}>
              {/* A seeded step shows its translated name until the admin types one. */}
              <Input id="ps-name" value={step.label ?? ""} placeholder={stepLabel({ key: step.key }, (k) => ui.getText(k))}
                valueState={state("label")} valueStateMessage={msg("label")} maxlength={60}
                onChange={(e) => set({ label: e.target.value.trim() || undefined })} />
            </FormItem>
            <FormItem labelContent={<Label showColon>{t("PIPELINE_TURN")}</Label>}>
              <SegmentedButton accessibleName={t("PIPELINE_TURN")}
                onSelectionChange={(e) => set({ turn: (e.detail.selectedItems[0] as HTMLElement).dataset.turn as Turn })}>
                <SegmentedButtonItem data-turn="staff" selected={(step.turn ?? "staff") === "staff"}>{t("PIPELINE_TURN_STAFF")}</SegmentedButtonItem>
                <SegmentedButtonItem data-turn="client" selected={step.turn === "client"}>{t("PIPELINE_TURN_CLIENT")}</SegmentedButtonItem>
              </SegmentedButton>
              {errors.turn ? <Text style={{ color: "var(--sapNegativeTextColor)" }}>{errors.turn}</Text> : null}
            </FormItem>
            <FormItem labelContent={<Label showColon>{t("PIPELINE_OUTCOME")}</Label>}>
              <Select value={step.outcome ?? "open"} onChange={(e) => {
                const v = e.detail.selectedOption.value as Outcome;
                set({ outcome: v === "open" ? undefined : v });
              }}>
                {(["open", "won", "lost"] as const).map((o) => <Option key={o} value={o}>{t(`LIST_OUTCOME_${o.toUpperCase()}`)}</Option>)}
              </Select>
            </FormItem>
            <FormItem labelContent={<Label showColon>{t("PIPELINE_EDITABLE")}</Label>}>
              <Switch checked={step.editable !== false} accessibleName={t("PIPELINE_EDITABLE")}
                onChange={(e) => set({ editable: e.target.checked ? undefined : false })} />
            </FormItem>
            {/* A number Input, not a StepInput: empty is "never", which a StepInput cannot say. */}
            <FormItem labelContent={<Label showColon for="ps-stall">{t("PIPELINE_STALL")}</Label>}>
              <Input id="ps-stall" type="Number" value={step.stallDays ? String(step.stallDays) : ""} placeholder={t("PIPELINE_STALL_NEVER")}
                valueState={state("stallDays")} valueStateMessage={msg("stallDays")}
                onChange={(e) => set({ stallDays: e.target.value === "" ? undefined : Number(e.target.value) })} />
            </FormItem>
            <FormItem labelContent={<Label showColon for="ps-criteria">{t("PIPELINE_CRITERIA")}</Label>}>
              {/* The server's caps (pipelines router): 10 criteria of 200 characters. */}
              <MultiInput id="ps-criteria" value={criterion} placeholder={t("PIPELINE_CRITERIA_HINT")} maxlength={200}
                disabled={(step.criteria?.length ?? 0) >= 10 && !criterion}
                onInput={(e) => setCriterion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !criterion.trim() || (step.criteria?.length ?? 0) >= 10) return;
                  set({ criteria: [...(step.criteria ?? []), criterion.trim()] });
                  setCriterion("");
                }}
                onTokenDelete={(e) => {
                  const gone = new Set(e.detail.tokens.map((x) => x.text));
                  const left = (step.criteria ?? []).filter((c) => !gone.has(c));
                  set({ criteria: left.length ? left : undefined });
                }}
                tokens={(step.criteria ?? []).map((c) => <Token key={c} text={c} />)} />
            </FormItem>
          </Form>
        )}
        {errors.key || errors.fixed ? <Text style={{ color: "var(--sapNegativeTextColor)", display: "block" }}>{errors.key ?? errors.fixed}</Text> : null}
      </div>
      <Bar design="Footer" endContent={
        <>
          {step.fixed ? null : <Button design="Transparent" icon="navigation-left-arrow" disabled={!canLeft} onClick={onLeft}>{t("PIPELINE_MOVE")}</Button>}
          {step.fixed ? null : <Button design="Transparent" endIcon="navigation-right-arrow" disabled={!canRight} onClick={onRight}>{t("PIPELINE_MOVE")}</Button>}
          <Button design="Transparent" icon="delete" onClick={onDelete}>{t("PIPELINE_DELETE_STEP")}</Button>
        </>
      } />
    </Card>
  );
}
