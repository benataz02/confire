import { describe, expect, test } from "bun:test";
import { auth } from "./auth.ts";
import { devOutbox, formatFrom } from "./mail/mailer.ts";
import { eq } from "drizzle-orm";
import { db } from "@confire/db/client";
import { user } from "@confire/db/schema";
import { makeUser } from "../../test/harness.ts";

// The internal instance requires a verified email (spec D13). No RESEND_API_KEY in tests, so every
// mail lands in the console mailer's outbox — which is what these read the links out of.

const uid = () => crypto.randomUUID().slice(0, 8);
const password = "test1234";

/** Sends are fire-and-forget (never on the request path), so a mail arrives a tick after the call. */
async function mailsTo(email: string, atLeast = 1) {
  for (let i = 0; i < 100; i++) {
    const found = devOutbox.filter((m) => m.to === email);
    if (found.length >= atLeast) return found;
    await Bun.sleep(20);
  }
  throw new Error(`no mail #${atLeast} to ${email}`);
}

async function signUp() {
  const email = `v${uid()}@test.local`;
  const res = await auth.api.signUpEmail({ body: { email, password, name: "Vera" } });
  return { email, res };
}

describe("internal email verification", () => {
  test("sign-up opens no session and mails a verification link", async () => {
    const { email, res } = await signUp();
    expect(res.token).toBeNull();
    const [mail] = await mailsTo(email);
    expect(mail!.subject).toBe("Verify your email address");
    expect(mail!.html).toContain("/api/auth/verify-email?token=");
    expect(mail!.text).toContain("/api/auth/verify-email?token=");
    expect(mail!.text).toContain("Vera");
  });

  test("an unverified sign-in is refused and mails a fresh link", async () => {
    const { email } = await signUp();
    await mailsTo(email);
    const err = await auth.api.signInEmail({ body: { email, password } }).catch((e: unknown) => e);
    expect((err as { body?: { code?: string } }).body?.code).toBe("EMAIL_NOT_VERIFIED");
    await mailsTo(email, 2);
  });

  test("a password reset request mails a reset link", async () => {
    const { email } = await signUp();
    await mailsTo(email);
    await auth.api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" } });
    const mails = await mailsTo(email, 2);
    expect(mails[1]!.subject).toBe("Reset your password");
    expect(mails[1]!.html).toContain("/api/auth/reset-password/");
  });
});

describe("account mail language", () => {
  test("a saved language picks it; a sign-up has none, so the browser's; neither, English", async () => {
    const { email } = await signUp();
    await mailsTo(email);
    await db.update(user).set({ preferences: { language: "eu" } }).where(eq(user.email, email));
    await auth.api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" } });
    const [, reset] = await mailsTo(email, 2);
    expect(reset!.subject).toBe("Berrezarri zure pasahitza");
    expect(reset!.text).toContain("Kaixo Vera,");

    const browser = `b${uid()}@test.local`;
    await auth.handler(new Request("http://localhost:5173/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:5173", "accept-language": "es-ES,es;q=0.9,en;q=0.5" },
      body: JSON.stringify({ email: browser, password, name: "Vera" }),
    }));
    const [verify] = await mailsTo(browser);
    expect(verify!.subject).toBe("Verifique su dirección de correo");
  });
});

describe("formatFrom", () => {
  test("quotes the display name so commas, ampersands and quotes stay one name", () => {
    expect(formatFrom('Müller & "Söhne", GmbH', "notify@mail.example.com"))
      .toBe('"Müller & \\"Söhne\\", GmbH" <notify@mail.example.com>');
  });
});

describe("email change", () => {
  /** The link a mail carries, its &amp; unescaped. */
  const mailWith = async (to: string, subject: string) => {
    for (let i = 0; i < 100; i++) {
      const found = devOutbox.find((m) => m.to === to && m.subject === subject);
      if (found) return found;
      await Bun.sleep(20);
    }
    throw new Error(`no "${subject}" to ${to}`);
  };
  const linkIn = (html: string) => html.match(/https?:\/\/[^"]*verify-email\?token=[^"]+/)![0].replaceAll("&amp;", "&");

  test("the current inbox approves, then the new address confirms, then the email changes", async () => {
    const { userId, email, cookie } = await makeUser();
    const newEmail = `n${uid()}@test.local`;
    await auth.api.changeEmail({ body: { newEmail, callbackURL: "/" }, headers: new Headers({ cookie }) });

    const approve = await mailWith(email, "Approve your new email address");
    expect(approve.text).toContain(newEmail);
    expect(devOutbox.some((m) => m.to === newEmail)).toBe(false);

    await auth.handler(new Request(linkIn(approve.html), { headers: { cookie } }));
    const confirm = await mailWith(newEmail, "Confirm your new email address");
    const [before] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
    expect(before!.email).toBe(email);

    await auth.handler(new Request(linkIn(confirm.html), { headers: { cookie } }));
    const [after] = await db.select({ email: user.email, emailVerified: user.emailVerified }).from(user).where(eq(user.id, userId));
    expect(after).toEqual({ email: newEmail, emailVerified: true });
  });

  test("Settings writes the name's parts with the full name", async () => {
    const { userId, cookie } = await makeUser();
    await auth.api.updateUser({ body: { givenName: "María", familyName: "García López", name: "María García López" }, headers: new Headers({ cookie }) });
    const [row] = await db.select({ name: user.name, givenName: user.givenName, familyName: user.familyName }).from(user).where(eq(user.id, userId));
    expect(row).toEqual({ name: "María García López", givenName: "María", familyName: "García López" });
  });
});
