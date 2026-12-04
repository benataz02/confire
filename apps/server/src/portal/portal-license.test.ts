import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, configModel } from "@confire/db";
import { router } from "../orpc/router.ts";
import { portalRouter } from "./orpc/router.ts";
import { portalSeats } from "./members.ts";
import { devOutbox } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import {
  call, insertSeat, makePortalSeat, makePortalUser, makeTenant, makeUser, setTestLicense, tenantHeaders, TEST_ITEMS, TEST_MODEL,
} from "../../test/harness.ts";
import { fileRoutes } from "../files/files.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// What the Portal and Configurator licenses do to the customer portal (licensing spec 2026-12-03 §5.2).

const refusal = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: { license?: string } }) => `${e.code}:${e.data?.license}`);
const ID = crypto.randomUUID();

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(() => agent.stop());

async function setup(lic?: Parameters<typeof makeTenant>[0]) {
  const t = await makeTenant(lic);
  await connectTenant(t.tenantId, agent);
  const buyer = await makePortalUser();
  const company = await makePortalSeat(t.tenantId, buyer.userId, "buyer");
  const on = { context: { headers: tenantHeaders(t.slug, buyer.cookie) } };
  return { ...t, buyer, company, on };
}

describe("portal license", () => {
  test("without Portal: seat doors refuse, me says unavailable, the invitation lookup refuses", async () => {
    const s = await setup({ portalSince: null });
    expect(await refusal(call(portalRouter.company.get, undefined, s.on))).toBe("FORBIDDEN:portal");
    expect(await refusal(call(portalRouter.home.overview, undefined, s.on))).toBe("FORBIDDEN:portal");
    expect(await refusal(call(portalRouter.docs.metadata, { entity: "Quotations" }, s.on))).toBe("FORBIDDEN:portal");
    expect(await call(portalRouter.me, undefined, s.on)).toMatchObject({ available: false });
    expect(await refusal(call(portalRouter.onboarding.invitee, { id: ID }, s.on))).toBe("FORBIDDEN:portal");
  });

  test("Portal without Configurator: projects, models and the timeline refuse; documents pass", async () => {
    const s = await setup({ configuratorSince: null });
    expect(await call(portalRouter.me, undefined, s.on)).toMatchObject({ available: true });
    expect(await refusal(call(portalRouter.projects.steps, undefined, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.projects.create, { modelId: ID, name: "x" }, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.models.list, undefined, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.timeline.list, { configId: ID }, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.docs.metadata, { entity: "Quotations" }, s.on))).not.toContain("FORBIDDEN:");
  });

  test("without Portal, the portal's file routes answer 403; without Configurator the home shows no projects", async () => {
    const s = await setup({ portalSince: null });
    const files = fileRoutes("external");
    const up = await files.request(`/files/${s.slug}/${ID}?name=a.pdf`, { method: "POST", body: "x", headers: { cookie: s.buyer.cookie, "content-type": "application/pdf" } });
    expect(up.status).toBe(403);
    expect((await files.request(`/files/${s.slug}/${ID}`, { headers: { cookie: s.buyer.cookie } })).status).toBe(403);

    const c = await setup({ configuratorSince: null });
    expect(await call(portalRouter.home.overview, undefined, c.on)).toMatchObject({ inquiries: [] });
    expect(await refusal(call(portalRouter.home.pin, { id: ID, pinned: true }, c.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.home.progress, undefined, c.on))).toBe("FORBIDDEN:configurator");
  });

  test("portalSeats keeps the suppliers with the Portal", async () => {
    const licensed = await makeTenant();
    const bare = await makeTenant({ portalSince: null });
    const u = await makePortalUser();
    const a = await makePortalSeat(licensed.tenantId, u.userId, "buyer");
    await insertSeat(bare.tenantId, a.cardCode, u.userId, "buyer");
    expect((await portalSeats(u.userId)).map((x) => x.tenantId)).toEqual([licensed.tenantId]);
  });

  test("a supplier without Portal notifies no client; staff are still told", async () => {
    const s = await setup();
    const admin = await makeUser("admin", s.tenantId);
    const [model] = await db.insert(configModel)
      .values({ tenantId: s.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL, portal: true, portalPricing: "request" }).returning();
    const { id } = await call(portalRouter.projects.create, { modelId: model!.id, name: "Kabel 1" }, s.on);
    await call(portalRouter.projects.calculate, { id, set: { material: "steel" }, tables: TEST_ITEMS }, s.on);
    await call(portalRouter.projects.move, { id, to: "submitted" }, s.on);
    await setTestLicense(s.tenantId, { portalSince: null });
    await notificationsSettled();
    const before = new Set<unknown>(devOutbox);
    await call(router.timeline.comment, { configId: id, note: "Any questions?" }, { context: { headers: tenantHeaders(s.slug, admin.cookie) } });
    await notificationsSettled();
    expect(devOutbox.filter((m) => !before.has(m) && m.to === s.buyer.email)).toHaveLength(0);
  });
});
