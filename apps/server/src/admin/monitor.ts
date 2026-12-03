import { and, count, countDistinct, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { aiUsage, db, EXTERNAL_ROLES, license, member, organization, session, user } from "@confire/db";
import { allowanceUsd, ceilingUsd, effectiveLicense, licenseOf, overBand, type Band, type Effective, type LicenseRow } from "@confire/db/license";
import { monthUsage } from "../assistant/usage.ts";
import { tbaiEnv, unpaidByTenant } from "../billing/invoices.ts";

// The admin panel's view of the platform (spec 2026-11-16-admin-panel-design.md §5.3): every workspace
// at a glance, and one workspace's people and live sessions. Read-only but for revoking a session.
// Timestamps are the JS clock's, compared through the columns so their encoder applies.

/** Seen within this long = online now (markSeen stamps at most once a minute; the bell polls every 30 s). */
const ONLINE_MS = 2 * 60_000;

const EXTERNAL = new Set<string>(EXTERNAL_ROLES);

export type WorkspaceRow = {
  id: string; name: string; slug: string; createdAt: Date;
  staff: number; clients: number; online: number; aiCost: number;
  /** EUR cents of open invoices in this TICKETBAI_ENV, and how many are past due — never converted to USD. */
  unpaid: { cents: number; overdue: number };
  /** The license (spec 2026-12-03-licensing-design.md): the AI hard stop, the allowance an operator watches, the band and whether staff exceed it. */
  ceiling: number; allowance: number; band: Band; overBand: boolean;
  demo: boolean; active: boolean; configurator: boolean; portal: boolean; crm: boolean;
  /** Confire's own workspace, where leads land. */
  sales: boolean;
};

/** Every workspace with its staff and clients (EXTERNAL_ROLES), its members online now, and this
 *  month's AI spend (USD, as usage.ts counts the month) against its own ceiling.
 *  ponytail: every organization in one answer; page it when the list outgrows one screen. */
export async function listWorkspaces(): Promise<{ rows: WorkspaceRow[] }> {
  const since = new Date(Date.now() - ONLINE_MS);
  const [orgs, roles, online, ai, unpaid, licenses] = await Promise.all([
    db.select({ id: organization.id, name: organization.name, slug: organization.slug, createdAt: organization.createdAt })
      .from(organization).orderBy(organization.name),
    db.select({ org: member.organizationId, role: member.role, n: count() }).from(member).groupBy(member.organizationId, member.role),
    db.select({ org: member.organizationId, n: countDistinct(session.userId) }).from(session)
      .innerJoin(member, eq(member.userId, session.userId))
      .where(and(gt(session.lastSeenAt, since), gt(session.expiresAt, new Date())))
      .groupBy(member.organizationId),
    db.select({ tenantId: aiUsage.tenantId, cost: sql<string>`sum(${aiUsage.cost})` }).from(aiUsage)
      .where(gte(aiUsage.at, sql`date_trunc('month', now())`)).groupBy(aiUsage.tenantId),
    unpaidByTenant(tbaiEnv()),
    db.select().from(license),
  ]);
  const staff = new Map<string, number>(), clients = new Map<string, number>();
  for (const r of roles) {
    const into = EXTERNAL.has(r.role) ? clients : staff;
    into.set(r.org, (into.get(r.org) ?? 0) + r.n);
  }
  const onlineBy = new Map(online.map((r) => [r.org, r.n]));
  const aiBy = new Map(ai.map((r) => [r.tenantId, Number(r.cost)]));
  const licenseBy = new Map(licenses.map((l) => [l.tenantId, l]));
  return {
    rows: orgs.map((o) => {
      const row = licenseBy.get(o.id), e = effectiveLicense(row), n = staff.get(o.id) ?? 0, ceiling = ceilingUsd(row);
      return {
        ...o, staff: n, clients: clients.get(o.id) ?? 0, online: onlineBy.get(o.id) ?? 0, aiCost: aiBy.get(o.id) ?? 0,
        unpaid: unpaid.get(o.id) ?? { cents: 0, overdue: 0 },
        ceiling, allowance: allowanceUsd(ceiling), band: e.band, overBand: overBand(e.band, n),
        demo: e.demo, active: e.active, configurator: e.configurator, portal: e.portal, crm: e.crm, sales: !!row?.sales,
      };
    }),
  };
}

export type WorkspaceDetail = {
  workspace: { id: string; name: string; slug: string; createdAt: Date };
  members: { userId: string; name: string; email: string; role: string; external: boolean; banned: boolean }[];
  sessions: {
    id: string; userId: string; userAgent: string | null; ipAddress: string | null; createdAt: Date;
    lastSeenAt: Date | null; online: boolean; impersonated: boolean; activeHere: boolean;
  }[];
  /** The License section (licensing spec §5.6): the stored row, what it opens, staff against the band,
   *  this month's AI spend against allowance and ceiling (USD), and who changed it last. */
  license: {
    row: LicenseRow | null; effective: Effective; staff: number; overBand: boolean;
    ai: { cost: number; allowance: number; ceiling: number }; updatedBy: { name: string } | null;
  };
};

/** One workspace: its members and their unexpired sessions, latest seen first. A user's sessions show
 *  under every workspace they belong to; `activeHere` says this is where they last worked. Never a
 *  session token: revoking goes by id (revokeSession). */
export async function workspaceDetail(id: string): Promise<WorkspaceDetail | null> {
  const [workspace] = await db.select({ id: organization.id, name: organization.name, slug: organization.slug, createdAt: organization.createdAt })
    .from(organization).where(eq(organization.id, id)).limit(1);
  if (!workspace) return null;
  const people = await db.select({ userId: user.id, name: user.name, email: user.email, role: member.role, banned: user.banned })
    .from(member).innerJoin(user, eq(user.id, member.userId)).where(eq(member.organizationId, id)).orderBy(user.name);
  const ids = people.map((p) => p.userId);
  const rows = ids.length === 0 ? [] : await db.select({
    id: session.id, userId: session.userId, userAgent: session.userAgent, ipAddress: session.ipAddress, createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt, impersonatedBy: session.impersonatedBy, activeOrganizationId: session.activeOrganizationId,
  }).from(session).where(and(inArray(session.userId, ids), gt(session.expiresAt, new Date())))
    .orderBy(sql`${session.lastSeenAt} desc nulls last`, desc(session.createdAt));
  const [{ row, effective }, { cost }] = await Promise.all([licenseOf(id), monthUsage(id)]);
  const [by] = row?.updatedBy ? await db.select({ name: user.name }).from(user).where(eq(user.id, row.updatedBy)) : [];
  const staff = people.filter((p) => !EXTERNAL.has(p.role)).length, ceiling = ceilingUsd(row);
  const now = Date.now();
  return {
    workspace,
    license: {
      row, effective, staff, overBand: overBand(effective.band, staff),
      ai: { cost, allowance: allowanceUsd(ceiling), ceiling }, updatedBy: by ?? null,
    },
    members: people.map((p) => ({ ...p, external: EXTERNAL.has(p.role), banned: !!p.banned })),
    sessions: rows.map(({ impersonatedBy, activeOrganizationId, ...s }) => ({
      ...s,
      online: !!s.lastSeenAt && now - s.lastSeenAt.getTime() < ONLINE_MS,
      impersonated: !!impersonatedBy,
      activeHere: activeOrganizationId === id,
    })),
  };
}

/** Signs one session out: its row goes, so its cookie finds nothing (the cookie cache is off). */
export async function revokeSession(id: string): Promise<boolean> {
  return (await db.delete(session).where(eq(session.id, id)).returning({ id: session.id })).length > 0;
}
