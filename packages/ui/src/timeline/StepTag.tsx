import type { CSSProperties } from "react";
import { Icon, ObjectStatus, Tag, type ObjectStatusPropTypes } from "@ui5/webcomponents-react";
import type { StepColor } from "@confire/db/pipeline";
import { useUiI18n } from "../i18n.ts";
import { stepLabel, type StepView } from "./stepView.ts";

// The two ways both apps draw a configuration's step, each in the step's own colour (stepColor): UI5's
// indication colours, which ObjectStatus names Indication01–20 and Tag Set1/Set2 × colorScheme 1–10.
// Apart from stepView.ts because UI5 needs a DOM.

const indication = (c: StepColor) => `Indication${String(c).padStart(2, "0")}`;

/** A list's step cell: the step, and ⚠ when it has sat there longer than the step allows. */
export function StepCell({ step }: { step: StepView | undefined }) {
  const ui = useUiI18n();
  if (!step) return null;
  const text = stepLabel(step, (k) => ui.getText(k));
  return (
    // Only an inverted ObjectStatus draws Indication11–20.
    <ObjectStatus inverted state={indication(step.color) as ObjectStatusPropTypes["state"]} icon={step.stalled ? <Icon name="alert" mode="Decorative" /> : undefined}
      title={step.stalled ? ui.getText("UI_STEP_STALLED") : undefined}>{text}</ObjectStatus>
  );
}

/** A page title's step tag. */
export function StepTag({ step, style }: { step: StepView; style?: CSSProperties }) {
  const ui = useUiI18n();
  return (
    <Tag design={step.color > 10 ? "Set2" : "Set1"} colorScheme={String((step.color - 1) % 10 + 1)} style={style}>
      {stepLabel(step, (k) => ui.getText(k))}
    </Tag>
  );
}
