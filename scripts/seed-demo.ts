/**
 * The demo workspace the marketing site's product snapshots are captured from (spec 2026-11-11 §9):
 * "Norvia Conveyors", quoting conveyors to "Nordic Handling AS". Every name and figure is invented
 * and illustrative. Never tenant hera, never a real company's SAP.
 *
 *   bun run seed:demo     (under scripts/test-preload.ts: it never sends mail or reaches Graph or Anthropic)
 *
 * Writes apps/site/scripts/.demo.json (gitignored) for apps/site/scripts/snapshots.ts. Idempotent:
 * re-running keeps what exists, prints the same ids, and refills the cached price list so nothing
 * reads as stale on the day of a capture.
 *
 * The SAP connection points at an agent that answers nothing: every Postgres-side page renders from
 * the cache, and the capture script answers the live SAP reads it needs with fixtures.
 */
import { and, eq } from "drizzle-orm";
import { call } from "@orpc/server";
import {
  assistantReport, assistantSettings, assistantThread, configModel, configuration, db, licenseGrant, organization, pool,
  portalCompany, sapConnection, user as userTable,
} from "@confire/db";
import { itemsTable, type ModelDef } from "@confire/config-engine";
import { auth } from "../apps/server/src/platform/auth.ts";
import { encryptSecret } from "../apps/server/src/platform/crypto.ts";
import { fill, put } from "../apps/server/src/sap/sap-cache.ts";
import { addPortalMember } from "../apps/server/src/portal/members.ts";
import { addComment, addFile, enterFixed, listFieldsOf } from "../apps/server/src/lifecycle/lifecycle.ts";
import { appendMessages, newThread } from "../apps/server/src/assistant/threads.ts";
import { notificationsSettled } from "../apps/server/src/notifications/notify.ts";
import { router } from "../apps/server/src/orpc/router.ts";
import { portalRouter } from "../apps/server/src/portal/orpc/router.ts";
import { TENANT_HEADER } from "../apps/server/src/platform/tenant.ts";

const SLUG = "demo-conveyors";
const COMPANY_DB = "DEMO";
const CUSTOMER = { cardCode: "C10482", cardName: "Nordic Handling AS" };
const STAFF = { email: "ana.ruiz@norvia-conveyors.test", password: "demo12345", name: "Ana Ruiz" };
const PORTAL = { email: "erik.lund@nordic-handling.test", password: "demo12345", name: "Erik Lund" };
const OUT = new URL("../apps/site/scripts/.demo.json", import.meta.url).pathname;

const PRICES = [
  { ItemCode: "CV-1200-F", Price: 4180 }, { ItemCode: "CV-BLT-800", Price: 38.5 },
  { ItemCode: "CV-DRV-55", Price: 1395 }, { ItemCode: "CV-DRV-75", Price: 1960 }, { ItemCode: "CV-DRV-VS", Price: 2640 },
];

const opts = (values: (string | number)[], labels?: string[]) =>
  ({ kind: "options" as const, ref: { source: "manual" as const, options: values.map((value, i) => ({ value, ...(labels ? { label: labels[i] } : {}) })) } });

const MODEL: ModelDef = {
  name: "Belt conveyor CV-1200",
  parameters: [
    { key: "length", label: "Length", type: "number", ui: "input", unit: "m", mandatory: true, domain: { kind: "range", min: 2, max: 40 } },
    { key: "belt", label: "Belt width", type: "number", ui: "dropdown", unit: "mm", mandatory: true, domain: opts([500, 650, 800, 1000]) },
    { key: "motor", label: "Motor", type: "number", ui: "dropdown", unit: "kW", mandatory: true, domain: opts([4, 5.5, 7.5]) },
    { key: "drive", label: "Drive", type: "string", ui: "radio", domain: opts(["standard", "heavy", "variable"], ["Standard drive", "Heavy-duty", "Variable speed"]) },
    { key: "frame", label: "Frame", type: "string", ui: "dropdown", defaultExpr: '"stainless"', domain: opts(["painted", "stainless"], ["Painted steel", "Stainless"]),
      priceExpr: 'frame == "stainless" ? length * 42 : 0' },
  ],
  structure: {
    sections: [
      { key: "conveyor", title: "Conveyor", groups: [{ key: "size", title: "Size", params: ["length", "belt"] }, { key: "power", title: "Drive", params: ["motor", "drive"] }] },
      { key: "finish", title: "Finish", groups: [{ key: "frame_g", title: "Frame", params: ["frame"] }] },
      { key: "lines", title: "Quotation lines", groups: [{ key: "items_g", title: "", params: ["items"] }] },
    ],
  },
  computed: [],
  tables: [itemsTable()],
  constraints: [
    { kind: "expr", when: "length > 20", assert: 'drive != "standard"', message: "A belt over 20 m needs a heavy-duty or variable-speed drive." },
  ],
  bom: [
    { itemCode: '"CV-1200-F"', qty: "1" },
    { itemCode: 'drive == "heavy" ? "CV-DRV-75" : drive == "variable" ? "CV-DRV-VS" : "CV-DRV-55"', qty: "1" },
    { itemCode: '"CV-BLT-800"', qty: "length * 2 + 1" },
  ],
  routing: [
    { resource: "WELD", setupMin: "45", runMinPerUnit: "length * 6", ratePerHour: "58" },
    { resource: "ASSY", setupMin: "30", runMinPerUnit: "90", ratePerHour: "52" },
    { resource: "TEST", setupMin: "0", runMinPerUnit: "40", ratePerHour: "52" },
  ],
  pricing: { margin: 32, quoteItemCode: "CV-CFG", priceList: 1 },
  batchDefaults: [1, 4, 10],
};

/** The quotation's lines: the conveyor's parts, as the hero on confire.ai shows them. */
const ITEMS = (m: number, belt: number, kw: number) => [
  { itemcode: "CV-1200-F", itemname: `Frame ${m} m, stainless`, quantity: 1 },
  { itemcode: "CV-DRV-55", itemname: `Standard drive ${kw} kW`, quantity: 1 },
  { itemcode: "CV-BLT-800", itemname: `Belt ${belt} mm PV`, quantity: 1 },
];

const say = (what: string, name: string, made: boolean) => console.log(`${what.padEnd(8)} ${name} (${made ? "created" : "already existed"})`);

/** A verified login, created once: whoever runs the seed owns the address (seed-dev does the same). */
async function login(u: typeof STAFF): Promise<{ userId: string; cookie: string }> {
  const [found] = await db.select({ id: userTable.id }).from(userTable).where(eq(userTable.email, u.email));
  const userId = found?.id ?? (await auth.api.signUpEmail({ body: u })).user.id;
  await db.update(userTable).set({ emailVerified: true }).where(eq(userTable.id, userId));
  say("user", u.email, !found);
  const res = await auth.api.signInEmail({ body: { email: u.email, password: u.password }, returnHeaders: true });
  return { userId, cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ") };
}

const ctx = (cookie: string) => ({ context: { headers: new Headers({ [TENANT_HEADER]: SLUG, cookie }) } });

async function main(): Promise<void> {
  if ((SLUG as string) === "hera") throw new Error("never seed tenant hera");
  const staff = await login(STAFF);
  const portal = await login(PORTAL);
  const asStaff = ctx(staff.cookie), asClient = ctx(portal.cookie);

  let [org] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, SLUG));
  if (!org) {
    // No workspace without a grant (licensing spec §5.5): the seed grants its user a demo first.
    await db.insert(licenseGrant).values({ email: STAFF.email.toLowerCase(), demo: true, createdBy: "seed-demo" }).onConflictDoNothing();
    await auth.api.createOrganization({ body: { name: "Norvia Conveyors", slug: SLUG, userId: staff.userId } });
  }
  say("org", SLUG, !org);
  [org] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, SLUG));
  const tenantId = org!.id;

  // A paired agent that answers nothing (port 9 refuses at once), on the company the cache is under.
  await db.insert(sapConnection)
    .values({ tenantId, agentUrl: "http://127.0.0.1:9", secret: encryptSecret("demo"), companyDb: COMPANY_DB, status: "ok", lastOkAt: new Date() })
    .onConflictDoUpdate({ target: sapConnection.tenantId, set: { companyDb: COMPANY_DB, status: "ok", lastOkAt: new Date() } });
  await db.insert(assistantSettings).values({ tenantId, assistant: true, mcp: true })
    .onConflictDoUpdate({ target: assistantSettings.tenantId, set: { assistant: true, mcp: true } });
  // Refilled every run: a capture days later still reads a price list fetched today.
  await fill(tenantId, "price_list", "1", COMPANY_DB, (async function* () { yield PRICES; })());
  console.log(`cache    price list 1, ${PRICES.length} items`);

  // The model, through models.create so checkModel passes on it; published to the portal.
  const [found] = await db.select({ id: configModel.id }).from(configModel).where(and(eq(configModel.tenantId, tenantId), eq(configModel.name, MODEL.name)));
  const modelId = found?.id ?? (await call(router.models.create, { definition: MODEL, portal: true, portalPricing: "indicative" }, asStaff)).id;
  say("model", MODEL.name, !found);

  // A quotation has no name of its own: the seed finds each of its quotations by its configured block's.
  const byBlock = async (name: string) => (await db.select({ id: configuration.quotationId, configId: configuration.id })
    .from(configuration).where(and(eq(configuration.tenantId, tenantId), eq(configuration.name, name))).limit(1))[0];

  // The staff draft a customer's email filled: a spare drive and the configured conveyor, each value carrying
  // what it was read from.
  const DRAFT = "Nordic Handling · 4 conveyors, line 3";
  let draft = await byBlock(DRAFT);
  const madeDraft = !draft;
  if (!draft) {
    const { id, configId } = await call(router.quotations.create, { cardCode: CUSTOMER.cardCode, block: { modelId, name: DRAFT } }, asStaff);
    const read = (quote: string) => ({ file: "Quote request - 4 conveyors.eml", page: null, quote });
    await call(router.configs.calculate, {
      id: configId!, set: { length: 12, belt: 800, motor: 5.5 }, batches: [4], tables: { items: ITEMS(12, 800, 5.5) },
      sources: { length: read("12 m long"), belt: read("an 800 mm belt"), motor: read("a 5.5 kW motor") },
    }, asStaff);
    const v = await call(router.quotations.get, { id }, asStaff);
    await call(router.quotations.patch, {
      id, expectUpdatedAt: new Date(v.updatedAt!), header: { CardName: CUSTOMER.cardName, NumAtCard: "NH-2026-118" },
      lines: [{ kind: "item", ItemCode: "CV-DRV-VS", ItemDescription: "Variable speed drive (spare)", Quantity: 1, UnitPrice: 2640 }, { kind: "block", configId: configId! }],
    }, asStaff);
    draft = { id, configId: configId! };
  }
  say("draft", DRAFT, madeDraft);

  // The customer's company and its owner, the one writer of seats doing the writing.
  await db.insert(portalCompany).values({ tenantId, ...CUSTOMER, cardType: "cCustomer", languageCode: 3 }).onConflictDoNothing();
  await db.transaction((tx) => addPortalMember(tx, { tenantId, cardCode: CUSTOMER.cardCode, userId: portal.userId, role: "owner" }));
  const client = { userId: portal.userId, side: "external" as const, cardCode: CUSTOMER.cardCode };

  // The customer's quotations, drafted and sent in the portal, then posted — `enterFixed` as post.ts calls it,
  // minus the SAP post this workspace has no agent for — and one taken on to an order.
  const POSTED = [
    { name: "Line 3 conveyors", set: { length: 12, belt: 800, motor: 5.5 }, docEntry: 10482, ordered: false },
    { name: "Spare drives 2027", set: { length: 8, belt: 500, motor: 4 }, docEntry: 10455, ordered: true },
  ] as const;
  const ids: Record<string, string> = {};
  for (const r of POSTED) {
    let id = (await byBlock(r.name))?.id;
    const made = !id;
    if (!id) {
      id = (await call(portalRouter.quotations.create, undefined, asClient)).id;
      const { configId } = await call(portalRouter.quotations.addBlock, { id, modelId, name: r.name }, asClient);
      await call(portalRouter.blocks.calculate, { id: configId, set: r.set, tables: { items: ITEMS(r.set.length, r.set.belt, r.set.motor) } }, asClient);
      const v = await call(portalRouter.quotations.get, { id }, asClient);
      await call(portalRouter.quotations.submit, { id, expectUpdatedAt: new Date(v.updatedAt!) }, asClient);
      const [block] = await db.select({ candidates: configuration.candidates }).from(configuration).where(eq(configuration.id, configId));
      const value = (block!.candidates[0]?.perBatch ?? []).reduce((n, b) => n + b.outputs.batchTotal, 0);
      await enterFixed(tenantId, id, "quoted",
        { docEntry: r.docEntry, docNum: r.docEntry, value, mode: "created", company: COMPANY_DB },
        staff.userId,
        { draft: null, b1DocEntry: r.docEntry, b1Company: COMPANY_DB, quotedAt: new Date(),
          ...listFieldsOf({ CardCode: CUSTOMER.cardCode, CardName: CUSTOMER.cardName, DocNum: r.docEntry, DocTotal: value, DocCurrency: "EUR" }) });
      if (r.ordered) {
        await enterFixed(tenantId, id, "ordered", { entity: "Orders", docEntry: 5120, docNum: 5120, docDate: "2026-11-05", company: COMPANY_DB }, staff.userId);
      } else {
        // The customer's own, proven theirs as the portal proves it: SAP's CardCode (here the seed's word for it).
        await addComment(tenantId, id, client, "Could the frames be galvanised instead of stainless?", false, CUSTOMER.cardCode);
        await addFile(tenantId, id, client, { name: "Hall 2 layout.pdf", mime: "application/pdf", data: Buffer.from("%PDF-1.4\n%illustrative\n") }, false, CUSTOMER.cardCode);
      }
    }
    ids[r.name] = id;
    say("posted", `${r.name} (${r.ordered ? "ordered" : "quoted"})`, made);
  }

  // The assistant: a chat that asked SAP for a total and proposed a change, and a report's chat.
  const [chat] = await db.select({ id: assistantThread.id }).from(assistantThread)
    .where(and(eq(assistantThread.tenantId, tenantId), eq(assistantThread.title, "Nordic Handling invoices")));
  let threadId = chat?.id;
  if (!threadId) {
    threadId = (await newThread(tenantId, staff.userId)).id;
    const tool = (id: string, name: string, args: unknown) =>
      ({ role: "assistant" as const, content: null, toolCalls: [{ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }] });
    await appendMessages(threadId, [
      { role: "user", content: "What did we invoice Nordic Handling this year?" },
      tool("t1", "b1_read", { entity: "Invoices", filter: [{ field: "CardCode", op: "eq", value: "C10482" }, { field: "DocDate", op: "ge", value: "2026-01-01" }], aggregate: { groupBy: [], measures: [{ field: "DocTotal", agg: "sum" }, { field: "DocEntry", agg: "count" }] } }),
      { role: "tool", toolCallId: "t1", content: JSON.stringify({ columns: ["sum_DocTotal", "count_DocEntry"], rows: [[186420, 9]] }) },
      { role: "assistant", content: "Invoiced to Nordic Handling AS in 2026: **EUR 186,420.00** across 9 invoices, totalled by SAP." },
      { role: "user", content: "Move their open quotation 10482 to valid until 15 December." },
      tool("t2", "b1_write", { entity: "Quotations", key: 10482, data: { DocDueDate: "2026-12-15" } }),
      { role: "tool", toolCallId: "t2", content: JSON.stringify({ proposal: { op: "update", entity: "Quotations", key: 10482, etag: 'W/"demo"', title: "Quotation 10482", payload: { DocDueDate: "2026-12-15" }, changes: { DocDueDate: { before: "2026-11-30", after: "2026-12-15" } } } }) },
    ] as never, "Nordic Handling invoices");
  }
  say("chat", "Nordic Handling invoices", !chat);

  let [report] = await db.select({ id: assistantReport.id }).from(assistantReport)
    .where(and(eq(assistantReport.tenantId, tenantId), eq(assistantReport.title, "Sales by month")));
  const madeReport = !report;
  if (!report) {
    [report] = await db.insert(assistantReport).values({
      tenantId, userId: staff.userId, title: "Sales by month", saved: true,
      definition: {
        title: "Sales by month", subtitle: "Invoiced this year", assumptions: [],
        datasets: { inv: { from: [{ source: "b1", entity: "Invoices" }] } },
        widgets: [{ kind: "kpi", title: "Invoiced", value: { dataset: "inv", agg: "sum", field: "DocTotal", label: "Invoiced", format: "money" } }],
      } as never,
    }).returning({ id: assistantReport.id });
    const thread = await newThread(tenantId, staff.userId);
    await db.update(assistantThread).set({ reportId: report!.id }).where(eq(assistantThread.id, thread.id));
    await appendMessages(thread.id, [
      { role: "user", content: "Sales by month this year, with a filter by customer." },
      { role: "assistant", content: "Here is your report: invoiced per month, with a customer filter. SAP computes every figure." },
    ] as never, "Sales by month");
  }
  // Its last run, as a tile reads it; the page itself runs live (the capture answers that read).
  await put(tenantId, "report", [{ key: report!.id, data: {
    readAt: new Date().toISOString(), company: COMPANY_DB, currency: "EUR", datasets: { inv: { rows: 11, partial: null, fellBack: false } }, warnings: [],
    widgets: [{ kind: "kpi", title: "Invoiced", format: "money", value: 1284650, compare: null, deviation: null, target: null }],
  } }], { company: COMPANY_DB, fetchedAt: new Date() });
  say("report", "Sales by month", madeReport);

  await notificationsSettled();
  const out = {
    slug: SLUG, staff: { email: STAFF.email, password: STAFF.password }, portal: { email: PORTAL.email, password: PORTAL.password },
    modelId, quotationId: draft.id, configId: draft.configId, requestId: ids["Line 3 conveyors"]!, orderedId: ids["Spare drives 2027"]!,
    reportId: report!.id, threadId,
  };
  await Bun.write(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nwrote ${OUT}\nsign in: http://localhost:5173/login as ${STAFF.email} / ${STAFF.password}`);
}

await main();
await pool.end();
