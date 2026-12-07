import type { Next, Step } from "@confire/db/lifecycle";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";

type T = (key: string, ...params: string[]) => string;

/** The progress bar's words on the quotation page: whose move it is (its `next`, the customer named, the
 *  step after this one for a quotation SAP is moving on) and its accessible name. `ui` reads the
 *  @confire/ui bundle, where the step names are. */
export function journeyText(t: T, ui: (k: string) => string, j: { step: number; next: Next; labels: Step[] }, cardName = "") {
  const label = (i: number) => (j.labels[i] ? stepLabel(j.labels[i]!, ui) : "");
  return {
    nextText: t(`QUOTATION_NEXT_${j.next.toUpperCase()}`, cardName, label(j.step + 1)),
    ariaLabel: t("QUOTATION_JOURNEY_ARIA", String(j.step + 1), String(j.labels.length), label(j.step)),
  };
}
