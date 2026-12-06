import { sql, type SQL } from "drizzle-orm";
import { journeyOf, quotation, type Next } from "@confire/db";
import { perStepSql } from "../lifecycle/lifecycle-sql.ts";

// The portal home's one rule (spec 2026-11-06-portal-home; quotations spec §5.4): where a quotation stands and
// whose move is next — `journeyOf`, pure, in @confire/db/lifecycle. This file only mirrors it in SQL for the
// quotations list the home tiles open, and counts the banner's figures.

export type { Next };

/** journeyOf's `next` in SQL, for the quotations list's filter: the rule run over every step (perStepSql),
 *  private and not — so the list and the tile's count can never disagree. */
export function nextSql(): SQL<Next> {
  const of = (clientPrivate: boolean) => perStepSql((lc, step) =>
    journeyOf(lc, { step, clientPrivate, fromPortal: true, posted: false, entered: null, submitted: null }).next);
  return sql<Next>`(case when ${quotation.clientPrivate} then ${of(true)} else ${of(false)} end)`;
}

/** Finished quotations leave home (unless pinned): won and at the end, or lost. */
export const FINISHED: Next[] = ["done", "lost"];

/** The banner's three to-dos. */
export function figuresOf(nexts: Next[]): { needAnswer: number; withSupplier: number; inDelivery: number } {
  const n = (...of: Next[]) => nexts.filter((x) => of.includes(x)).length;
  return { needAnswer: n("answer"), withSupplier: n("review"), inDelivery: n("progress") };
}
