import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, license, licenseGrant, member, organization } from "@confire/db";
import type { Addon, Band, LicenseRow } from "@confire/db/license";
import { deliver, staffOf } from "../notifications/notifications.ts";
import { background } from "../notifications/notify.ts";
import { sendMail } from "../platform/mail/mailer.ts";
import { appTenantUrl, authUrl } from "../platform/tenant.ts";
import { t } from "../platform/i18n/index.ts";
import { grantMail, licenseOnMail } from "./license-mail.tsx";

// The one writer of `license` and `license_grant` (licensing spec 2026-12-03 §5.1, §5.5), but for a
// workspace's birth row and its grant's use (`applyGrant`, @confire/db/license). Operators only call it.

export type LicensePatch = {
  band?: Band; active?: boolean; demo?: boolean; configurator?: boolean; portal?: boolean;
  aiCeilingUsd?: number | null; clearDemoRequest?: Addon;
};

/** Upsert. A switch on keeps its date if already on, else now; off is null, and nothing else is
 *  touched. An add-on switched on clears its open demo request. Admins and owners hear of the
 *  workspace or an add-on going off → on; demo never tells anyone. */
export async function setLicense(tenantId: string, patch: LicensePatch, by: string): Promise<LicenseRow> {
  const now = new Date();
  const { row, turnedOn } = await db.transaction(async (tx) => {
    const [old] = await tx.select().from(license).where(eq(license.tenantId, tenantId)).for("update");
    const since = (on: boolean | undefined, was: Date | null | undefined) => (on === undefined ? was ?? null : on ? was ?? now : null);
    const demoAt = (a: Addon, was: Date | null | undefined) => (patch[a] || patch.clearDemoRequest === a ? null : was ?? null);
    const next = {
      band: patch.band ?? old?.band ?? "s",
      aiCeilingUsd: patch.aiCeilingUsd === undefined ? old?.aiCeilingUsd ?? null : patch.aiCeilingUsd === null ? null : String(patch.aiCeilingUsd),
      activeSince: since(patch.active, old?.activeSince),
      demoSince: since(patch.demo, old?.demoSince),
      configuratorSince: since(patch.configurator, old?.configuratorSince),
      portalSince: since(patch.portal, old?.portalSince),
      configuratorDemoAt: demoAt("configurator", old?.configuratorDemoAt),
      portalDemoAt: demoAt("portal", old?.portalDemoAt),
      updatedAt: now, updatedBy: by,
    };
    const [row] = await tx.insert(license).values({ tenantId, ...next })
      .onConflictDoUpdate({ target: license.tenantId, set: next }).returning();
    const turnedOn = (["active", "configurator", "portal"] as const).filter((k) => patch[k] && !old?.[`${k}Since`]);
    return { row: row!, turnedOn };
  });
  for (const l of turnedOn) notifyLicenseOn(tenantId, l, now);
  return row;
}

function notifyLicenseOn(tenantId: string, l: "active" | Addon, at: Date): void {
  background(async () => {
    const to = await staffOf(tenantId, inArray(member.role, ["owner", "admin"]));
    const [org] = await db.select({ slug: organization.slug, name: organization.name }).from(organization).where(eq(organization.id, tenantId));
    if (!org) return;
    const r = await deliver({
      tenantId, type: "license.on", to, path: "/", params: { license: l }, mailKey: `license-on/${tenantId}/${l}/${at.getTime()}`,
      mail: (p) => licenseOnMail({ to: p.email, license: l, workspace: org.name, url: appTenantUrl(org.slug) }),
    });
    if (r.error) console.error(`[mail] license.on ${tenantId} ${l} failed: ${r.error}`);
  });
}

/** One open grant per address (the partial unique index): a second is CONFLICT. The grantee is
 *  mailed the sign-in link, their address filled in. */
export async function createGrant(
  input: { email: string; band: Band; demo: boolean; configurator: boolean; portal: boolean }, by: string,
): Promise<{ id: string }> {
  const email = input.email.trim().toLowerCase();
  const [g] = await db.insert(licenseGrant).values({ ...input, email, createdBy: by })
    .onConflictDoNothing().returning({ id: licenseGrant.id });
  if (!g) throw new ORPCError("CONFLICT", { message: t("GRANT_OPEN", email) });
  const url = `${authUrl}/login?${new URLSearchParams({ email })}`;
  background(async () => {
    const r = await sendMail({ ...grantMail({ to: email, url }), idempotencyKey: `grant/${g.id}` });
    if (r.error) console.error(`[mail] grant ${email} failed: ${r.error}`);
  });
  return g;
}

/** An open grant only: a used one is the workspace's history. */
export async function revokeGrant(id: string): Promise<void> {
  await db.delete(licenseGrant).where(and(eq(licenseGrant.id, id), isNull(licenseGrant.usedAt)));
}

export const openGrants = () => db.select().from(licenseGrant).where(isNull(licenseGrant.usedAt)).orderBy(desc(licenseGrant.createdAt));
