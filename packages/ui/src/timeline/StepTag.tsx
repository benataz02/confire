import type { CSSProperties } from "react";
import { ObjectStatus, Tag } from "@ui5/webcomponents-react";
import { useUiI18n } from "../i18n.ts";
import { stepLabel, type StepView } from "./stepView.ts";

// The two ways both apps draw a configuration's step. Apart from stepView.ts because UI5 needs a DOM.

/** A list's step cell: the step, and ⚠ when it has sat there longer than the step allows. */
export function StepCell({ step }: { step: StepView | undefined }) {
  const ui = useUiI18n();
  if (!step) return null;
  const text = stepLabel(step, (k) => ui.getText(k));
  return (
    <ObjectStatus inverted state={step.state} icon={step.stalled ? "alert" : undefined}
      title={step.stalled ? ui.getText("UI_STEP_STALLED") : undefined}>{text}</ObjectStatus>
  );
}

/** A page title's step tag. */
export function StepTag({ step, style }: { step: StepView; style?: CSSProperties }) {
  const ui = useUiI18n();
  return <Tag design={step.state === "None" ? "Neutral" : step.state} style={style}>{stepLabel(step, (k) => ui.getText(k))}</Tag>;
}
