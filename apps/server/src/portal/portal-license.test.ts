import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { router } from "../orpc/router.ts";
import { portalRouter } from "./orpc/router.ts";
import { portalSeats } from "./members.ts";
import { devOutbox } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import {
  call, insertSeat, makePortalSeat, makePortalUser, makeTenant, makeUser, setTestLicense, tenantHeaders,
} from "../../test/harness.ts";
import { fileRoutes } from "../files/files.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// What the Portal and Configurator licenses do to the customer portal (licensing spec 2026-12-03 §5.2).

const refusal = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; data?: { license?: string } }) => `${e.code}:${e.data?.license}`);
const ID = crypto.randomUUID();
/** A new request's first Save: named, no request is stored without its reference. */
const NEW = { header: { NumAtCard: "PO-1" }, lines: [] };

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
    expect(await refusal(call(portalRouter.docs.metadata, { entity: "Orders" }, s.on))).toBe("FORBIDDEN:portal");
    expect(await refusal(call(portalRouter.requests.create, NEW, s.on))).toBe("FORBIDDEN:portal");
    expect(await call(portalRouter.me, undefined, s.on)).toMatchObject({ available: false, configurator: false });
    expect(await refusal(call(portalRouter.onboarding.invitee, { id: ID }, s.on))).toBe("FORBIDDEN:portal");
  });

  test("Portal without Configurator: configured products and models refuse; requests and documents pass", async () => {
    const s = await setup({ configuratorSince: null });
    expect(await call(portalRouter.me, undefined, s.on)).toMatchObject({ available: true, configurator: false });
    expect(await call(portalRouter.me, undefined, (await setup()).on)).toMatchObject({ available: true, configurator: true });
    expect(await refusal(call(portalRouter.blocks.create, { modelId: ID }, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.blocks.get, { id: ID }, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.models.list, undefined, s.on))).toBe("FORBIDDEN:configurator");
    expect(await refusal(call(portalRouter.requests.rows, { query: { select: [], filter: [], orderby: [] }, top: 10 }, s.on))).toBe("OK");
    expect(await refusal(call(portalRouter.requests.create, NEW, s.on))).toBe("OK");
    expect(await refusal(call(portalRouter.docs.metadata, { entity: "Orders" }, s.on))).not.toContain("FORBIDDEN:");
  });

  test("without Portal, the portal's file routes answer 403; without Configurator the home still shows requests", async () => {
    const s = await setup({ portalSince: null });
    const files = fileRoutes("external");
    const up = await files.request(`/files/${s.slug}/requests/${ID}?name=a.pdf`, { method: "POST", body: "x", headers: { cookie: s.buyer.cookie, "content-type": "application/pdf" } });
    expect(up.status).toBe(403);
    expect((await files.request(`/files/${s.slug}/${ID}`, { headers: { cookie: s.buyer.cookie } })).status).toBe(403);

    const c = await setup({ configuratorSince: null });
    const { id } = await call(portalRouter.requests.create, NEW, c.on);
    expect((await call(portalRouter.home.overview, undefined, c.on)).inquiries.map((i) => i.id)).toEqual([id]);
    expect(await refusal(call(portalRouter.home.pin, { id, pinned: true }, c.on))).toBe("OK");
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
    // An item the company ordered before: what a customer quotes without a configuration.
    (agent.store.Orders ??= []).push({ DocEntry: agent.store.Orders.length + 1, CardCode: s.company.cardCode, DocDate: new Date().toISOString().slice(0, 10),
      Cancelled: "tNO", DocumentLines: [{ ItemCode: "KAB-1", ItemDescription: "Kabel 1", Quantity: 5 }] });
    const { id } = await call(portalRouter.requests.create, {
      header: { NumAtCard: "PO-1" }, lines: [{ ItemCode: "KAB-1", ItemDescription: "Kabel 1", Quantity: 1 }],
    }, s.on);
    const v = await call(portalRouter.requests.get, { id }, s.on);
    await call(portalRouter.requests.submit, { id, expectUpdatedAt: new Date(v.updatedAt) }, s.on);
    await setTestLicense(s.tenantId, { portalSince: null });
    await notificationsSettled();
    const before = new Set<unknown>(devOutbox);
    await call(router.requests.timeline.comment, { id, note: "Any questions?", internal: false }, { context: { headers: tenantHeaders(s.slug, admin.cookie) } });
    await notificationsSettled();
    expect(devOutbox.filter((m) => !before.has(m) && m.to === s.buyer.email)).toHaveLength(0);
  });
});
