import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, configModel, documentMail, quotation, quotationFile, request } from "@confire/db";
import type { B1EntitySchema } from "@confire/b1";
import { router } from "../orpc/router.ts";
import { portalRouter } from "../portal/orpc/router.ts";
import { encryptSecret } from "../platform/crypto.ts";
import { documentOutbox, recipientsOf } from "./document-mail.ts";
import { devOutbox } from "../platform/mail/mailer.ts";
import { notificationsSettled } from "../notifications/notify.ts";
import { call, makePortalSeat, makePortalUser, makeTenant, makeUser, seedCache, tenantHeaders, TEST_MODEL } from "../../test/harness.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// Document mail (spec docs/superpowers/specs/2026-11-06-document-mail-design.md): whom a posted
// document goes to (§5.4), and the one post's three channels (§5.5) — the document mail from the
// tenant's mailbox (documentOutbox: tests never reach Microsoft), the timeline entry of the quotation the
// document descends from with the PDF as sent, and the portal client's notification.

describe("recipientsOf", () => {
  const bp = {
    EmailAddress: "general@kunde.example",
    LanguageCode: 23,
    ContactEmployees: [
      { InternalCode: 878, Name: "FACTURAS", E_Mail: "facturaprov@agui.com", Active: "tYES" },
      { InternalCode: 879, Name: "Old", E_Mail: "old@kunde.example", Active: "tNO" },
      { InternalCode: 880, Name: "No mail", E_Mail: null, Active: "tYES" },
      { InternalCode: 881, Name: "Several", E_Mail: "a@kunde.example; b@kunde.example, not-an-address", Active: "Y" },
    ],
  };
  test("the document's contact, when active and with an email", () => {
    expect(recipientsOf({ ContactPersonCode: 878 }, bp)).toEqual({ to: ["facturaprov@agui.com"], lang: "es" });
  });
  test("an inactive contact, or one without an email, falls back to the BP's address", () => {
    expect(recipientsOf({ ContactPersonCode: 879 }, bp).to).toEqual(["general@kunde.example"]);
    expect(recipientsOf({ ContactPersonCode: 880 }, bp).to).toEqual(["general@kunde.example"]);
  });
  test("several addresses split on ; and , with junk dropped; a $crossjoin's `Y` is active", () => {
    expect(recipientsOf({ ContactPersonCode: 881 }, bp).to).toEqual(["a@kunde.example", "b@kunde.example"]);
  });
  test("no contact (0) is the BP's address; nothing anywhere is none", () => {
    expect(recipientsOf({ ContactPersonCode: 0 }, bp).to).toEqual(["general@kunde.example"]);
    expect(recipientsOf({ ContactPersonCode: 0 }, { ...bp, EmailAddress: null })).toEqual({ to: [], lang: "es" });
    expect(recipientsOf({}, { EmailAddress: "x@y.example", LanguageCode: 3 })).toEqual({ to: ["x@y.example"], lang: "en" });
  });
});

let agent: MockAgent;
beforeAll(() => { agent = startMockAgent({}); });
const SCHEMA = {
  name: "Quotations", label: "Sales Quotations", keys: ["DocEntry"], fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }],
} as unknown as B1EntitySchema;
afterAll(() => agent.stop());

/** What went out since `before` (by identity: both outboxes keep the last 50). */
const since = <T,>(box: T[], before: Set<T>) => box.filter((m) => !before.has(m));

async function setup({ email = "ap@kunde.example" as string | null } = {}) {
  agent.pldLayouts.clear();
  const t = await makeTenant();
  await connectTenant(t.tenantId, agent);
  await seedCache(t.tenantId, "schema", "Quotations", SCHEMA);
  const admin = await makeUser("admin", t.tenantId);
  const buyer = await makePortalUser();
  const company = await makePortalSeat(t.tenantId, buyer.userId, "buyer");
  // The customer as SAP has it: no contact on the documents the mock posts, so its general address.
  (agent.store.BusinessPartners ??= []).push({ CardCode: company.cardCode, EmailAddress: email, LanguageCode: 23, ContactEmployees: [] });
  // The configured line's part (U_CF_ItemCode) is a SAP item, so copying its quotation has no part to make first.
  (agent.store.Items ??= []).push({ ItemCode: "CABLE", ItemName: "Cable", "@odata.etag": 'W/"c"' });
  const [model] = await db.insert(configModel)
    .values({ tenantId: t.tenantId, name: TEST_MODEL.name, definition: TEST_MODEL, portal: true, portalPricing: "request" })
    .returning();
  const staff = { context: { headers: tenantHeaders(t.slug, admin.cookie) } };
  const client = { context: { headers: tenantHeaders(t.slug, buyer.cookie) } };
  const connect = () => db.insert(documentMail).values({
    tenantId: t.tenantId, account: "sales@supplier.example", refreshToken: encryptSecret("refresh"), connectedBy: admin.userId, connectedAt: new Date(),
  });
  /** Staff post a customer's request from the create form it fills, a configured line's part code typed in (the
   *  form sends its configuration the lines as they now are, as the page does). */
  const post = async (requestId: string, notify?: boolean) => {
    const [row] = await db.select().from(request).where(eq(request.id, requestId));
    const lines = row!.lines.map((l) => (l.U_CF_Config ? { ...l, U_CF_ItemCode: "CABLE" } : l));
    for (const cid of new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : []))))
      await call(router.configs.calculate, { id: cid, lines: lines.filter((l) => l.U_CF_Config === cid) }, staff);
    return call(router.quotations.post, { commandId: crypto.randomUUID(), header: row!.header, lines, requestId, notify }, staff);
  };
  /** A customer's request with a configured line, sent from the portal and posted by staff: the quotation's id and
   *  the post. */
  const quoted = async (notify?: boolean) => {
    const { id } = await call(portalRouter.requests.create, undefined, client);
    const at = async () => new Date((await call(portalRouter.requests.get, { id }, client)).updatedAt);
    const { configId } = await call(portalRouter.requests.configure, { id, expectUpdatedAt: await at(), modelId: model!.id }, client);
    await call(portalRouter.blocks.calculate, { id: configId, set: { material: "steel" } }, client);
    await call(portalRouter.requests.submit, { id, expectUpdatedAt: await at() }, client);
    const posted = await post(id, notify);
    return { id: posted.id, configId, posted };
  };
  const copy = (sourceEntity: string, targetEntity: string, docEntry: number, notify?: boolean) =>
    call(router.entities.copy, { sourceEntity, targetEntity, docEntries: [docEntry], notify }, staff);
  const timeline = async (id: string, side: "staff" | "client") => {
    await notificationsSettled();
    return side === "staff"
      ? (await call(router.quotations.timeline.list, { id }, staff)).events
      : (await call(portalRouter.quotations.timeline.list,
        { docEntry: (await db.select().from(quotation).where(eq(quotation.id, id)))[0]!.b1DocEntry! }, client)).events;
  };
  const bell = async (who: "admin" | "buyer") => {
    await notificationsSettled();
    return who === "admin" ? call(router.notifications.list, undefined, staff) : call(portalRouter.notifications.list, undefined, client);
  };
  const step = async (id: string) => (await db.select({ step: quotation.step }).from(quotation).where(eq(quotation.id, id)))[0]!.step;
  return { ...t, admin, buyer, company, model: model!, staff, connect, post, quoted, copy, timeline, bell, step };
}

const mark = async () => {
  await notificationsSettled();
  return { docs: new Set(documentOutbox), mails: new Set(devOutbox) };
};

describe("document mail", () => {
  test("the switch off sends nothing and writes nothing", async () => {
    const s = await setup();
    await s.connect();
    const m = await mark();
    const { id, posted } = await s.quoted();
    expect(posted.mail).toBeNull();
    await notificationsSettled();
    expect(since(documentOutbox, m.docs)).toHaveLength(0);
    expect((await s.timeline(id, "staff")).some((e) => e.kind === "document_sent")).toBe(false);
  });

  test("an invoice copied under a portal quotation: the document mail, the PDF on both timelines, the client's bell", async () => {
    const s = await setup();
    const { id, posted } = await s.quoted();
    const order = await s.copy("Quotations", "Orders", posted.docEntry);
    await s.connect();
    const m = await mark();

    const invoice = await s.copy("Orders", "Invoices", order.docEntry, true);
    // Read during the request, so the toast can say it.
    expect(invoice.mail).toEqual({ to: ["ap@kunde.example"] });
    await notificationsSettled();

    // 1. From the tenant's mailbox, to SAP's address, the PDF attached, in the customer's language.
    const [letter, ...more] = since(documentOutbox, m.docs);
    expect(more).toHaveLength(0);
    expect(letter).toMatchObject({
      tenantId: s.tenantId, from: "sales@supplier.example", to: ["ap@kunde.example"],
      subject: `${s.slug} — Factura ${invoice.docNum}`, attachment: { name: `Factura ${invoice.docNum}.pdf` },
    });
    expect(letter!.html).toContain(`Le adjuntamos nuestra factura ${invoice.docNum}`);

    // 2. On the timeline: which document, to whom, the PDF as sent — on the portal's too.
    const sent = (await s.timeline(id, "staff")).find((e) => e.kind === "document_sent");
    expect(sent).toMatchObject({
      actorSide: "internal", visibility: "external",
      payload: { entity: "Invoices", docEntry: invoice.docEntry, docNum: invoice.docNum, company: "SBODEMO", to: ["ap@kunde.example"] },
    });
    const fileId = (sent!.payload as { fileId: string }).fileId;
    const [file] = await db.select().from(quotationFile).where(and(eq(quotationFile.id, fileId), eq(quotationFile.quotationId, id)));
    expect(file).toMatchObject({ mime: "application/pdf", visibility: "external", name: `Factura ${invoice.docNum}.pdf` });
    expect(file!.data.toString()).toStartWith("%PDF-1.4\nInvoices:");
    expect((await s.timeline(id, "client")).find((e) => e.kind === "document_sent")?.payload).toMatchObject({ fileId, to: ["ap@kunde.example"] });

    // 3. The client's bell and Confire's mail for the step the invoice is (the quotation is invoiced now),
    // by their own switches: no attachment, a link to the quotation, in the company's stored language
    // (unset here, so English) — not the letter's. Once: the mail itself tells nobody.
    expect((await s.bell("buyer")).slice(0, 2)).toMatchObject([
      { type: "quotation.client.invoice", path: `/Quotations/${posted.docEntry}`, params: { docNum: invoice.docNum } },
      { type: "quotation.client.order", params: { docNum: order.docNum } },
    ]);
    expect(await s.step(id)).toBe("invoiced");
    const notice = since(devOutbox, m.mails).filter((x) => x.to === s.buyer.email);
    expect(notice.map((x) => x.subject)).toEqual([`Invoice ${invoice.docNum} for Quotation ${posted.docNum}`]);
    expect(notice[0]!.text).toContain(`/Quotations/${posted.docEntry}`);
  });

  test("a client's request quoted with notify on: Confire's quoted notice only, never the tenant's mailbox", async () => {
    const s = await setup();
    await s.connect();
    const m = await mark();
    const { id, posted } = await s.quoted(true);
    expect(posted.mail).toBeNull();
    await notificationsSettled();
    expect(since(documentOutbox, m.docs)).toHaveLength(0);
    expect((await s.timeline(id, "staff")).some((e) => e.kind === "document_sent")).toBe(false);
    expect((await s.bell("buyer")).map((n) => n.type)).toEqual(["quotation.client.quoted"]);
  });

  test("a staff quotation goes from the tenant's mailbox; an order off it moves it on", async () => {
    const s = await setup();
    await s.connect();
    const m = await mark();
    const line = { ItemCode: "CFG", Quantity: 1, U_CF_ItemCode: "CABLE" };
    const { configId } = await call(router.configs.create, { modelId: s.model.id, lines: [line] }, s.staff);
    await call(router.configs.calculate, { id: configId, set: { material: "steel" } }, s.staff);
    const posted = await call(router.quotations.post, {
      commandId: crypto.randomUUID(), header: { CardCode: s.company.cardCode }, lines: [{ ...line, U_CF_Config: configId }], notify: true,
    }, s.staff);
    const id = posted.id;
    expect(posted.mail).toEqual({ to: ["ap@kunde.example"] });
    await notificationsSettled();
    expect(since(documentOutbox, m.docs).map((x) => x.subject)).toEqual([`${s.slug} — Oferta ${posted.docNum}`]);
    // The quotation itself is the document: its PDF lands on its own timeline.
    expect((await s.timeline(id, "staff")).find((e) => e.kind === "document_sent")?.payload)
      .toMatchObject({ entity: "Quotations", docEntry: posted.docEntry, to: ["ap@kunde.example"] });

    // An order off its quotation moves it on as it would a customer's: the step, and the move's event naming
    // the order and who made it — mailed or not.
    const order = await s.copy("Quotations", "Orders", posted.docEntry);
    const ordered = (await s.timeline(id, "staff")).find((e) => e.kind === "moved" && (e.payload as { to: string }).to === "ordered");
    expect(ordered).toMatchObject({ actorSide: "internal", payload: { by: "sap", entity: "Orders", docEntry: order.docEntry, docNum: order.docNum } });
    expect(ordered!.actorName).not.toBeNull();
    expect(await s.step(id)).toBe("ordered");
    // Once quoted, its configuration is locked.
    expect(await call(router.configs.calculate, { id: configId, set: { material: "copper" } }, s.staff).catch((e) => e.code)).toBe("CONFLICT");
  });

  test("a SAP-made quotation an order is copied from gets its side, and the order lands on its timeline", async () => {
    const s = await setup();
    // Posted by Confire, then forgotten by it: as a quotation made in the SAP client would be.
    const { id, posted } = await s.quoted();
    await db.delete(quotation).where(eq(quotation.id, id));
    await s.connect();
    const order = await s.copy("Quotations", "Orders", posted.docEntry, true);
    expect(order.mail).toEqual({ to: ["ap@kunde.example"] });
    await notificationsSettled();
    const [side] = await db.select().from(quotation).where(and(eq(quotation.tenantId, s.tenantId), eq(quotation.b1DocEntry, posted.docEntry)));
    expect(side).toMatchObject({ step: "ordered", fromPortal: false, cardCode: s.company.cardCode });
    expect((await s.timeline(side!.id, "staff")).find((e) => e.kind === "document_sent")?.payload)
      .toMatchObject({ entity: "Orders", docEntry: order.docEntry, to: ["ap@kunde.example"] });
  });

  test("a quotation created on its SAP page with notify on lands on its own side's timeline", async () => {
    const s = await setup();
    await s.connect();
    const { row, mail } = await call(router.entities.create, {
      entity: "Quotations", notify: true,
      data: { CardCode: s.company.cardCode, DocumentLines: [{ ItemCode: "CABLE", Quantity: 1, UnitPrice: 5 }] },
    }, s.staff);
    expect(mail).toEqual({ to: ["ap@kunde.example"] });
    await notificationsSettled();
    const [side] = await db.select().from(quotation).where(and(eq(quotation.tenantId, s.tenantId), eq(quotation.b1DocEntry, Number(row.DocEntry))));
    expect(side).toMatchObject({ step: "quoted", cardCode: s.company.cardCode });
    expect((await s.timeline(side!.id, "staff")).find((e) => e.kind === "document_sent")?.payload)
      .toMatchObject({ entity: "Quotations", docEntry: Number(row.DocEntry), to: ["ap@kunde.example"] });
  });

  test("no email in SAP: said at once, and the quotation side still runs — the reason for staff only", async () => {
    const s = await setup({ email: null });
    const { id, posted } = await s.quoted();
    await s.connect();
    const m = await mark();
    const order = await s.copy("Quotations", "Orders", posted.docEntry, true);
    expect(order.mail).toEqual({ skipped: "NO_EMAIL" });
    await notificationsSettled();
    expect(since(documentOutbox, m.docs)).toHaveLength(0);
    expect((await s.timeline(id, "staff")).find((e) => e.kind === "document_sent")?.payload).toMatchObject({ to: [], error: "NO_EMAIL" });
    expect((await s.timeline(id, "client")).find((e) => e.kind === "document_sent")?.payload).not.toHaveProperty("error");
    expect((await s.bell("buyer"))[0]).toMatchObject({ type: "quotation.client.order" });
    // Not a failure: the toast said it.
    expect((await s.bell("admin")).some((n) => n.type === "document.mail_failed")).toBe(false);
  });

  test("a failing print writes no document event and tells the poster", async () => {
    const s = await setup();
    const { id, posted } = await s.quoted();
    await s.connect();
    agent.defaultLayouts.RDR2 = "RDR20009";
    agent.pldLayouts.add("RDR20009");
    const m = await mark();
    try {
      const order = await s.copy("Quotations", "Orders", posted.docEntry, true);
      expect(order.mail).toEqual({ to: ["ap@kunde.example"] });
      await notificationsSettled();
      expect(since(documentOutbox, m.docs)).toHaveLength(0);
      expect((await s.timeline(id, "staff")).some((e) => e.kind === "document_sent")).toBe(false);
      // The order itself still moved the quotation on, and the client heard of that once.
      expect((await s.bell("buyer")).filter((n) => n.type === "quotation.client.order")).toHaveLength(1);
      const [failed] = await s.bell("admin");
      expect(failed).toMatchObject({
        type: "document.mail_failed", path: `/Orders/${order.docEntry}`,
        params: { entity: "Orders", docNum: String(order.docNum), cardCode: s.company.cardCode },
      });
      expect(String(failed!.params.note)).toContain("RDR20009");
      expect(since(devOutbox, m.mails).filter((x) => x.to === s.admin.email).map((x) => x.subject))
        .toEqual([`Order ${order.docNum} was not emailed`]);
    } finally {
      delete agent.defaultLayouts.RDR2;
    }
  });

  test("create refuses notify for a document that is not printable", async () => {
    const s = await setup();
    await expect(call(router.entities.create, { entity: "BusinessPartners", data: { CardName: "X" }, notify: true }, s.staff))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
