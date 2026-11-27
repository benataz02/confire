import type { FixedStepKey, PipelineStep, StepColor, StepState } from "@confire/db/pipeline";

// A configuration's step as every list, card and page of both apps draws it (pipelines spec §5.4): the
// admin's label, else the key's words (`UI_STEP_<KEY>` in the @confire/ui bundle); its colour is the
// server's (stepState, pure, in @confire/db/pipeline). Drawn by StepTag.tsx.

/** What a list row or a page carries of its step. */
export type StepView = { key: string; label: string | null; state: StepState; color: StepColor; stalled?: boolean };

/** `t` reads the `@confire/ui` bundle (getText answers the key itself when it has none). */
type T = (key: string) => string;

/** A step's words: the admin's label, its translation, else the key as stored. */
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

/** A step filter's options: every step of the given pipelines, once per key. */
export function stepOptions(pipelines: { steps: PipelineStep[] }[], t: T): { value: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const p of pipelines) for (const s of p.steps) if (!seen.has(s.key)) seen.set(s.key, stepLabel(s, t));
  return [...seen].map(([value, label]) => ({ value, label }));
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
 *  just received, like Submitted) as sent, else whose turn it is. */
export function stepIcon(s: PipelineStep): string {
  if (s.fixed) return FIXED_DOC[s.fixed].icon;
  if (s.outcome === "won") return "accept";
  if (s.outcome === "lost") return "decline";
  if (s.editable === false) return "paper-plane";
  return s.turn === "client" ? "edit" : "inspection";
}
