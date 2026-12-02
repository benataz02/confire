import { ORPCError } from "@orpc/server";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { z } from "zod";
import {
  db, EXTERNAL_ROLES, member, presetProblems, SAP_LEVELS, user,
  type SapLevel, type SapPreset,
} from "@confire/db";
import { ENTITY_GROUPS, entityGroup, type EntityGroup } from "@confire/b1";
import { adminProcedure } from "../orpc/base.ts";
import { t } from "../platform/i18n/index.ts";
import { clearExceptions, exceptionsOf, presetsOf, storeExceptions, storePreset } from "./sap-access.ts";
import { beasSchemas, entityList } from "../entities/entity-meta.ts";
import { cancelStaffInvitation, sendStaffInvitation, staffInvitations } from "./staff-invitations.tsx";
import { tenantBeas, tenantConnector } from "../sap/b1.ts";

// Settings → Users (spec docs/superpowers/specs/2026-11-26-sap-permissions-design.md): role presets,
// a member's exceptions and a member's role. Who may edit what is the security rule here: an admin
// never raises an admin's access (their own included) — the Admin preset, an admin's exceptions and
// every role change are the owner's, and the owner's own access is fixed.

const LevelZ = z.enum(SAP_LEVELS as [SapLevel, ...SapLevel[]]);
const LevelsZ = z.record(z.string(), LevelZ);
const RoleZ = z.enum(["admin", "member"]);

type Entry = { name: string; label: string; group: EntityGroup };

const forbid = (key: "ACCESS_OWNER_ONLY" | "ACCESS_NOT_STAFF" | "ACCESS_OWNER_FIXED") =>
  new ORPCError("FORBIDDEN", { message: t(key) });

/** Every problem of a preset at once, as one refusal. Names are never checked against SAP's list: a
 *  UDT or an entity set SAP no longer has stays editable. */
function assertValid(p: { fallback?: SapLevel; levels: Record<string, SapLevel> }) {
  const problems = presetProblems(p);
  if (problems.length) throw new ORPCError("BAD_REQUEST", { message: problems.join("; ") });
}

/** SAP's entity sets for the editor, or null when its list was never cached: the read is the cached one
 *  and a failure costs the list, never the page. */
async function entitiesOf(tenantId: string): Promise<Entry[] | null> {
  const conn = await tenantConnector(tenantId).catch(() => null);
  if (!conn) return null;
  const list = await entityList(tenantId, conn.b1).catch(() => null);
  if (!list) return null;
  const out: Entry[] = list.map((e) => ({ name: e.name, label: e.label, group: entityGroup(e) }));
  if (await tenantBeas(tenantId).catch(() => false)) {
    const beas = await beasSchemas(tenantId, conn.beas).catch(() => []);
    for (const e of beas) out.push({ name: e.name, label: e.label, group: "beas" });
  }
  const rank = (g: EntityGroup) => ENTITY_GROUPS.indexOf(g);
  return out.sort((a, b) => rank(a.group) - rank(b.group) || a.label.localeCompare(b.label));
}

async function view(tenantId: string, me: { memberId: string; role: string }) {
  const [presets, exceptions, rows, entities, invitations] = await Promise.all([
    presetsOf(tenantId),
    exceptionsOf(tenantId),
    db.select({ memberId: member.id, userId: user.id, name: user.name, email: user.email, role: member.role })
      .from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, tenantId), notInArray(member.role, EXTERNAL_ROLES)))
      .orderBy(user.name),
    entitiesOf(tenantId),
    staffInvitations(tenantId),
  ]);
  return {
    presets,
    users: rows.map((r) => ({ ...r, role: r.role as "owner" | "admin" | "member", levels: exceptions.get(r.memberId) ?? {} })),
    entities,
    invitations,
    me,
  };
}

/** The targets must all be staff of this workspace and none the owner; an admin among them is the owner's to edit.
 *  Nobody is their own target, whatever their role reads now: an admin demoted while their self-edit is in
 *  flight would otherwise pass the role check below (the owner's own row is fixed, so no one edits themselves). */
async function assertTargets(tenantId: string, caller: { role: string; memberId: string }, ids: string[], opts: { adminsOwnerOnly: boolean }) {
  if (ids.includes(caller.memberId)) throw forbid("ACCESS_OWNER_ONLY");
  const rows = await db.select({ id: member.id, role: member.role }).from(member)
    .where(and(eq(member.organizationId, tenantId), inArray(member.id, ids), notInArray(member.role, EXTERNAL_ROLES)));
  if (rows.length !== new Set(ids).size) throw forbid("ACCESS_NOT_STAFF");
  if (rows.some((r) => r.role === "owner")) throw forbid("ACCESS_OWNER_FIXED");
  if (opts.adminsOwnerOnly && caller.role !== "owner" && rows.some((r) => r.role === "admin")) throw forbid("ACCESS_OWNER_ONLY");
}

const ownerOnly = (c: { role: string }) => { if (c.role !== "owner") throw forbid("ACCESS_OWNER_ONLY"); };
const asMe = (c: { memberId: string; role: string }) => ({ memberId: c.memberId, role: c.role });

export const accessRouter = {
  get: adminProcedure.handler(({ context }) => view(context.tenantId, asMe(context))),

  saveRole: adminProcedure
    .input(z.object({ role: RoleZ, fallback: LevelZ, levels: LevelsZ }))
    .handler(async ({ input, context }) => {
      if (input.role === "admin") ownerOnly(context);
      const preset: SapPreset = { fallback: input.fallback, levels: input.levels };
      assertValid(preset);
      await storePreset(context.tenantId, input.role, preset);
      return view(context.tenantId, asMe(context));
    }),

  saveUser: adminProcedure
    .input(z.object({ memberId: z.string(), levels: LevelsZ }))
    .handler(async ({ input, context }) => {
      await assertTargets(context.tenantId, context, [input.memberId], { adminsOwnerOnly: true });
      assertValid({ levels: input.levels });
      await storeExceptions(context.tenantId, input.memberId, input.levels);
      return view(context.tenantId, asMe(context));
    }),

  // The member's exceptions stay: they are theirs, whatever the role (a demoted admin keeps them).
  setRole: adminProcedure
    .input(z.object({ memberId: z.string(), role: RoleZ }))
    .handler(async ({ input, context }) => {
      ownerOnly(context);
      await assertTargets(context.tenantId, context, [input.memberId], { adminsOwnerOnly: false });
      await db.update(member).set({ role: input.role })
        .where(and(eq(member.id, input.memberId), eq(member.organizationId, context.tenantId)));
      return view(context.tenantId, asMe(context));
    }),

  // Inviting onto the staff is the owner's, like a role change (staff-invitations.tsx holds the rules).
  invite: adminProcedure
    .input(z.object({ email: z.email(), role: RoleZ }))
    .handler(async ({ input, context }) => {
      ownerOnly(context);
      const [inviter] = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, context.userId));
      await sendStaffInvitation({ tenantId: context.tenantId, email: input.email, role: input.role, inviter: inviter! });
      return view(context.tenantId, asMe(context));
    }),

  cancelInvite: adminProcedure
    .input(z.object({ id: z.uuid() }))
    .handler(async ({ input, context }) => {
      ownerOnly(context);
      if (!(await cancelStaffInvitation(context.tenantId, input.id))) {
        throw new ORPCError("NOT_FOUND", { message: t("STAFF_INVITATION_CANCEL_UNKNOWN") });
      }
      return view(context.tenantId, asMe(context));
    }),

  resetUsers: adminProcedure
    .input(z.object({ memberIds: z.array(z.string()).min(1).max(500) }))
    .handler(async ({ input, context }) => {
      await assertTargets(context.tenantId, context, input.memberIds, { adminsOwnerOnly: true });
      await clearExceptions(context.tenantId, input.memberIds);
      return view(context.tenantId, asMe(context));
    }),
};
