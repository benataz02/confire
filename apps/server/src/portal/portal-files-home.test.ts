import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PortalRole } from "@confire/db";
import { router } from "../orpc/router.ts";
import { portalRouter } from "./orpc/router.ts";
import { devOutbox, mailDomain } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { fileRoutes, imageType, cleanName } from "../files/files.ts";
import { contrastOnWhite } from "./settings.ts";
import { currentCommandId } from "../quotations/post.ts";
import {
  call, insertSeat, makePortalSeat, makePortalUser, makeQuotation, makeTenant, makeUser, seedCache, tenantHeaders } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Files on the timeline (D14), branding (D20) and the portal home's documents. Every hop goes through the real
// routers and file routes. Who hears of what moved to notifications/notify.test.ts; the home's quotations are
// portal-quotations.test.ts'.

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);
const messageOf = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(() => agent.stop());

/** The mail each address got since `mark`, once every notification in flight has gone out. By
 *  identity, not index: the outbox keeps the last 50 only, so a full run shifts it. */
async function mailSince(before: Set<unknown>) {
  await notificationsSettled();
  const got = devOutbox.filter((m) => !before.has(m));
  return (email: string) => got.filter((m) => m.to === email);
}
/** A snapshot taken once every earlier send has landed — a send still rendering would otherwise
 *  arrive after the mark and count as the next step's mail. */
const mark = async () => {
  await notificationsSettled();
  return new Set<unknown>(devOutbox);
};

async function seat(cardCode: string, tenantId: string, role: PortalRole) {
  const u = await makePortalUser();
  await insertSeat(tenantId, cardCode, u.userId, role);
  return u;
}

async function setup() {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  const owner = await makeUser("owner", t.tenantId);
  const admin = await makeUser("admin", t.tenantId);
  const rep = await makeUser("member", t.tenantId);
  const buyer = await makePortalUser();
  const company = await makePortalSeat(t.tenantId, buyer.userId, "buyer");
  const colleague = await seat(company.cardCode, t.tenantId, "owner");
  const viewer = await seat(company.cardCode, t.tenantId, "viewer");
  const as = (cookie: string) => ({ context: { headers: tenantHeaders(t.slug, cookie) } });
  const on = (cookie: string) => ({ context: { headers: tenantHeaders(t.slug, cookie) } });
  /** A quotation the buyer drafted with one new item and sent: staff's draft now. */
  const sent = async () => {
    const { id } = await call(portalRouter.quotations.create, undefined, on(buyer.cookie));
    const v = await call(portalRouter.quotations.get, { id }, on(buyer.cookie));
    const { updatedAt } = await call(portalRouter.quotations.patch, {
      id, lines: [{ kind: "new", ItemDescription: "Kabel 1", Quantity: 1 }], expectUpdatedAt: new Date(v.updatedAt!),
    }, on(buyer.cookie));
    await call(portalRouter.quotations.submit, { id, expectUpdatedAt: updatedAt }, on(buyer.cookie));
    return id;
  };
  /** A user's bell at this tenant, newest first, through their own app's router, once every
   *  notification in flight has landed. */
  const bell = async (u: { userId: string; cookie: string }) => {
    await notificationsSettled();
    return [owner, admin, rep].some((x) => x.userId === u.userId)
      ? call(router.notifications.list, undefined, as(u.cookie))
      : call(portalRouter.notifications.list, undefined, on(u.cookie));
  };
  return { ...t, owner, admin, rep, buyer, colleague, viewer, company, as, on, sent, bell };
}

describe("files", () => {
  const internal = fileRoutes("internal");
  const external = fileRoutes("external");
  // The tenant is the route's first segment (a download is a plain link: no x-tenant header).
  const upload = (app: typeof internal, slug: string, cookie: string, quotationId: string, body: Uint8Array | string, q = "name=Zeichnung%20%C3%BC.pdf") =>
    app.request(`/files/${slug}/${quotationId}?${q}`, { method: "POST", body, headers: { cookie, "content-type": "application/pdf" } });
  const download = (app: typeof internal, slug: string, fileId: string, cookie?: string) =>
    app.request(`/files/${slug}/${fileId}`, { headers: cookie ? { cookie } : {} });

  test("upload on the timeline, download as an attachment, fenced per side; viewers read only; 10 MB", async () => {
    const s = await setup();
    const id = await s.sent();

    let m = await mark();
    const res = await upload(external, s.slug, s.buyer.cookie, id, "%PDF-1.4 drawing");
    expect(res.status).toBe(201);
    const { id: fileId } = (await res.json()) as { id: string };
    const to = await mailSince(m);
    expect(to(s.admin.email).map((x) => x.subject)).toEqual([expect.stringContaining(`${s.buyer.email} (Kunde GmbH) added a file to`)]);
    expect((await s.bell(s.admin))[0]).toMatchObject({ type: "quotation.file", params: { fileName: "Zeichnung ü.pdf" } });

    const tl = await call(portalRouter.quotations.timeline.list, { id }, s.on(s.buyer.cookie));
    expect(tl.events.find((e) => e.kind === "file")!.payload).toEqual({ fileId, name: "Zeichnung ü.pdf", size: 16 });

    for (const [app, cookie] of [[external, s.viewer.cookie], [internal, s.rep.cookie]] as const) {
      const got = await download(app, s.slug, fileId, cookie);
      expect(got.status).toBe(200);
      expect(got.headers.get("content-disposition")).toBe(`attachment; filename="Zeichnung _.pdf"; filename*=UTF-8''Zeichnung%20%C3%BC.pdf`);
      expect(got.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await got.text()).toBe("%PDF-1.4 drawing");
    }

    // Staff may keep a file internal: the portal cannot list it, fetch it or hear of it.
    m = await mark();
    const secret = await upload(internal, s.slug, s.admin.cookie, id, "costing", "name=calc.xlsx&internal=1");
    const { id: secretId } = (await secret.json()) as { id: string };
    expect((await download(external, s.slug, secretId, s.buyer.cookie)).status).toBe(404);
    expect((await mailSince(m))(s.buyer.email)).toHaveLength(0);
    const seen = await call(portalRouter.quotations.timeline.list, { id }, s.on(s.buyer.cookie));
    expect(seen.events.filter((e) => e.kind === "file")).toHaveLength(1);

    // Viewers don't upload; another company's buyer sees nothing; no session, nothing.
    expect((await upload(external, s.slug, s.viewer.cookie, id, "x")).status).toBe(403);
    const stranger = await makePortalUser();
    await makePortalSeat(s.tenantId, stranger.userId, "buyer", "Other GmbH");
    expect((await download(external, s.slug, fileId, stranger.cookie)).status).toBe(404);
    expect((await upload(external, s.slug, stranger.cookie, id, "x")).status).toBe(404);
    expect((await download(external, s.slug, fileId)).status).toBe(401);
    // Another tenant in the path: the buyer has no seat there, and staff no membership.
    const other = await makeTenant();
    expect((await download(external, other.slug, fileId, s.buyer.cookie)).status).toBe(403);
    expect((await download(internal, other.slug, fileId, s.rep.cookie)).status).toBe(403);
    // Staff on the portal's routes, a customer on the staff app's: each side refuses the other.
    expect((await download(external, s.slug, fileId, s.rep.cookie)).status).toBe(403);
    expect((await download(internal, s.slug, fileId, s.buyer.cookie)).status).toBe(403);

    // Counted on the stream, not on what the request claims.
    expect((await upload(external, s.slug, s.buyer.cookie, id, new Uint8Array(10 * 1024 * 1024 + 1))).status).toBe(413);
  });

  test("a posted quotation's file: the customer downloads it when SAP says the quotation is theirs, never by Confire's fields", async () => {
    const s = await setup();
    const stranger = await makePortalUser();
    const other = await makePortalSeat(s.tenantId, stranger.userId, "buyer", "Other GmbH");
    (agent.store.Quotations ??= []).push(
      { DocEntry: 9101, DocNum: 9101, CardCode: s.company.cardCode },
      // Confire's list fields name the buyer's company; SAP says it is another's.
      { DocEntry: 9102, DocNum: 9102, CardCode: other.cardCode },
    );
    const ours = await makeQuotation(s.tenantId, { b1DocEntry: 9101, cardCode: s.company.cardCode });
    const theirs = await makeQuotation(s.tenantId, { b1DocEntry: 9102, cardCode: s.company.cardCode });
    const fileOf = async (quotationId: string) =>
      ((await (await upload(internal, s.slug, s.admin.cookie, quotationId, "%PDF-1.4 offer", "name=offer.pdf&internal=0")).json()) as { id: string }).id;
    const [mine, notMine] = [await fileOf(ours.id), await fileOf(theirs.id)];

    const got = await download(external, s.slug, mine, s.viewer.cookie);
    expect(got.status).toBe(200);
    expect(await got.text()).toBe("%PDF-1.4 offer");
    expect((await download(external, s.slug, mine, stranger.cookie)).status).toBe(404);
    expect((await download(external, s.slug, notMine, s.buyer.cookie)).status).toBe(404);
    expect((await download(external, s.slug, notMine, stranger.cookie)).status).toBe(200);
  });

  test("a staff draft's history stays staff's once posted; what staff share after posting the customer reads", async () => {
    const s = await setup();
    await seedCache(s.tenantId, "schema", "Quotations", {
      name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"],
      fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }],
    } as never);
    const { id } = await call(router.quotations.create, { cardCode: s.company.cardCode }, s.as(s.admin.cookie));
    const v = await call(router.quotations.get, { id }, s.as(s.admin.cookie));
    await call(router.quotations.patch, {
      id, lines: [{ kind: "item", ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 2 }], expectUpdatedAt: new Date(v.updatedAt!),
    }, s.as(s.admin.cookie));
    // Even marked for the customer, nothing written on the unposted draft reaches it: no customer could see it then.
    await call(router.quotations.timeline.comment, { id, note: "margin is thin, hold at 12 %", internal: false }, s.as(s.admin.cookie));
    const sheet = (await (await upload(internal, s.slug, s.admin.cookie, id, "cost sheet", "name=cost.xlsx&internal=0")).json()) as { id: string };
    await call(router.quotations.move, { id, to: "declined", note: "parked" }, s.as(s.admin.cookie));
    await call(router.quotations.move, { id, to: "draft" }, s.as(s.admin.cookie));

    let m = await mark();
    await call(router.quotations.post, { id, commandId: await currentCommandId(s.tenantId, id) }, s.as(s.admin.cookie));
    await call(router.quotations.timeline.comment, { id, note: "for you", internal: false }, s.as(s.admin.cookie));
    await call(router.quotations.timeline.comment, { id, note: "between us" }, s.as(s.admin.cookie)); // internal by default
    const staffFile = (await (await upload(internal, s.slug, s.admin.cookie, id, "staff only")).json()) as { id: string };
    const offer = (await (await upload(internal, s.slug, s.admin.cookie, id, "offer", "name=offer.pdf&internal=0")).json()) as { id: string };

    const seen = await call(portalRouter.quotations.timeline.list, { id }, s.on(s.buyer.cookie));
    expect(seen.events.map((e) => e.note ?? `${e.kind}${(e.payload as { to?: string } | null)?.to ? `:${(e.payload as { to: string }).to}` : ""}`))
      .toEqual(["moved:quoted", "for you", "file"]);
    expect(seen.events[2]!.payload).toMatchObject({ fileId: offer.id });
    // The customer's copy of the quote names no SAP company and carries no Confire keys; staff's does.
    expect(Object.keys(seen.events[0]!.payload!).sort()).toEqual(["by", "docEntry", "docNum", "from", "mode", "to", "value"]);
    const staffSeen = await call(router.quotations.timeline.list, { id }, s.as(s.admin.cookie));
    expect(staffSeen.events.find((e) => e.kind === "moved" && (e.payload as { to: string }).to === "quoted")!.payload).toHaveProperty("company");
    expect(staffSeen.events.map((e) => [e.kind, e.visibility])).toEqual([
      ["created", "internal"], ["comment", "internal"], ["file", "internal"], ["moved", "internal"], ["moved", "internal"],
      ["moved", "external"], ["comment", "external"], ["comment", "internal"], ["file", "internal"], ["file", "external"],
    ]);
    for (const f of [sheet.id, staffFile.id]) expect((await download(external, s.slug, f, s.buyer.cookie)).status).toBe(404);
    expect((await download(external, s.slug, offer.id, s.buyer.cookie)).status).toBe(200);
    // Nor did a mail of the draft's history go to the customer.
    expect((await mailSince(m))(s.buyer.email).map((x) => x.subject).some((x) => x.includes("margin"))).toBe(false);
  });

  test("a customer uploads to a posted quotation SAP says is theirs; another company's buyer cannot", async () => {
    const s = await setup();
    const stranger = await makePortalUser();
    await makePortalSeat(s.tenantId, stranger.userId, "buyer", "Other GmbH");
    (agent.store.Quotations ??= []).push({ DocEntry: 9103, DocNum: 9103, CardCode: s.company.cardCode });
    const { id } = await makeQuotation(s.tenantId, { b1DocEntry: 9103, cardCode: s.company.cardCode });
    const res = await upload(external, s.slug, s.buyer.cookie, id, "%PDF-1.4 revised drawing");
    expect(res.status).toBe(201);
    const { id: fileId } = (await res.json()) as { id: string };
    expect((await download(internal, s.slug, fileId, s.rep.cookie)).status).toBe(200);
    expect((await upload(external, s.slug, stranger.cookie, id, "x")).status).toBe(404);
  });

  test("the logo: admins upload a PNG or JPEG, anyone may fetch it, branding shows on the portal and in mail", async () => {
    const s = await setup();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const post = (cookie: string, body: Uint8Array | string) =>
      internal.request(`/files/${s.slug}/logo`, { method: "POST", body, headers: { cookie } });
    expect((await post(s.rep.cookie, png)).status).toBe(403);
    expect((await post(s.admin.cookie, "<svg onload=alert(1)>")).status).toBe(415);
    const res = await post(s.admin.cookie, png);
    expect(res.status).toBe(201);
    const { id: logoId } = (await res.json()) as { id: string };

    const got = await external.request(`/files/${logoId}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");

    // Save refuses an accent white text can't be read on, and a logo that isn't this tenant's.
    const save = (branding: Record<string, string>) => call(router.portalSettings.save, { branding }, s.as(s.admin.cookie));
    expect(await messageOf(save({ accent: "#ffcc00" }))).toContain("contrast of 1.");
    expect(await codeOf(save({ logoFileId: crypto.randomUUID() }))).toBe("BAD_REQUEST");
    await save({ displayName: "Müller & Söhne", accent: "#0A6ED1", logoFileId: logoId });

    const me = await call(portalRouter.me, undefined, s.on(s.buyer.cookie));
    expect(me.tenant).toMatchObject({ name: "Müller & Söhne", accent: "#0a6ed1" });
    expect(me.tenant.logo).toEndWith(`/files/${logoId}`);

    const m = await mark();
    const id = await s.sent();
    await call(router.quotations.move, { id, to: "declined" }, s.as(s.admin.cookie));
    const mail = (await mailSince(m))(s.buyer.email)[0]!;
    expect(mail.from).toBe(`"Müller & Söhne" <${s.slug}@${mailDomain}>`);
    // A plain-http logo (the test's localhost) cannot load in a mail client: the name's initial stands in.
    expect(mail.html).not.toContain(`/files/${logoId}`);
    expect(mail.html).toMatch(/>M<\/td>/);
    expect(mail.html).toContain("#0a6ed1");
  });
});

describe("home", () => {
  test("home.documents: CardCode-fenced, ALWAYS fields only", async () => {
    const s = await setup();
    const before = agent.calls.length;
    await call(portalRouter.home.documents, undefined, s.on(s.buyer.cookie));
    const reads = agent.calls.slice(before).filter((c) => c.route === "/entity-set" && ["Quotations", "Orders", "DeliveryNotes", "Invoices"].includes(c.body.entitySet as string)).slice(-4);
    for (const r of reads) {
      const q = r.body.query as { filter: string; select: string[] };
      expect(q.filter).toStartWith(`CardCode eq '${s.company.cardCode}'`);
      expect(q.select).toEqual(["DocEntry", "DocNum", "DocDate", "DocumentStatus", "DocTotal", "DocCurrency"]);
    }
  });
});

describe("pure rules", () => {
  test("contrast against white text", () => {
    expect(contrastOnWhite("#ffffff")).toBeCloseTo(1, 5);
    expect(contrastOnWhite("#000000")).toBeCloseTo(21, 5);
    expect(contrastOnWhite("#0a6ed1")).toBeGreaterThan(4.5); // Horizon blue, the default accent
    expect(contrastOnWhite("#ffcc00")).toBeLessThan(4.5);
  });

  test("files: a logo by its bytes, names without paths", () => {
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageType(Buffer.from("GIF89a"))).toBeNull();
    expect(cleanName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(cleanName("")).toBe("file");
  });
});
