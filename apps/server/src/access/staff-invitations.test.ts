import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, invitation, member, user } from "@confire/db";
import { router } from "../orpc/router.ts";
import { devOutbox } from "../platform/mail/mailer.ts";
import { call, insertSeat, makePortalUser, makeTenant, makeUser, tenantHeaders } from "../../test/harness.ts";

const code = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

async function workspace() {
  const { tenantId, slug } = await makeTenant();
  const owner = await makeUser("owner", tenantId);
  const admin = await makeUser("admin", tenantId);
  const as = (cookie: string) => ({ context: { headers: tenantHeaders(slug, cookie) } });
  return { tenantId, slug, owner: as(owner.cookie), admin: as(admin.cookie), as };
}

describe("staff invitations", () => {
  test("the owner invites; the invitee accepts as that role; the link works once", async () => {
    const w = await workspace();
    const invitee = await makePortalUser();
    const v = await call(router.access.invite, { email: invitee.email.toUpperCase(), role: "admin" }, w.owner);
    const inv = v.invitations.find((i) => i.email === invitee.email)!;
    expect(inv.role).toBe("admin");
    expect(devOutbox.some((m) => m.to === invitee.email && m.html.includes(`/${w.slug}/accept/${inv.id}`))).toBe(true);
    expect(await call(router.invitations.invitee, { id: inv.id }, { context: { headers: new Headers() } }))
      .toEqual({ email: invitee.email, hasAccount: true });

    const ctx = { context: { headers: new Headers({ cookie: invitee.cookie }) } };
    expect((await call(router.invitations.get, { id: inv.id }, ctx)).role).toBe("admin");
    expect(await call(router.invitations.accept, { id: inv.id }, ctx)).toEqual({ slug: w.slug });
    const [row] = await db.select({ role: member.role }).from(member)
      .where(and(eq(member.organizationId, w.tenantId), eq(member.userId, invitee.userId)));
    expect(row?.role).toBe("admin");
    expect(await code(call(router.invitations.accept, { id: inv.id }, ctx))).toBe("CONFLICT");
    expect(await call(router.invitations.invitee, { id: inv.id }, { context: { headers: new Headers() } })).toBeNull();
  });

  test("the mail is in the invitee's saved language, English for an address with no account", async () => {
    const w = await workspace();
    const invitee = await makeUser();
    await db.update(user).set({ preferences: { language: "es" } }).where(eq(user.id, invitee.userId));
    await call(router.access.invite, { email: invitee.email, role: "member" }, w.owner);
    const stranger = `new${crypto.randomUUID().slice(0, 8)}@nowhere.test`;
    await call(router.access.invite, { email: stranger, role: "member" }, w.owner);
    const sent = (to: string) => devOutbox.find((m) => m.to === to && m.html.includes("/accept/"))!;
    expect(sent(invitee.email).subject).toMatch(/^Únase a .* en Confire$/);
    expect(sent(invitee.email).text).toContain("Aceptar la invitación");
    expect(sent(stranger).subject).toMatch(/^Join .* on Confire$/);
  });

  test("owner only; one open invitation per address; cancel", async () => {
    const w = await workspace();
    expect(await code(call(router.access.invite, { email: "x@test.local", role: "member" }, w.admin))).toBe("FORBIDDEN");
    const v = await call(router.access.invite, { email: "y@test.local", role: "member" }, w.owner);
    expect(await code(call(router.access.invite, { email: "y@test.local", role: "admin" }, w.owner))).toBe("CONFLICT");
    const id = v.invitations[0]!.id;
    expect(await code(call(router.access.cancelInvite, { id }, w.admin))).toBe("FORBIDDEN");
    expect((await call(router.access.cancelInvite, { id }, w.owner)).invitations).toHaveLength(0);
    expect(await code(call(router.access.cancelInvite, { id }, w.owner))).toBe("NOT_FOUND");
  });

  test("refused: staff here, staff elsewhere, a customer here — on send and on accept", async () => {
    const w = await workspace();
    const other = await makeTenant();
    const elsewhere = await makeUser("member", other.tenantId);
    const colleague = await makeUser("member", w.tenantId);
    const customer = await makePortalUser();
    await insertSeat(w.tenantId, "C1", customer.userId, "buyer");
    expect(await code(call(router.access.invite, { email: colleague.email, role: "member" }, w.owner))).toBe("CONFLICT");
    expect(await code(call(router.access.invite, { email: elsewhere.email, role: "member" }, w.owner))).toBe("CONFLICT");
    expect(await code(call(router.access.invite, { email: customer.email, role: "member" }, w.owner))).toBe("FORBIDDEN");

    // Became staff elsewhere after the invitation went out.
    const late = await makePortalUser();
    const v = await call(router.access.invite, { email: late.email, role: "member" }, w.owner);
    await db.insert(member).values({ id: crypto.randomUUID(), organizationId: other.tenantId, userId: late.userId, role: "member", createdAt: new Date() });
    const ctx = { context: { headers: new Headers({ cookie: late.cookie }) } };
    expect(await code(call(router.invitations.accept, { id: v.invitations[0]!.id }, ctx))).toBe("CONFLICT");
    const [inv] = await db.select({ status: invitation.status }).from(invitation).where(eq(invitation.id, v.invitations[0]!.id));
    expect(inv?.status).toBe("pending");
  });

  test("only the invited address may open it", async () => {
    const w = await workspace();
    const invitee = await makePortalUser();
    const stranger = await makePortalUser();
    const v = await call(router.access.invite, { email: invitee.email, role: "member" }, w.owner);
    const id = v.invitations[0]!.id;
    const ctx = { context: { headers: new Headers({ cookie: stranger.cookie }) } };
    expect(await code(call(router.invitations.accept, { id }, ctx))).toBe("FORBIDDEN");
  });
});
