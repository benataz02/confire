import type { FixedStepKey, StepColor, StepState } from "@confire/db/lifecycle";

// A quotation's step as every list, card and page of both apps draws it (lifecycle spec 2026-11-29):
// the key's words (`UI_STEP_<KEY>` in the @confire/ui bundle); its colour is the server's (stepState,
// pure, in @confire/db/lifecycle). Drawn by StepTag.tsx.

/** What a list row or a page carries of its step. */
export type StepView = { key: string; state: StepState; color: StepColor };

/** `t` reads the `@confire/ui` bundle (getText answers the key itself when it has none). */
type T = (key: string) => string;

/** A step's words: its translation, else the key as stored. */
export function stepLabel(s: { key: string }, t: T): string {
  const k = `UI_STEP_${s.key.toUpperCase()}`;
  const text = t(k);
  return text === k ? s.key : text;
}

/** "3 Drafts", a board column's head: `UI_STEP_<KEY>_PLURAL` when the language has one (English's
 *  participles have none: "3 Quoted"), else the singular. */
export function stepCountLabel(s: { key: string }, n: number, t: T): string {
  const k = `UI_STEP_${s.key.toUpperCase()}_PLURAL`;
  const plural = n !== 1 ? t(k) : k;
  return `${n} ${plural === k ? stepLabel(s, t) : plural}`;
}

/** A step filter's options: the given steps, once per key. */
export function stepOptions(steps: readonly { key: string }[], t: T): { value: string; label: string }[] {
  return [...new Set(steps.map((s) => s.key))].map((value) => ({ value, label: stepLabel({ key: value }, t) }));
}

/** The SAP or Beas document behind each fixed step: its timeline entity and icon. */
export const FIXED_DOC: Record<FixedStepKey, { entity: string; icon: string }> = {
  quoted: { entity: "Quotations", icon: "sales-quote" },
  ordered: { entity: "Orders", icon: "sales-order" },
  in_production: { entity: "Workorder", icon: "factory" },
  delivered: { entity: "DeliveryNotes", icon: "shipping-status" },
  invoiced: { entity: "Invoices", icon: "receipt" },
  reclamation: { entity: "Reclamation", icon: "alert" },
};

/** A step's icon: its document's for a fixed step, its own for the others. A key the lifecycle no longer
 *  holds (an old step's, in a `moved` event's history) reads as a staff step. */
const ICON: Record<string, string> = { private: "edit", submitted: "paper-plane", accepted: "approvals", declined: "decline" };
export const stepIcon = (s: { key: string }): string =>
  FIXED_DOC[s.key as FixedStepKey]?.icon ?? ICON[s.key] ?? "inspection";
