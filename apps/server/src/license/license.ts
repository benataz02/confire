import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, license, licenseGrant, member, organization } from "@confire/db";
import { allows, effectiveLicense, type Addon, type Band, type LicenseRow } from "@confire/db/license";
import * as Sentry from "@sentry/bun";
import { recordDemoRequest } from "../crm/crm.ts";
import { deliver, staffOf } from "../notifications/notifications.ts";
import { background } from "../notifications/notify.ts";
import { adminEmails } from "../platform/auth.ts";
import { sendMail } from "../platform/mail/mailer.ts";
import { adminUrl, appTenantUrl, authUrl } from "../platform/tenant.ts";
import { t } from "../platform/i18n/index.ts";
import { grantMail, licenseOnMail, upsellRequestMail } from "./license-mail.tsx";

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
    // Effective, not stamped: an add-on switched on under a demo (or while inactive) was already on.
    const [was, now2] = [effectiveLicense(old), effectiveLicense(row)];
    const turnedOn = (["active", "configurator", "portal"] as const).filter((k) => patch[k] && !was[k] && now2[k] && !now2.demo);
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

type Requester = { userId: string; name: string; email: string };
const ADDON_NAME_OF: Record<Addon, string> = { configurator: "Configurator", portal: "Portal" };

/** An admin asks for a demo of a missing add-on. The first request stamps `<addon>_demo_at` (one
 *  conditional UPDATE: concurrent callers queue on the row lock and exactly one wins); only that one
 *  mails the operators and writes the CRM. Later calls answer the same date and send nothing. */
export async function requestDemo(tenantId: string, addon: Addon, by: Requester): Promise<{ demoAt: Date; first: boolean }> {
  const [cur] = await db.select().from(license).where(eq(license.tenantId, tenantId));
  if (allows(effectiveLicense(cur), addon)) throw new ORPCError("CONFLICT");
  const col = addon === "configurator" ? license.configuratorDemoAt : license.portalDemoAt;
  const [won] = await db.update(license).set({ [addon === "configurator" ? "configuratorDemoAt" : "portalDemoAt"]: sql`now()` })
    .where(and(eq(license.tenantId, tenantId), isNull(col))).returning();
  if (!won) {
    const [row] = await db.select().from(license).where(eq(license.tenantId, tenantId));
    const demoAt = addon === "configurator" ? row?.configuratorDemoAt : row?.portalDemoAt;
    if (!demoAt) throw new ORPCError("NOT_FOUND");
    return { demoAt, first: false };
  }
  const demoAt = (addon === "configurator" ? won.configuratorDemoAt : won.portalDemoAt)!;
  background(async () => {
    const [org] = await db.select({ slug: organization.slug, name: organization.name }).from(organization).where(eq(organization.id, tenantId));
    if (!org) return;
    const e = effectiveLicense(won);
    const licenses = (["active", "demo", "configurator", "portal"] as const).filter((k) => e[k]).join(", ") || "none";
    const staff = (await staffOf(tenantId)).length;
    await Promise.all(adminEmails().map(async (to) => {
      const r = await sendMail(upsellRequestMail({
        to, addon, workspace: org.name, slug: org.slug, band: won.band, staff, licenses, requester: by, url: `${adminUrl}/workspaces/${tenantId}`,
      }));
      if (r.error) console.error(`[mail] upsell ${tenantId} ${addon} -> ${to} failed: ${r.error}`);
    }));
    await recordUpsell(org.name, addon, by, demoAt);
  });
  return { demoAt, first: true };
}

/** The request in the sales workspace's CRM, when one is named and exists; like the site form's
 *  recordLead it never throws and never decides the answer. ponytail: no domain, so a new company per
 *  workspace (a person already known by this address keeps theirs); matching by domain needs isFreeMail from portal/. */
async function recordUpsell(workspace: string, addon: Addon, by: Requester, now: Date): Promise<void> {
  const slug = process.env.SALES_WORKSPACE || "";
  if (!slug) return;
  try {
    const [sales] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug)).limit(1);
    if (!sales) return;
    await recordDemoRequest(sales.id, {
      name: by.name, email: by.email, company: workspace, domain: null,
      note: `${ADDON_NAME_OF[addon]} demo requested in the app by ${by.name} (${workspace}).`,
    }, now, { addon });
  } catch (e) {
    console.error("[license] demo request not recorded in the CRM", e);
    Sentry.captureException(e);
  }
}
