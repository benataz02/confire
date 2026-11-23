import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { db, project } from "@confire/db";
import { t } from "./i18n/index.ts";

// Project folders (spec 2026-11-23 §5.6): the ONLY writer of `project` and of configuration.project_id.
// A folder has no step, no events and no history.

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The folder, this tenant's, may take configurations of these customers: one with a customer refuses
 *  another's (a configuration without a customer is nobody else's). */
export async function assertFilable(q: DbOrTx, tenantId: string, projectId: string, cardCodes: (string | null)[]) {
  const [p] = await q.select({ cardCode: project.cardCode }).from(project)
    .where(and(eq(project.id, projectId), eq(project.tenantId, tenantId))).limit(1);
  if (!p) throw new ORPCError("NOT_FOUND");
  if (p.cardCode && cardCodes.some((c) => c !== null && c !== p.cardCode))
    throw new ORPCError("BAD_REQUEST", { message: t("PROJECT_OTHER_CUSTOMER") });
}
