import { sql, type SQL } from "drizzle-orm";
import { configuration, journeyOf, type Next } from "@confire/db";
import { perStepSql, type TenantPipelines } from "../pipeline-sql.ts";

// The portal home's one rule (spec 2026-11-06-portal-home; pipelines spec §5.4): where a request stands
// on its pipeline and whose move is next — `journeyOf`, pure, in @confire/db/pipeline. This file only
// mirrors it in SQL for the projects list the home tiles open, and counts the banner's figures.

export type { Next };

/** journeyOf's `next` in SQL, for the projects list's filter: the rule run over every (pipeline, step) of
 *  the tenant (perStepSql), private and not — so the list and the tile's count can never disagree. */
export function nextSql(pipelines: TenantPipelines): SQL<Next> {
  const of = (clientPrivate: boolean) => perStepSql(pipelines, (steps, step) =>
    journeyOf(steps, { step, portal: true, clientPrivate, entered: null }).next);
  return sql<Next>`(case when ${configuration.clientPrivate} then ${of(true)} else ${of(false)} end)`;
}

/** Finished requests leave home (unless pinned): won and at the end, or lost. */
export const FINISHED: Next[] = ["done", "lost"];

/** The banner's three to-dos. */
export function figuresOf(nexts: Next[]): { needAnswer: number; withSupplier: number; inDelivery: number } {
  const n = (...of: Next[]) => nexts.filter((x) => of.includes(x)).length;
  return { needAnswer: n("answer", "changes"), withSupplier: n("review"), inDelivery: n("progress") };
}
