import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { db, EXTERNAL_ROLES, invitation, member, organization, user } from "@confire/db";
import { CONFIRE, staffLang } from "../platform/mail/layout.tsx";
import { StaffInvitation, staffInvitationSubject } from "../platform/auth-mail.tsx";
import { sendMailInBackground } from "../platform/mail/mailer.ts";
import { openInvitation, type Tx } from "../portal/members.ts";
import { appTenantUrl } from "../platform/tenant.ts";
import { t } from "../platform/i18n/index.ts";

// Staff invitations: a workspace's owner invites someone onto its staff, as admin or member (Settings →
// Users). The only writer of staff invitations and of the staff member row an accept inserts. An
// invitation is Better Auth's own `invitation` row with a staff role — portal/members.ts'
// portalInvitationOf only ever reads `portal_*` ones — and Better Auth's accept stays off (auth.ts).
// The rules: staff of one workspace at most (organizationLimit), staff and customer of one tenant
// exclusive, one open invitation per address and workspace. Each is checked on send for a known
// account and again on accept, under the user row's lock (the schema has no unique (org, user) index).

const STAFF_ROLES = ["admin", "member"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const INVITATION_DAYS = 14;

const staffInvitationOf = (tenantId: string) =>
  and(eq(invitation.organizationId, tenantId), inArray(invitation.role, [...STAFF_ROLES]));

/** Why this user cannot join `tenantId`'s staff, or null: any membership here (staff or customer), or
 *  staff of another workspace. */
async function joinProblem(q: Tx | typeof db, tenantId: string, userId: string, email: string) {
  const rows = await q.select({ organizationId: member.organizationId, role: member.role }).from(member)
    .where(and(eq(member.userId, userId), or(eq(member.organizationId, tenantId), notInArray(member.role, EXTERNAL_ROLES))));
  const here = rows.find((r) => r.organizationId === tenantId);
  if (here) return (EXTERNAL_ROLES as readonly string[]).includes(here.role)
    ? new ORPCError("FORBIDDEN", { message: t("STAFF_INVITE_IS_CUSTOMER", email) })
    : new ORPCError("CONFLICT", { message: t("STAFF_INVITE_ALREADY_STAFF", email) });
  if (rows.length) return new ORPCError("CONFLICT", { message: t("STAFF_INVITE_OTHER_WORKSPACE", email) });
  return null;
}

/** guard → lock the organization → refuse a second open invitation for the address → insert → mail,
 *  off the request path. Re-sending is cancel + a new invitation. */
export async function sendStaffInvitation(i: {
  tenantId: string; email: string; role: StaffRole; inviter: { id: string; name: string };
}): Promise<{ id: string }> {
  const email = i.email.trim().toLowerCase();
  const [u] = await db.select({ id: user.id, preferences: user.preferences }).from(user).where(sql`lower(${user.email}) = ${email}`).limit(1);
  const problem = u && await joinProblem(db, i.tenantId, u.id, email);
  if (problem) throw problem;

  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
  const { id, org } = await db.transaction(async (tx) => {
    const [org] = await tx.select({ name: organization.name, slug: organization.slug }).from(organization)
      .where(eq(organization.id, i.tenantId)).for("update");
    const [taken] = await tx.select({ id: invitation.id }).from(invitation)
      .where(and(staffInvitationOf(i.tenantId), eq(invitation.email, email), openInvitation())).limit(1);
    if (taken) throw new ORPCError("CONFLICT", { message: t("STAFF_INVITE_OPEN", email) });
    const id = crypto.randomUUID();
    await tx.insert(invitation).values({
      id, organizationId: i.tenantId, email, role: i.role, status: "pending", expiresAt, inviterId: i.inviter.id,
    });
    return { id, org: org! };
  });

  const url = appTenantUrl(org.slug, `/accept/${id}`);
  // The invitee's own language when they already have an account, else English.
  const props = { brand: CONFIRE, lang: staffLang(u?.preferences), inviterName: i.inviter.name, workspace: org.name, role: i.role, url, expiresAt };
  sendMailInBackground({
    to: email, subject: staffInvitationSubject(props), fromName: CONFIRE.name, idempotencyKey: `staff-invite/${id}`,
    body: <StaffInvitation {...props} />,
  });
  return { id };
}

/** The workspace's pending staff invitations, an expired one flagged (it blocks nothing). */
export const staffInvitations = (tenantId: string) =>
  db.select({
    id: invitation.id, email: invitation.email, role: sql<StaffRole>`${invitation.role}`,
    expiresAt: invitation.expiresAt, expired: sql<boolean>`${invitation.expiresAt} < now()`,
  })
    .from(invitation)
    .where(and(staffInvitationOf(tenantId), eq(invitation.status, "pending")))
    .orderBy(asc(invitation.createdAt));

/** pending → canceled; false when there was no such pending invitation here. */
export async function cancelStaffInvitation(tenantId: string, id: string): Promise<boolean> {
  const rows = await db.update(invitation).set({ status: "canceled" })
    .where(and(staffInvitationOf(tenantId), eq(invitation.id, id), eq(invitation.status, "pending")))
    .returning({ id: invitation.id });
  return rows.length > 0;
}

/** Signed out on the link: sign-up when the address has no account yet, else sign-in. No session on
 *  purpose — the link (a random UUID mailed to that address) is the credential, and this says no more
 *  than the mail did. null = no open staff invitation with that id. */
export async function staffInvitee(id: string) {
  const [row] = await db.select({ email: invitation.email, userId: user.id }).from(invitation)
    .leftJoin(user, eq(user.email, invitation.email))
    .where(and(eq(invitation.id, id), inArray(invitation.role, [...STAFF_ROLES]), openInvitation()))
    .limit(1);
  return row ? { email: row.email, hasAccount: row.userId !== null } : null;
}

/** What Better Auth's acceptInvitation checks — pending, not expired, the same address ignoring case,
 *  verified — on a staff invitation: holding the link is not enough, it has to be the invitee. */
export async function staffInvitation(id: string, u: { email: string; emailVerified: boolean }) {
  const [inv] = await db.select({
    id: invitation.id, email: invitation.email, role: sql<StaffRole>`${invitation.role}`, status: invitation.status,
    expiresAt: invitation.expiresAt, tenantId: invitation.organizationId,
    workspace: organization.name, slug: organization.slug, inviterName: user.name,
  })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .leftJoin(user, eq(user.id, invitation.inviterId))
    .where(and(eq(invitation.id, id), inArray(invitation.role, [...STAFF_ROLES])))
    .limit(1);
  if (!inv) throw new ORPCError("NOT_FOUND", { message: t("STAFF_INVITATION_UNKNOWN") });
  if (inv.email.toLowerCase() !== u.email.toLowerCase()) {
    throw new ORPCError("FORBIDDEN", { message: t("INVITATION_OTHER_EMAIL", `${inv.email[0]}…${inv.email.slice(inv.email.lastIndexOf("@"))}`) });
  }
  if (inv.status === "accepted") throw new ORPCError("CONFLICT", { message: t("INVITATION_ACCEPTED") });
  if (inv.status === "canceled") throw new ORPCError("CONFLICT", { message: t("INVITATION_CANCELLED") });
  if (inv.expiresAt < new Date()) throw new ORPCError("CONFLICT", { message: t("INVITATION_EXPIRED") });
  if (!u.emailVerified) throw new ORPCError("FORBIDDEN", { message: t("INVITATION_VERIFY_EMAIL") });
  return inv;
}

/** One transaction under the user row's lock: the membership rules again, the guarded pending →
 *  accepted (a double click loses here), the staff member row. Answers the workspace's slug. */
export async function acceptStaffInvitation(id: string, u: { id: string; email: string; emailVerified: boolean }) {
  const inv = await staffInvitation(id, u);
  await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, u.id)).for("update");
    const problem = await joinProblem(tx, inv.tenantId, u.id, u.email);
    if (problem) throw problem;
    const done = await tx.update(invitation).set({ status: "accepted" })
      .where(and(eq(invitation.id, inv.id), eq(invitation.status, "pending"), sql`${invitation.expiresAt} > now()`))
      .returning({ id: invitation.id });
    if (!done.length) throw new ORPCError("CONFLICT", { message: t("INVITATION_JUST_USED") });
    await tx.insert(member).values({
      id: crypto.randomUUID(), organizationId: inv.tenantId, userId: u.id, role: inv.role, createdAt: new Date(),
    });
  });
  return { slug: inv.slug };
}
