import { ORPCError } from "@orpc/server";
import { and, eq, inArray } from "drizzle-orm";
import {
  canRead, canWrite, DEFAULT_PRESETS, db, member, OWNER_ACCESS, resolveAccess, sapAccessRole, sapAccessUser, sapRoleOf,
  type SapAccess, type SapLevel, type SapPreset, type SapRole,
} from "@confire/db";
import { t } from "./i18n/index.ts";

// The only reader and writer of sap_access_role / sap_access_user (spec
// docs/superpowers/specs/2026-11-26-sap-permissions-design.md): a role's preset per workspace and a
// member's own exceptions. No row = the default preset, so nothing is seeded.

/** Both roles' presets: the stored row, else the default. */
export async function presetsOf(tenantId: string): Promise<Record<SapRole, SapPreset>> {
  const rows = await db.select().from(sapAccessRole).where(eq(sapAccessRole.tenantId, tenantId));
  const out = { ...DEFAULT_PRESETS };
  for (const r of rows) out[r.role] = { fallback: r.fallback, levels: r.levels };
  return out;
}

/** One member's access, in one query: their role's preset row and their own exceptions row. */
export async function accessOf(tenantId: string, memberId: string, role: string): Promise<SapAccess> {
  if (role === "owner") return OWNER_ACCESS;
  const sapRole = sapRoleOf(role);
  const [row] = await db
    .select({ fallback: sapAccessRole.fallback, levels: sapAccessRole.levels, own: sapAccessUser.levels })
    .from(member)
    .leftJoin(sapAccessRole, and(eq(sapAccessRole.tenantId, member.organizationId), eq(sapAccessRole.role, sapRole)))
    .leftJoin(sapAccessUser, eq(sapAccessUser.memberId, member.id))
    .where(and(eq(member.id, memberId), eq(member.organizationId, tenantId)));
  const preset = row?.fallback ? { fallback: row.fallback, levels: row.levels ?? {} } : DEFAULT_PRESETS[sapRole];
  return resolveAccess(role, preset, row?.own ?? {});
}

/** Every member's own exceptions in the workspace, by member id. */
export async function exceptionsOf(tenantId: string): Promise<Map<string, Record<string, SapLevel>>> {
  const rows = await db.select().from(sapAccessUser).where(eq(sapAccessUser.tenantId, tenantId));
  return new Map(rows.map((r) => [r.memberId, r.levels]));
}

export async function storePreset(tenantId: string, role: SapRole, p: SapPreset): Promise<void> {
  const set = { fallback: p.fallback, levels: p.levels, updatedAt: new Date() };
  await db.insert(sapAccessRole).values({ tenantId, role, ...set })
    .onConflictDoUpdate({ target: [sapAccessRole.tenantId, sapAccessRole.role], set });
}

/** `{}` deletes the row: no exceptions is no row. */
export async function storeExceptions(tenantId: string, memberId: string, levels: Record<string, SapLevel>): Promise<void> {
  if (Object.keys(levels).length === 0) return clearExceptions(tenantId, [memberId]);
  const set = { levels, updatedAt: new Date() };
  await db.insert(sapAccessUser).values({ memberId, tenantId, ...set })
    .onConflictDoUpdate({ target: sapAccessUser.memberId, set });
}

export async function clearExceptions(tenantId: string, memberIds: string[]): Promise<void> {
  if (memberIds.length === 0) return;
  await db.delete(sapAccessUser).where(and(eq(sapAccessUser.tenantId, tenantId), inArray(sapAccessUser.memberId, memberIds)));
}

/** Refuses every entity set the user may not read/write, all named in one message. */
export async function assertSap(c: { sapAccess: () => Promise<SapAccess> }, level: "read" | "write", ...entities: string[]): Promise<void> {
  const access = await c.sapAccess();
  const ok = level === "read" ? canRead : canWrite;
  const hit = entities.filter((e) => !ok(access, e));
  if (hit.length) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", hit.join(", ")) });
}
