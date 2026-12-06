import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { db, sapConnection } from "@confire/db";
import { tenantConnector, viaB1 } from "./b1.ts";
import { t } from "../platform/i18n/index.ts";

// The workspace's generic new item (quotations spec §5.2): the SAP item a quotation's new-item line posts on,
// the line's own code in U_CF_ItemCode until the order copy makes the real item (doc-copy.ts).

export async function newItemCodeOf(tenantId: string): Promise<string | null> {
  const [c] = await db.select({ code: sapConnection.newItemCode }).from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  return c?.code ?? null;
}

/** Settings → SAP's choice: an item in SAP — one read, stored in SAP's own spelling — or null to unset it (new-item
 *  lines then cannot be posted). */
export async function setNewItemCode(tenantId: string, code: string | null): Promise<{ itemCode: string | null }> {
  let itemCode: string | null = null;
  if (code !== null) {
    const { b1 } = await tenantConnector(tenantId);
    const found = await viaB1(() => b1.readEntity("Items", code, { select: ["ItemCode"] }))
      .then((r) => (r.data as { ItemCode?: unknown }).ItemCode, (e) => {
        if (e instanceof ORPCError && e.code === "NOT_FOUND") return undefined;
        throw e;
      });
    if (typeof found !== "string") throw new ORPCError("BAD_REQUEST", { message: t("NEW_ITEM_NOT_FOUND", code) });
    itemCode = found;
  }
  await db.update(sapConnection).set({ newItemCode: itemCode }).where(eq(sapConnection.tenantId, tenantId));
  return { itemCode };
}
