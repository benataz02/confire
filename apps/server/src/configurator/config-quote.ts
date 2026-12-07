import type { configuration } from "@confire/db";
import type { PricedConfig } from "@confire/db/draft-lines";

export type ConfigurationRow = typeof configuration.$inferSelect;

/** UDF on OQUT carrying the quotation's command id (the create form's key, quotations/post.ts), so a retried
 *  post finds the quotation it already posted instead of posting a second one. Must exist in the customer's B1:
 *  Confire makes it once the agent answers (agent-pairing.ts ensureUdfs). */
export const DEDUP_UDF = "U_CF_Key";

/** UDF on QUT1 naming the configuration a quotation line belongs to (its id): the line's prices are that
 *  configuration's (draft-lines.ts priceLines). Made with DEDUP_UDF by ensureUdfs. */
export const CONFIG_UDF = "U_CF_Config";

/** UDF on QUT1 holding the price the configuration gave a line (draft-lines.ts priceLines): a UnitPrice that
 *  differs from it is the salesperson's own. Made by ensureUdfs. */
export const CALC_PRICE_UDF = "U_CF_CalcPrice";

/** A stored configuration as `priceLines` reads it: its candidates' prices per engine batch, the pick, the
 *  extras. `current` false (a broken rule kept the last candidates on screen): nothing to price with. */
export const pricedOf = (c: Pick<ConfigurationRow, "id" | "candidates" | "selection" | "batches">, current = true): PricedConfig => ({
  id: c.id,
  candidates: current ? c.candidates.map((x) => ({
    perBatch: x.perBatch.map((b) => ({ batchQty: b.batchQty, unitPrice: b.outputs.unitPrice, unitCost: b.outputs.unitCost })),
  })) : [],
  pick: c.selection?.candidateIdx ?? null,
  batches: c.batches,
});
