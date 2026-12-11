// The license rule: what a workspace may use. Pure and shared (the server enforces, the app hides), plus the
// one read — docs/superpowers/specs/2026-12-03-licensing-design.md. A missing row fails closed.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "./client.ts";
import { license, licenseGrant } from "./schema/license.ts";

export type Addon = "configurator" | "portal" | "crm";
/** The add-ons' product names, in every language (Confire's mail, the CRM). */
export const ADDON_NAME: Record<Addon, string> = { configurator: "Configurator", portal: "Portal", crm: "CRM" };
export const ADDONS = Object.keys(ADDON_NAME) as Addon[];
export type Band = "s" | "m" | "l";
export type LicenseNeed = Addon | "active";

// Placeholders the founder can change here (spec §4): staff users per band, and the AI hard stop in USD.
export const BANDS: Record<Band, { maxStaff: number; ceilingUsd: number }> = {
  s: { maxStaff: 5, ceilingUsd: 25 },
  m: { maxStaff: 15, ceilingUsd: 75 },
  l: { maxStaff: Infinity, ceilingUsd: 200 },
};

export type LicenseRow = typeof license.$inferSelect;
export type Effective = { active: boolean; demo: boolean; band: Band } & Record<Addon, boolean>;

const asBand = (b: string | undefined): Band => (b === "m" || b === "l" ? b : "s");

/** An add-on is on when licensed (inside an active license) or in the demo (every add-on it does not leave
 *  out). Demo makes the workspace active. */
export function effectiveLicense(row: LicenseRow | null | undefined): Effective {
  if (!row) return { active: false, demo: false, configurator: false, portal: false, crm: false, band: "s" };
  const demo = !!row.demoSince, licensed = !!row.activeSince;
  const on = (a: Addon, since: Date | null) => (licensed && !!since) || (demo && !row.demoWithout.includes(a));
  return {
    active: licensed || demo, demo, band: asBand(row.band),
    configurator: on("configurator", row.configuratorSince), portal: on("portal", row.portalSince), crm: on("crm", row.crmSince),
  };
}

export function allows(e: Effective, need: LicenseNeed): boolean {
  return need === "active" ? e.active : e[need];
}

export function bandFor(staff: number): Band {
  return staff <= BANDS.s.maxStaff ? "s" : staff <= BANDS.m.maxStaff ? "m" : "l";
}

export const overBand = (band: Band, staff: number): boolean => staff > BANDS[band].maxStaff;

/** The workspace's own override, else its band's (a missing row is band S). */
export function ceilingUsd(row: Pick<LicenseRow, "band" | "aiCeilingUsd"> | null | undefined): number {
  return row?.aiCeilingUsd != null ? Number(row.aiCeilingUsd) : BANDS[asBand(row?.band)].ceilingUsd;
}

/** Passing it is a signal for the operator, nothing more. */
export const allowanceUsd = (ceiling: number): number => ceiling / 3;

export async function licenseOf(tenantId: string): Promise<{ row: LicenseRow | null; effective: Effective }> {
  const [row = null] = await db.select().from(license).where(eq(license.tenantId, tenantId));
  return { row, effective: effectiveLicense(row) };
}

/** Confire's own workspace (an operator's switch), while it has the CRM: where leads are recorded. */
export async function salesTenant(): Promise<string | null> {
  const [row] = await db.select().from(license).where(eq(license.sales, true));
  return row && effectiveLicense(row).crm ? row.tenantId : null;
}


// A workspace's birth (§5.5): platform/auth.ts' org hooks call these two, so it imports no feature for
// them. Grant emails are stored lower-cased (license/license.ts, the test harness).
const openGrant = (email: string) => and(eq(licenseGrant.email, email.toLowerCase()), isNull(licenseGrant.usedAt));

export async function hasOpenGrant(email: string): Promise<boolean> {
  const [g] = await db.select({ id: licenseGrant.id }).from(licenseGrant).where(openGrant(email)).limit(1);
  return !!g;
}

/** The grant is used by this workspace, which is born with what it says: demo, or an active license
 *  with its add-ons. No open grant (a revoke racing the creation) leaves no row: not active. */
export async function applyGrant(tenantId: string, email: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [g] = await tx.update(licenseGrant).set({ usedAt: sql`now()`, tenantId }).where(openGrant(email)).returning();
    if (!g) return;
    const now = new Date();
    const on = (yes: boolean) => (yes && !g.demo ? now : null);
    await tx.insert(license).values({
      tenantId, band: g.band, demoSince: g.demo ? now : null, demoWithout: g.demo ? g.demoWithout : [], activeSince: on(true),
      configuratorSince: on(g.configurator), portalSince: on(g.portal), crmSince: on(g.crm), updatedBy: g.createdBy,
    });
  });
}
