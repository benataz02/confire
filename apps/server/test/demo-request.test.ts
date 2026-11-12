import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { demoFit, demoRoutes } from "../src/demo-request.ts";
import { devOutbox, type Mail, type SendResult } from "../src/mail/mailer.ts";

// The marketing site's demo form (spec 2026-10-30 §9). No RESEND_API_KEY in tests, so the default
// sender is the console mailer and the sent mail lands in devOutbox.

const FIELDS = { name: "Ana", email: " Ana@Firma.ES ", company: "Firma", erp: "b1-beas", volume: "10-50", role: "sales", message: "Conveyors", lang: "es" };

function post(app: ReturnType<typeof demoRoutes>, fields: Record<string, string>, ip = "203.0.113.7",
  referer = "https://confire.ai/es/?utm_source=linkedin&utm_campaign=q4") {
  return app.request("/api/demo-request", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": `${ip}, 10.0.0.1`, referer },
    body: new URLSearchParams(fields).toString(),
  });
}

beforeEach(() => { process.env.DEMO_INBOX = "owner@example.com"; });
afterEach(() => { delete process.env.DEMO_INBOX; });

test("a valid request mails the inbox and redirects to thanks", async () => {
  const res = await post(demoRoutes(), FIELDS);
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/es/thanks/");
  const m = devOutbox.at(-1)!;
  expect(m.to).toBe("owner@example.com");
  expect(m.replyTo).toBe("Ana@Firma.ES");
  expect(m.from).toContain("notify@");
  expect(m.subject).toBe("[call] Demo request: Firma (Ana)");
  expect(m.text).toContain("utm_source: linkedin");
  expect(m.text).toContain("utm_campaign: q4");
  expect(m.text).toContain("SAP Business One with Beas");
});

test("english has no prefix", async () => {
  const res = await post(demoRoutes(), { ...FIELDS, lang: "en" });
  expect(res.headers.get("location")).toBe("/thanks/");
});

test("an unknown lang is english", async () => {
  const res = await post(demoRoutes(), { ...FIELDS, lang: "fr" });
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/thanks/");
});

test("the honeypot answers thanks and sends nothing", async () => {
  const before = devOutbox.length;
  const res = await post(demoRoutes(), { ...FIELDS, lang: "en", website: "x" });
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/thanks/");
  expect(devOutbox.length).toBe(before);
});

test("an invalid address is refused", async () => {
  const app = demoRoutes();
  const before = devOutbox.length;
  for (const email of ["nope", ""]) {
    const res = await post(app, { ...FIELDS, lang: "en", email });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/demo-error/");
  }
  expect(devOutbox.length).toBe(before);
});

test("the sixth request in an hour from one IP is refused", async () => {
  const app = demoRoutes();
  const en = { ...FIELDS, lang: "en" };
  for (let i = 0; i < 5; i++) expect((await post(app, en, "198.51.100.1")).headers.get("location")).toBe("/thanks/");
  expect((await post(app, en, "198.51.100.1")).headers.get("location")).toBe("/demo-error/");
  expect((await post(app, en, "198.51.100.2")).headers.get("location")).toBe("/thanks/");
});

test("a failed send is logged and shows the error page", async () => {
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const send = async (_: Mail): Promise<SendResult> => ({ error: "boom" });
    const res = await post(demoRoutes({ send }), { ...FIELDS, lang: "eu" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/eu/demo-error/");
    expect(error.mock.calls.some((args) => args.join(" ").includes("Ana@Firma.ES") && args.join(" ").includes("boom"))).toBe(true);
  } finally {
    error.mockRestore();
  }
});

test("an unset DEMO_INBOX is a failed send", async () => {
  delete process.env.DEMO_INBOX;
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const before = devOutbox.length;
    const res = await post(demoRoutes(), { ...FIELDS, lang: "en" });
    expect(res.headers.get("location")).toBe("/demo-error/");
    expect(devOutbox.length).toBe(before);
    expect(error.mock.calls.some((args) => args.join(" ").includes("DEMO_INBOX"))).toBe(true);
  } finally {
    error.mockRestore();
  }
});

test("an oversized body is refused before it is parsed, whatever its fields", async () => {
  const before = devOutbox.length;
  const res = await post(demoRoutes(), { ...FIELDS, lang: "en", padding: "x".repeat(200_000) });
  expect(res.headers.get("location")).toBe("/demo-error/");
  expect(devOutbox.length).toBe(before);
});

// Qualification (spec 2026-11-11 §8): every request is mailed; the subject's tag says what it is.
test("demoFit", () => {
  expect(demoFit({ erp: "b1", volume: "10-50", role: "management" })).toBe("call");
  expect(demoFit({ erp: "b1-beas", volume: "gt200", role: "it" })).toBe("call");
  expect(demoFit({ erp: "b1", volume: "lt10", role: "sales" })).toBe("email");
  expect(demoFit({ erp: "b1", volume: "50-200", role: "other" })).toBe("email");
  expect(demoFit({ erp: "sap-other", volume: "gt200", role: "management" })).toBe("not-b1");
  expect(demoFit({ erp: "other", volume: "", role: "" })).toBe("not-b1");
  expect(demoFit({ erp: "", volume: "", role: "" })).toBe("email"); // unknown is never a refusal
});

test("the subject carries the fit and the mail lists the answers first", async () => {
  await post(demoRoutes(), FIELDS, "203.0.113.20");
  const m = devOutbox.at(-1)!;
  expect(m.subject).toBe("[call] Demo request: Firma (Ana)");
  expect(m.text.indexOf("SAP Business One with Beas")).toBeLessThan(m.text.indexOf("Ana@Firma.ES"));
  expect(m.text).toContain("10–50");
  expect(m.text).toContain("Sales");
});

test("an old page's form (setup, no qualifiers) is still mailed", async () => {
  const { erp, volume, role, ...old } = FIELDS;
  const res = await post(demoRoutes(), { ...old, setup: "SAP Business One + Beas" }, "203.0.113.21");
  expect(res.headers.get("location")).toBe("/es/thanks/");
  expect(devOutbox.at(-1)!.subject).toBe("[email] Demo request: Firma (Ana)");
});

test("a tampered select value is mailed as unknown, not refused", async () => {
  const res = await post(demoRoutes(), { ...FIELDS, erp: "<script>" }, "203.0.113.22");
  expect(res.headers.get("location")).toBe("/es/thanks/");
  expect(devOutbox.at(-1)!.text).not.toContain("<script>");
});
