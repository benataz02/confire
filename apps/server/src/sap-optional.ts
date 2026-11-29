import { eq } from "drizzle-orm";
import { db, organization } from "@confire/db";

// A workspace that runs without SAP (CRM spec 2026-11-23 §5.3): `sap.lobby` sends no admin to pairing, the
// B1 pages and the model builder leave the side navigation, quoting is unavailable. Confire's own workspace
// is the first. Set only by an operator (the admin panel's workspace page). Stored in Better Auth's
// `organization.metadata` (JSON text), so no generated-schema change; this file is its only reader and
// writer.

type Metadata = { sapOptional?: boolean } & Record<string, unknown>;

const parse = (raw: string | null): Metadata => {
  try {
    const v = JSON.parse(raw ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Metadata) : {};
  } catch {
    return {};
  }
};

export async function sapOptionalOf(tenantId: string): Promise<boolean> {
  const [row] = await db.select({ metadata: organization.metadata }).from(organization).where(eq(organization.id, tenantId)).limit(1);
  return parse(row?.metadata ?? null).sapOptional === true;
}

/** Any other key Better Auth or a later feature keeps in the metadata stays as it was. */
export async function setSapOptional(tenantId: string, on: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ metadata: organization.metadata }).from(organization).where(eq(organization.id, tenantId)).for("update");
    if (!row) return;
    const { sapOptional: _, ...rest } = parse(row.metadata);
    await tx.update(organization).set({ metadata: JSON.stringify(on ? { ...rest, sapOptional: true } : rest) }).where(eq(organization.id, tenantId));
  });
}
