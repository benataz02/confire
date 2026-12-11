import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, configModel, configuration, DEFAULT_PRESETS, member, portalCompany, quotationEvent, request, sapConnection, user, type PortalRole, type RequestStatus } from "@confire/db";
import { storePreset } from "../access/sap-access.ts";
import { call } from "@orpc/server";
import { devOutbox, mailDomain } from "../platform/mail/mailer.ts";
import { quotationLabel } from "../portal/portal-mail.tsx";
import { notificationsSettled, notifyInBackground, salesStaff } from "./notify.ts";
import { NOTIFICATION_TYPES } from "./notifications.ts";
import { notificationsRouter } from "./router.ts";
import { notificationsRouter as portalNotifications } from "../portal/orpc/notifications.ts";
import { setUserState } from "../views/ui-views.ts";
import {
  addComment, addFile, answer, createRequest, decline, enterFixed, inputsOf, markPosted, submit, withdraw, type Actor,
} from "../lifecycle/lifecycle.ts";
import {
  insertSeat, makeConfiguration, makePortalSeat, makePortalUser, makeTenant, makeUser, setTestLicense,
  tenantHeaders, TEST_COMPANY, TEST_MODEL,
} from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Who hears of a request's event and how, before and after posting (spec 2026-12-06-quotations-design.md §5.5, §5.10;
// no-quotation-table spec §4.4; notifications spec 2026-10-22 §4, §12): staff by the sales employee, else every staff
// member; the portal company's seats; each user's own switches; the bell's fence.

/** A request made today, as English mail names it. */
const DRAFT = quotationLabel(null, new Date(), "en");
const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
afterAll(() => agent.stop());

/** The mail each address got since `mark`, once every notification in flight has gone out. By identity:
 *  the outbox keeps the last 50 only. */
async function mailSince(before: Set<unknown>) {
  await notificationsSettled();
  const got = devOutbox.filter((m) => !before.has(m));
  return (email: string) => got.filter((m) => m.to === email);
}
const mark = async () => {
  await notificationsSettled();
  return new Set<unknown>(devOutbox);
};

async function setup() {
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  const owner = await makeUser("owner", t.tenantId);
  const admin = await makeUser("admin", t.tenantId);
  const rep = await makeUser("member", t.tenantId);
  // rep is sales employee 5 (the user menu's pick).
  await setUserState(t.tenantId, rep.userId, "b1:salesPerson", { code: 5, name: "Rep" });
  const buyer = await makePortalUser();
  const company = await makePortalSeat(t.tenantId, buyer.userId, "buyer");
  const seat = async (role: PortalRole) => {
    const u = await makePortalUser();
    await insertSeat(t.tenantId, company.cardCode, u.userId, role);
    return u;
  };
  const colleague = await seat("owner");
  const viewer = await seat("viewer");
  const [model] = await db.insert(configModel)
    .values({ tenantId: t.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL, portal: true, portalPricing: "request" })
    .returning();
  const client: Actor = { userId: buyer.userId, side: "external", cardCode: company.cardCode };
  const staff = (u: { userId: string }): Actor => ({ userId: u.userId, side: "internal" });
  /** The buyer's draft request, with sales employee `spc`. */
  const portalDraft = (spc?: number, NumAtCard?: string) => createRequest(t.tenantId, client, { SalesPersonCode: spc, NumAtCard }).then((r) => r.id);
  const send = async (id: string) => {
    const [r] = await db.select({ updatedAt: request.updatedAt }).from(request).where(eq(request.id, id));
    return submit(t.tenantId, id, client, { expectUpdatedAt: r!.updatedAt });
  };
  /** Staff post the request as SAP quotation `docNum`, as post.ts does. */
  const quote = async (docNum: number, requestId: string) => {
    const configs = await db.select().from(configuration).where(eq(configuration.requestId, requestId));
    const eventId = await db.transaction((tx) => markPosted(tx, t.tenantId, requestId, {
      company: TEST_COMPANY, docEntry: docNum, docNum, value: 6950, inputs: Object.fromEntries(configs.map((c) => [c.id, inputsOf(c)])), salesPersonCode: 5,
    }, admin.userId));
    notifyInBackground(t.tenantId, eventId);
  };
  /** A request of the company sent and posted as SAP quotation `docNum`, standing on `status`. */
  const posted = async (docNum: number, status: RequestStatus = "quoted") => {
    const id = await portalDraft(5);
    await send(id);
    await quote(docNum, id);
    if (status !== "quoted") await db.update(request).set({ status }).where(eq(request.id, id));
    await notificationsSettled();
    return id;
  };
  /** A user's bell at this tenant, newest first, once every notification in flight has landed. */
  const bell = async (u: { userId: string; cookie: string }) => {
    await notificationsSettled();
    return [owner, admin, rep].some((x) => x.userId === u.userId)
      ? call(notificationsRouter.list, undefined, { context: { headers: tenantHeaders(t.slug, u.cookie) } })
      : call(portalNotifications.list, undefined, { context: { headers: tenantHeaders(t.slug, u.cookie) } });
  };
  const as = (u: { cookie: string }) => ({ context: { headers: tenantHeaders(t.slug, u.cookie) } });
  return {
    ...t, owner, admin, rep, buyer, colleague, viewer, company, model: model!, client, staff,
    portalDraft, send, posted, quote, bell, as, seats: [buyer, colleague, viewer],
  };
}
type S = Awaited<ReturnType<typeof setup>>;
const staffOf = (s: S) => [s.owner, s.admin, s.rep];

describe("staff: by the quotation's sales employee", () => {
  test("a submit tells the quotation's sales employee, else all staff", async () => {
    const s = await setup();
    // Sales employee 5 is rep's: rep alone hears it.
    const mine = await s.portalDraft(5, "PO-8812");
    let m = await mark();
    await s.send(mine);
    let to = await mailSince(m);
    expect(to(s.rep.email).map((x) => x.subject)).toEqual(["New quotation request from Kunde GmbH"]);
    // Internal mail is Confire's own, from notify@, linking to the quotation.
    expect(to(s.rep.email)[0]).toMatchObject({ from: `"Confire" <notify@${mailDomain}>` });
    // a request opens on its own page, in both apps
    expect(to(s.rep.email)[0]!.text).toContain(`/Requests/${mine}`);
    expect([s.owner, s.admin].flatMap((u) => to(u.email))).toHaveLength(0);
    expect(await s.bell(s.rep)).toMatchObject([{
      type: "quotation.moved", path: `/Requests/${mine}`, read: false,
      params: { companyName: "Kunde GmbH", actorName: s.buyer.email, quotationNum: null, reference: "PO-8812" },
    }]);
    expect(await s.bell(s.owner)).toHaveLength(0);
    // The timeline says who was mailed.
    const [ev] = await db.select().from(quotationEvent).where(and(eq(quotationEvent.requestId, mine), eq(quotationEvent.kind, "submitted")));
    expect(ev).toMatchObject({ mailedTo: [s.rep.email], mailError: null });

    // Sales employee 9 is nobody's, and none at all is nobody's: every staff member.
    for (const spc of [9, undefined]) {
      const id = await s.portalDraft(spc);
      m = await mark();
      await s.send(id);
      to = await mailSince(m);
      expect(staffOf(s).map((u) => to(u.email).length)).toEqual([1, 1, 1]);
    }
    expect(await s.bell(s.owner)).toHaveLength(2);
  });

  test("only staff with Read on Quotations hear of one: the sales employee's, else every reader", async () => {
    const s = await setup();
    await storePreset(s.tenantId, "member", { fallback: "read", levels: { ...DEFAULT_PRESETS.member.levels, Quotations: "none" } });
    // Sales employee 5 is rep's, but rep may not read Quotations: the readers hear of it instead.
    const id = await s.portalDraft(5);
    const m = await mark();
    await s.send(id);
    const to = await mailSince(m);
    expect(staffOf(s).map((u) => to(u.email).length)).toEqual([1, 1, 0]);
    expect(await s.bell(s.rep)).toHaveLength(0);
  });

  test("a draft tells nobody; a withdraw tells nobody; a sales employee who has left counts as none", async () => {
    const s = await setup();
    const id = await s.portalDraft(5);
    let m = await mark();
    await addComment(s.tenantId, { requestId: id }, s.client, "Hm", false);
    await addFile(s.tenantId, { requestId: id }, s.client, { name: "a.pdf", mime: "application/pdf", data: Buffer.from("%PDF") }, false);
    let to = await mailSince(m);
    expect(staffOf(s).flatMap((u) => to(u.email))).toHaveLength(0);

    await s.send(id);
    m = await mark();
    await withdraw(s.tenantId, id, s.client);
    to = await mailSince(m);
    expect(staffOf(s).flatMap((u) => to(u.email))).toHaveLength(0);
    expect(await s.bell(s.rep)).toMatchObject([{ type: "quotation.moved" }]);

    // Sent again; then a comment and a file reach rep alone.
    await s.send(id);
    m = await mark();
    await addComment(s.tenantId, { requestId: id }, s.client, "Any news?", false);
    await addFile(s.tenantId, { requestId: id }, s.client, { name: "Zeichnung ü.pdf", mime: "application/pdf", data: Buffer.from("%PDF") }, false);
    to = await mailSince(m);
    expect(to(s.rep.email).map((x) => x.subject).toSorted()).toEqual([
      `${s.buyer.email} (Kunde GmbH) added a file to ${DRAFT}`,
      `${s.buyer.email} (Kunde GmbH) commented on ${DRAFT}`,
    ]);
    expect(to(s.rep.email).find((x) => x.subject.includes("commented"))!.text).toContain("Any news?");
    // Two notifications in flight at once: the bell's order is whichever landed first.
    expect((await s.bell(s.rep)).slice(0, 2).toSorted((x, y) => x.type.localeCompare(y.type))).toMatchObject([
      { type: "quotation.comment", params: { note: "Any news?" } },
      { type: "quotation.file", params: { fileName: "Zeichnung ü.pdf" } },
    ]);
    expect([s.owner, s.admin].flatMap((u) => to(u.email))).toHaveLength(0);

    // rep leaves the supplier: the quotation falls back to everyone, never silent.
    await db.delete(member).where(and(eq(member.organizationId, s.tenantId), eq(member.userId, s.rep.userId)));
    expect((await salesStaff(s.tenantId, 5)).map((p) => p.userId).toSorted()).toEqual([s.owner.userId, s.admin.userId].toSorted());
    m = await mark();
    await addComment(s.tenantId, { requestId: id }, s.client, "Hello?", false);
    to = await mailSince(m);
    expect([s.owner, s.admin, s.rep].map((u) => to(u.email).length)).toEqual([1, 1, 0]);
  });

  test("each staff member's own switches", async () => {
    const s = await setup();
    await call(notificationsRouter.setPreference, { type: "quotation.moved", channel: "bell", enabled: false }, s.as(s.owner));
    for (const channel of ["bell", "mail"] as const) {
      await call(notificationsRouter.setPreference, { type: "quotation.moved", channel, enabled: false }, s.as(s.admin));
    }
    const id = await s.portalDraft();
    const m = await mark();
    await s.send(id);
    const to = await mailSince(m);
    expect(staffOf(s).map((u) => to(u.email).length)).toEqual([1, 0, 1]);
    expect((await Promise.all(staffOf(s).map(s.bell))).map((b) => b.length)).toEqual([0, 0, 1]);
  });

  test("answers: an accept and a decline tell the sales employee", async () => {
    const s = await setup();
    const a = await s.posted(700);
    let m = await mark();
    await answer(s.tenantId, a, "accepted", s.client);
    let to = await mailSince(m);
    expect(to(s.rep.email).map((x) => x.subject)).toEqual(["Kunde GmbH accepted Quotation 700"]);
    expect((await s.bell(s.rep))[0]).toMatchObject({ type: "quotation.moved", params: { step: "accepted", quotationNum: 700 } });
    expect([s.owner, s.admin].flatMap((u) => to(u.email))).toHaveLength(0);

    const b = await s.posted(701);
    m = await mark();
    await answer(s.tenantId, b, "declined", s.client, "Too dear");
    to = await mailSince(m);
    expect(to(s.rep.email).map((x) => x.subject)).toEqual(["Kunde GmbH declined Quotation 701"]);
    expect(to(s.rep.email)[0]!.text).toContain("Too dear");
  });

  test("a reclamation tells the sales employee", async () => {
    const s = await setup();
    await db.update(sapConnection).set({ beas: true }).where(eq(sapConnection.tenantId, s.tenantId));
    const id = await s.posted(710, "delivered");
    const m = await mark();
    await enterFixed(s.tenantId, id, "reclamation",
      { entity: "Reclamation", docEntry: 3, docNum: 33, docDate: "2026-12-01", company: TEST_COMPANY }, null);
    const to = await mailSince(m);
    expect(to(s.rep.email).map((x) => x.subject)).toEqual(["Reclamation 33 on Quotation 710"]);
    expect((await s.bell(s.rep))[0]).toMatchObject({ type: "reclamation.opened", params: { entity: "Reclamation", docNum: 33 } });
    expect(s.seats.flatMap((u) => to(u.email))).toHaveLength(0);
  });
});

describe("client: the company's seats", () => {
  test("a posted request reaches the portal company", async () => {
    const s = await setup();
    const other = await makePortalUser();
    await makePortalSeat(s.tenantId, other.userId, "buyer", "Other GmbH");
    const id = await s.portalDraft(5);
    await s.send(id);
    const m = await mark();
    await s.quote(501, id);
    const to = await mailSince(m);
    for (const u of s.seats) {
      expect(to(u.email).map((x) => x.subject)).toEqual(["Quotation 501 is ready"]);
      expect((await s.bell(u))[0]).toMatchObject({ type: "quotation.client.quoted", path: `/Requests/${id}`, params: { quotationNum: 501 } });
    }
    // Client mail: the supplier's name, Confire's domain, the request's portal page, its value.
    expect(to(s.buyer.email)[0]).toMatchObject({ from: `"${s.slug}" <${s.slug}@${mailDomain}>` });
    expect(to(s.buyer.email)[0]!.text).toContain(`/Requests/${id}`);
    expect(to(s.buyer.email)[0]!.text).toContain("6,950.00");
    expect(to(s.buyer.email)[0]).not.toHaveProperty("replyTo"); // no-reply notification mail
    expect(to(other.email)).toHaveLength(0);
    // Staff made it: no staff notification.
    expect(staffOf(s).flatMap((u) => to(u.email))).toHaveLength(0);
  });

  test("a request: staff's decline and comments reach the seats; internal notes never", async () => {
    const s = await setup();
    const id = await s.portalDraft(5);
    await s.send(id);
    let m = await mark();
    await addComment(s.tenantId, { requestId: id }, s.staff(s.admin), "Check the margin", true);
    await addComment(s.tenantId, { requestId: id }, s.staff(s.admin), "Steel is late this month", false);
    let to = await mailSince(m);
    for (const u of s.seats) expect(to(u.email).map((x) => x.subject)).toEqual([`${s.admin.email} commented on ${DRAFT}`]);
    expect(to(s.buyer.email)[0]!.text).toContain("Steel is late this month");
    expect(JSON.stringify(await s.bell(s.buyer))).not.toContain("margin");
    // The actor is never told of their own event.
    expect(to(s.admin.email)).toHaveLength(0);

    m = await mark();
    await decline(s.tenantId, id, s.staff(s.admin), "Lost to a competitor");
    to = await mailSince(m);
    expect(to(s.buyer.email).map((x) => x.subject)).toEqual([`${DRAFT} was declined`]);
    expect((await s.bell(s.buyer))[0]).toMatchObject({ type: "quotation.client.moved", params: { step: "declined" } });
  });

  test("a company with no SAP language is mailed in Spanish; staff in their saved language, English with none", async () => {
    const s = await setup();
    await db.update(portalCompany).set({ languageCode: null })
      .where(and(eq(portalCompany.tenantId, s.tenantId), eq(portalCompany.cardCode, s.company.cardCode)));
    await db.update(user).set({ preferences: { language: "eu" } }).where(eq(user.id, s.rep.userId));
    const id = await s.portalDraft(5);
    let m = await mark();
    await s.send(id);
    let to = await mailSince(m);
    expect(to(s.rep.email)[0]!.subject).toBe("Eskaera berria: Kunde GmbH");
    expect(to(s.rep.email)[0]!.text).toContain("Ireki eskaintza");

    m = await mark();
    await decline(s.tenantId, id, s.staff(s.admin), "No lo fabricamos");
    to = await mailSince(m);
    expect(to(s.buyer.email)[0]!.subject).toBe(`Oferta rechazada: ${quotationLabel(null, new Date(), "es")}`);
  });

  test("client mail is in the company's SAP language; staff mail stays English", async () => {
    const s = await setup();
    await db.update(portalCompany).set({ languageCode: 23 })
      .where(and(eq(portalCompany.tenantId, s.tenantId), eq(portalCompany.cardCode, s.company.cardCode)));
    const id = await s.portalDraft(5);
    let m = await mark();
    await s.send(id);
    let to = await mailSince(m);
    expect(to(s.rep.email)[0]!.subject).toBe("New quotation request from Kunde GmbH");

    m = await mark();
    await decline(s.tenantId, id, s.staff(s.admin), "No lo fabricamos");
    to = await mailSince(m);
    expect(to(s.buyer.email)[0]!.subject).toBe(`Oferta rechazada: ${quotationLabel(null, new Date(), "es")}`);
    expect(to(s.buyer.email)[0]!.text).toContain("Abrir la oferta");
  });

  test("the quote's mail lists what changed since the customer's submit", async () => {
    const s = await setup();
    const id = await s.portalDraft(5);
    const { configId } = await makeConfiguration(s.tenantId, s.model.id, { requestId: id, entries: { material: "steel" } });
    await s.send(id);
    const edit = (entries: Record<string, string>) =>
      db.update(configuration).set({ entries }).where(eq(configuration.id, configId));

    await edit({ material: "alu" });
    const m = await mark();
    await s.quote(801, id);
    const to = await mailSince(m);
    expect(to(s.buyer.email)[0]!.text).toContain("Material: steel → alu");
  });

  test("a document on a posted request notifies its customer", async () => {
    const s = await setup();
    const id = await s.posted(900);
    const m = await mark();
    await enterFixed(s.tenantId, id, "ordered",
      { entity: "Orders", docEntry: 610, docNum: 610, docDate: "2026-11-01", company: TEST_COMPANY }, null);
    const to = await mailSince(m);
    expect(to(s.buyer.email).map((x) => x.subject)).toEqual(["Order 610 for Quotation 900"]);
    for (const u of s.seats) expect(to(u.email)).toHaveLength(1);
    expect(staffOf(s).flatMap((u) => to(u.email))).toHaveLength(0);
    expect((await s.bell(s.viewer))[0]).toMatchObject({ type: "quotation.client.order", params: { entity: "Orders", docNum: 610, quotationNum: 900 } });
  });

  test("without the Portal license no client hears anything; staff still do", async () => {
    const s = await setup();
    await setTestLicense(s.tenantId, { portalSince: null });
    const id = await s.posted(950);
    const m = await mark();
    await addComment(s.tenantId, { requestId: id }, s.staff(s.admin), "Hi", false);
    await answer(s.tenantId, id, "accepted", s.client);
    const to = await mailSince(m);
    expect(s.seats.flatMap((u) => to(u.email))).toHaveLength(0);
    expect(to(s.rep.email)).toHaveLength(1);
  });
});

describe("the bell", () => {
  test("own rows, the path's tenant, the caller's side of the catalog", async () => {
    const s = await setup();
    const id = await s.portalDraft(5);
    await s.send(id);
    const [row] = await s.bell(s.rep);

    // Another user's id is a silent no-op, both ways.
    await call(notificationsRouter.markRead, { ids: [row!.id] }, s.as(s.admin));
    await call(notificationsRouter.dismiss, { id: row!.id }, s.as(s.admin));
    expect(await s.bell(s.rep)).toMatchObject([{ id: row!.id, read: false }]);
    expect(await call(notificationsRouter.unreadCount, undefined, s.as(s.rep))).toEqual({ count: 1 });
    // A customer is refused the staff router outright (the membership join), whatever x-tenant says.
    expect(await codeOf(call(notificationsRouter.list, undefined, s.as(s.buyer)))).toBe("FORBIDDEN");

    // The same person at another workspace sees that workspace's rows only.
    const other = await makeTenant();
    await db.insert(member).values({ id: crypto.randomUUID(), organizationId: other.tenantId, userId: s.rep.userId, role: "member", createdAt: new Date() });
    const there = { context: { headers: tenantHeaders(other.slug, s.rep.cookie) } };
    expect(await call(notificationsRouter.list, undefined, there)).toHaveLength(0);

    // Read, then gone.
    await call(notificationsRouter.markRead, {}, s.as(s.rep));
    expect(await s.bell(s.rep)).toMatchObject([{ id: row!.id, read: true }]);
    await call(notificationsRouter.dismiss, { id: row!.id }, s.as(s.rep));
    expect(await s.bell(s.rep)).toHaveLength(0);

    // Each side lists its own types, all on by default, and refuses the other side's.
    const staffSettings = await call(notificationsRouter.settings, undefined, s.as(s.rep));
    expect(staffSettings.map((t) => t.id)).toEqual(NOTIFICATION_TYPES.filter((t) => t.audience === "staff").map((t) => t.id));
    expect(staffSettings.map((t) => t.id)).not.toContain("request.assigned");
    expect(staffSettings.every((t) => t.bell && t.mail)).toBe(true);
    expect([...new Set(staffSettings.map((t) => t.group))]).toEqual(["portal", "documents", "workspace"]);
    const clientType = "quotation.client.quoted";
    expect(await codeOf(call(notificationsRouter.setPreference, { type: clientType, channel: "mail", enabled: false }, s.as(s.rep)))).toBe("BAD_REQUEST");
    expect(await codeOf(call(portalNotifications.setPreference, { type: "quotation.moved", channel: "mail", enabled: false }, s.as(s.buyer)))).toBe("BAD_REQUEST");
    await call(portalNotifications.setPreference, { type: clientType, channel: "mail", enabled: false }, s.as(s.buyer));
    await call(portalNotifications.setPreference, { type: clientType, channel: "mail", enabled: false }, s.as(s.buyer));
    const quoted = () => call(portalNotifications.settings, undefined, s.as(s.buyer)).then((r) => r.find((t) => t.id === clientType));
    expect(await quoted()).toEqual({ id: clientType, group: "portal", bell: true, mail: false });
    await call(portalNotifications.setPreference, { type: clientType, channel: "mail", enabled: true }, s.as(s.buyer));
    expect(await quoted()).toMatchObject({ bell: true, mail: true });
  });
});
