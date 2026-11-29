import type { Next } from "@confire/db/lifecycle";

// The progress bar's one rule: the current step's ring says whose move it is, seen from the reader's
// side. `next` is journeyOf's (@confire/db/lifecycle), which the server answers on every page.

export type JourneyNext = Next;
export type Side = "internal" | "external";
export type Ring = "Critical" | "Negative" | "Neutral" | "Information";

/** Critical = the reader's own move, Information = someone else is at work, Neutral = a draft nobody
 *  sent, Negative = lost. [staff's view, client's view]. */
const RINGS: Record<JourneyNext, [Ring, Ring]> = {
  finish: ["Neutral", "Neutral"],
  review: ["Critical", "Information"],
  changes: ["Information", "Critical"],
  answer: ["Information", "Critical"],
  progress: ["Information", "Information"],
  done: ["Information", "Information"],
  lost: ["Negative", "Negative"],
};

export const ringOf = (next: JourneyNext, side: Side): Ring => RINGS[next][side === "internal" ? 0 : 1];
