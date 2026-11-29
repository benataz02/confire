import type { FixedStepKey, Step, StepColor, StepState } from "@confire/db/lifecycle";

// A configuration's step as every list, card and page of both apps draws it (lifecycle spec 2026-11-29):
// the key's words (`UI_STEP_<KEY>` in the @confire/ui bundle); its colour is the server's (stepState,
// pure, in @confire/db/lifecycle). Drawn by StepTag.tsx.

/** What a list row or a page carries of its step. */
export type StepView = { key: string; state: StepState; color: StepColor };

/** `t` reads the `@confire/ui` bundle (getText answers the key itself when it has none). */
type T = (key: string) => string;

/** A step's words: its translation, else the key as stored. `label`: a bell row written while steps
 *  could be named (before 2026-11-29) carries the name it had. */
export function stepLabel(s: { key: string; label?: string | null }, t: T): string {
  if (s.label) return s.label;
  const k = `UI_STEP_${s.key.toUpperCase()}`;
  const text = t(k);
  return text === k ? s.key : text;
}

/** "3 Drafts", a board column's head: `UI_STEP_<KEY>_PLURAL` when the language has one (English's
 *  participles have none: "3 Quoted"), else the singular. An admin's label is free text, so it reads as
 *  typed: "3 Technical review". */
export function stepCountLabel(s: { key: string; label?: string | null }, n: number, t: T): string {
  const k = `UI_STEP_${s.key.toUpperCase()}_PLURAL`;
  const plural = n !== 1 && !s.label ? t(k) : k;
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

/** A step's icon: its document's for a fixed step; a custom one by its outcome, a step nobody edits (one
 *  just received, like Submitted) as sent, else whose turn it is. A bare key (a step no lifecycle holds
 *  any more) reads as a staff step. */
export function stepIcon(s: { key: string } & Partial<Omit<Step, "key">>): string {
  if (s.fixed) return FIXED_DOC[s.key as FixedStepKey].icon;
  if (s.outcome === "won") return "accept";
  if (s.outcome === "lost") return "decline";
  if (s.editable === false) return "paper-plane";
  return s.turn === "client" ? "edit" : "inspection";
}
