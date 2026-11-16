import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, session, user } from "@confire/db";
import { signInProviderOf } from "../src/auth.ts";
import { makeUser } from "./harness.ts";

// The platform admin's access (spec 2026-11-16-admin-panel-design.md §5.2): Better Auth's admin plugin,
// the `operator` role, and the session's sign-in provider the panel's gate reads.

test("signInProviderOf: a social callback or an ID-token sign-in names its provider; nothing else does", () => {
  expect(signInProviderOf({ path: "/callback/google", params: { id: "google" } })).toBe("google");
  expect(signInProviderOf({ path: "/callback/:id", params: { id: "microsoft" } })).toBe("microsoft"); // auth.api form
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google", idToken: { token: "x" } } })).toBe("google");
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google" } })).toBeNull(); // the redirect leg makes no session
  expect(signInProviderOf({ path: "/sign-in/email" })).toBeNull();
  expect(signInProviderOf({ path: "/admin/impersonate-user" })).toBeNull();
  expect(signInProviderOf({ path: "/verify-email" })).toBeNull(); // autoSignInAfterVerification
  expect(signInProviderOf(null)).toBeNull();
});

test("a password sign-in stores no provider; the plugin's columns exist with their defaults", async () => {
  const { userId } = await makeUser();
  const [s] = await db.select().from(session).where(eq(session.userId, userId));
  expect(s).toMatchObject({ signInProvider: null, lastSeenAt: null, impersonatedBy: null });
  const [u] = await db.select().from(user).where(eq(user.id, userId));
  expect(u).toMatchObject({ role: "user", banned: false });
});
