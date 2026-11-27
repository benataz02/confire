import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, DEFAULT_PRESETS, member, OWNER_ACCESS, sapAccessUser } from "@confire/db";
import { userProcedure, requireSap } from "../src/orpc/base.ts";
import { accessOf, assertSap, clearExceptions, exceptionsOf, presetsOf, storeExceptions, storePreset } from "../src/sap-access.ts";
import { call, makeTenant, makeUser, tenantHeaders } from "./harness.ts";

async function staff(role: "member" | "admin" | "owner") {
  const { tenantId, slug } = await makeTenant();
  const u = await makeUser(role, tenantId);
  const [m] = await db.select().from(member).where(and(eq(member.organizationId, tenantId), eq(member.userId, u.userId)));
  return { tenantId, slug, cookie: u.cookie, memberId: m!.id };
}

describe("sap-access store", () => {
  test("no rows: the default preset; owner: everything, no query", async () => {
    const { tenantId, memberId } = await staff("member");
    expect(await accessOf(tenantId, memberId, "member")).toEqual({ fallback: DEFAULT_PRESETS.member.fallback, levels: DEFAULT_PRESETS.member.levels });
    expect(await accessOf(tenantId, memberId, "admin")).toEqual({ fallback: "write", levels: {} });
    expect(await accessOf("x", "no-such-member", "owner")).toEqual(OWNER_ACCESS);
    expect(await presetsOf(tenantId)).toEqual(DEFAULT_PRESETS);
  });

  test("an exception beats the role's preset", async () => {
    const { tenantId, memberId } = await staff("member");
    await storePreset(tenantId, "member", { fallback: "read", levels: { Orders: "none" } });
    expect((await accessOf(tenantId, memberId, "member")).levels.Orders).toBe("none");
    expect((await presetsOf(tenantId)).member.levels).toEqual({ Orders: "none" });
    await storeExceptions(tenantId, memberId, { Orders: "read" });
    expect((await accessOf(tenantId, memberId, "member")).levels.Orders).toBe("read");
    expect((await exceptionsOf(tenantId)).get(memberId)).toEqual({ Orders: "read" });
    // an upsert, not a second row
    await storePreset(tenantId, "member", { fallback: "none", levels: {} });
    expect((await presetsOf(tenantId)).member).toEqual({ fallback: "none", levels: {} });
  });

  test("{} deletes the row; clearExceptions deletes many; the member's deletion cascades", async () => {
    const { tenantId, memberId } = await staff("member");
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await storeExceptions(tenantId, memberId, {});
    expect((await exceptionsOf(tenantId)).size).toBe(0);
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await clearExceptions(tenantId, [memberId]);
    expect((await exceptionsOf(tenantId)).size).toBe(0);
    await storeExceptions(tenantId, memberId, { Orders: "none" });
    await db.delete(member).where(eq(member.id, memberId));
    expect(await db.select().from(sapAccessUser).where(eq(sapAccessUser.memberId, memberId))).toHaveLength(0);
  });
});

describe("assertSap", () => {
  const access = (a: Record<string, "none" | "read" | "write">) => ({ sapAccess: async () => ({ fallback: "read" as const, levels: a }) });

  test("names every refused set at once; passes when all are allowed", async () => {
    const c = access({ Users: "none", Orders: "read", Items: "write" });
    await assertSap(c, "read", "Orders", "Items");
    await assertSap(c, "write", "Items");
    const refused = await assertSap(c, "write", "Orders", "Users", "Items", "Activities").catch((e) => e);
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toContain("Orders, Users, Activities");
    expect(refused.message).not.toContain("Items");
  });

  test("asks for the access once", async () => {
    let n = 0;
    await assertSap({ sapAccess: async () => (n++, { fallback: "write" as const, levels: {} }) }, "read", "A", "B");
    expect(n).toBe(1);
  });
});

// The v2 typed-input middleware: this compiling is the check that `adaptInput` takes the entity off the input.
const probe = userProcedure
  .input(z.object({ entity: z.string() }))
  .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
  .handler(() => "ok");

describe("requireSap on a procedure", () => {
  test("a member with Users none is refused, a Quotations read passes; owner passes everything", async () => {
    const m = await staff("member");
    const h = tenantHeaders(m.slug, m.cookie);
    expect(await call(probe, { entity: "Quotations" }, { context: { headers: h } })).toBe("ok");
    const e = await call(probe, { entity: "Users" }, { context: { headers: h } }).catch((x) => x);
    expect(e.code).toBe("FORBIDDEN");
    const o = await staff("owner");
    expect(await call(probe, { entity: "Users" }, { context: { headers: tenantHeaders(o.slug, o.cookie) } })).toBe("ok");
  });
});
