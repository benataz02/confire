import { eq, max } from "drizzle-orm";
import { configModelVersion, type ModelVersionDetail, type ModelVersionKind, type PortalPricing } from "@confire/db";
import type { ModelDef } from "@confire/config-engine";
import type { Tx } from "../sap/sap-cache.ts";

// The only writer of config_model_version (spec 2026-11-13-model-versions-design.md). Every model
// write calls it inside its own transaction, so there is no write without its version and no
// version without its write.

/** Writes the model's next version and returns its number. The caller holds the model row's lock
 *  (or has just inserted the row), which is what keeps two writers off the same number; the unique
 *  index is the backstop. */
export async function addModelVersion(tx: Tx, v: {
  tenantId: string;
  modelId: string;
  kind: ModelVersionKind;
  detail?: ModelVersionDetail;
  changed?: string[];
  definition: ModelDef;
  portal: boolean;
  portalPricing: PortalPricing;
  savedBy: string | null;
}): Promise<number> {
  const [last] = await tx.select({ n: max(configModelVersion.version) })
    .from(configModelVersion).where(eq(configModelVersion.modelId, v.modelId));
  const version = (last?.n ?? 0) + 1;
  await tx.insert(configModelVersion).values({ ...v, version });
  return version;
}
