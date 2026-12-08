import { afterEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { fakeText } from "@tanstack/ai/testing";
import { aiUsage, assistantSettings, configModel, db, ReportDefZ } from "@confire/db";
import { router } from "../orpc/router.ts";
import { startConfiguration } from "../assistant/router.ts";
import { readRequest } from "../assistant/intake.ts";
import { extractInto } from "../assistant/extract.ts";
import { assistantRoutes } from "../assistant/route.ts";
import { useTestAdapter } from "../assistant/model.ts";
import { linkProject, newThread } from "../assistant/threads.ts";
import { fileRoutes } from "../files/files.ts";
import { runReport } from "../reports/run.ts";
import { documentMailRoutes } from "../documents/document-mail.ts";
import { en } from "../platform/i18n/en.ts";
import { TENANT_HEADER } from "../platform/tenant.ts";
import { call, makeTenant, makeUser, setTestLicense, tenantHeaders, TEST_COMPANY, TEST_MODEL, makeQuotation, makeConfiguration } from "../../test/harness.ts";
import { connectTenant, type MockAgent } from "../../test/mock-agent.ts";

// The doors outside the procedures (licensing spec 2026-12-03 §5.2): each refuses before it reads
// configurator data or calls a model.

afterEach(() => useTestAdapter(null));

const meter = (tenantId: string, userId: string) => ({ tenantId, userId, threadId: null, configId: null, kind: "intake" as const, skill: null, tools: [] });

/** A workspace that had Configurator, with one configuration and an admin; then it lapses. */
async function lapsed(over: Parameters<typeof setTestLicense>[1] = { configuratorSince: null }) {
  const { tenantId, slug } = await makeTenant();
  const admin = await makeUser("admin", tenantId);
  const headers = tenantHeaders(slug, admin.cookie);
  await db.insert(assistantSettings).values({ tenantId, assistant: true });
  const [m] = await db.insert(configModel).values({ tenantId, name: "Box", definition: TEST_MODEL }).returning({ id: configModel.id });
  // An agent in TEST_COMPANY that is never called: the quotations Confire lists are that company's (listedIn).
  await connectTenant(tenantId, { url: "http://127.0.0.1:9", company: { db: TEST_COMPANY } } as MockAgent);
  const { id: quotationId } = await makeQuotation(tenantId, { b1DocEntry: 1, fromPortal: true, cardCode: "C1" });
  const { configId: id } = await makeConfiguration(tenantId, m!.id);
  await setTestLicense(tenantId, over);
  return { tenantId, slug, admin, id: id!, quotationId, headers };
}
const usage = (tenantId: string) => db.select().from(aiUsage).where(eq(aiUsage.tenantId, tenantId));
const REFUSED = { code: "FORBIDDEN", data: { license: "configurator" } };

test("startConfiguration, readRequest and extractInto refuse without Configurator, before any model call", async () => {
  const w = await lapsed();
  useTestAdapter(fakeText());
  const ctx = { tenantId: w.tenantId, userId: w.admin.userId, threadId: null };
  const thread = await newThread(w.tenantId, w.admin.userId);
  await expect(startConfiguration({ ...ctx, headers: w.headers }, thread, { modelId: crypto.randomUUID() })).rejects.toMatchObject(REFUSED);
  await expect(readRequest({ headers: w.headers, tenantId: w.tenantId }, { parts: [], text: "x", meter: meter(w.tenantId, w.admin.userId) as never })).rejects.toMatchObject(REFUSED);
  await expect(extractInto(ctx, w.id, { refs: [], text: "50 pcs" })).rejects.toMatchObject(REFUSED);
  expect(await usage(w.tenantId)).toHaveLength(0);
});

test("a quotation's files and a report over Confire's quotations are base: no Configurator needed", async () => {
  const w = await lapsed();
  const files = fileRoutes("internal");
  const up = await files.request(`/files/${w.slug}/${w.quotationId}?name=a.pdf`, { method: "POST", body: "x", headers: { cookie: w.admin.cookie, "content-type": "application/pdf" } });
  expect(up.status).toBe(201);
  const { id: fileId } = (await up.json()) as { id: string };
  expect((await files.request(`/files/${w.slug}/${fileId}`, { headers: { cookie: w.admin.cookie } })).status).toBe(200);

  const ctx = { tenantId: w.tenantId, access: { fallback: "write" as const, levels: {} } };
  const kpi = ReportDefZ.parse({
    title: "t", assumptions: [],
    datasets: { d: { from: [{ source: "confire", entity: "Quotations" }] } },
    widgets: [{ kind: "kpi", title: "n", value: { dataset: "d", agg: "count", label: "n" } }],
  });
  expect((await runReport(ctx, kpi)).widgets[0]).toMatchObject({ value: 1 });
});

test("an inactive workspace's files answer 403", async () => {
  const w = await lapsed({ activeSince: null });
  const files = fileRoutes("internal");
  const up = await files.request(`/files/${w.slug}/${w.quotationId}?name=a.pdf`, { method: "POST", body: "x", headers: { cookie: w.admin.cookie, "content-type": "application/pdf" } });
  expect(up.status).toBe(403);
  expect((await files.request(`/files/${w.slug}/${crypto.randomUUID()}`, { headers: { cookie: w.admin.cookie } })).status).toBe(403);
});

test("/api/assistant: a configuration's thread needs Configurator, any thread needs an active workspace", async () => {
  const w = await lapsed();
  useTestAdapter(fakeText());
  const post = (threadId: string, cookie = w.admin.cookie) => assistantRoutes().request("/api/assistant", {
    method: "POST",
    headers: { "content-type": "application/json", [TENANT_HEADER]: w.slug, cookie },
    body: JSON.stringify({
      threadId, runId: crypto.randomUUID(), state: {}, tools: [], context: [],
      forwardedProps: { route: { routeId: "/$slug", params: {} }, dirty: false, language: "en" },
      messages: [{ id: crypto.randomUUID(), role: "user", content: "hi" }],
    }),
  });
  const general = await newThread(w.tenantId, w.admin.userId);
  const mine = await newThread(w.tenantId, w.admin.userId);
  await linkProject(mine.id, w.id);
  const r = await post(mine.id);
  expect(r.status).toBe(403);
  expect(((await r.json()) as { message: string }).message).toBe(en.LICENSE_CONFIGURATOR);
  expect((await post(general.id)).status).toBe(200);

  await setTestLicense(w.tenantId, { activeSince: null });
  const off = await post(general.id);
  expect(off.status).toBe(403);
  expect(((await off.json()) as { message: string }).message).toBe(en.LICENSE_ACTIVE);
});

test("onboarding pairing refuses an inactive workspace", async () => {
  const w = await lapsed({ activeSince: null });
  const ctx = { context: { headers: tenantHeaders(w.slug, w.admin.cookie) } };
  await expect(call(router.sap.onboardingPairingCode, undefined, ctx)).rejects.toMatchObject({ code: "FORBIDDEN", data: { license: "active" } });
  await expect(call(router.sap.onboardingAgentStatus, undefined, ctx)).rejects.toMatchObject({ data: { license: "active" } });
});

test("connecting the Microsoft mailbox is refused for an inactive workspace", async () => {
  const w = await lapsed({ activeSince: null });
  const r = await documentMailRoutes().request(`/api/mail/microsoft/connect?tenant=${w.slug}`, { headers: { cookie: w.admin.cookie } });
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toContain("forbidden");
});
